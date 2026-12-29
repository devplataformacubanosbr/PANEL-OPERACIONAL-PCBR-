import { serve } from "https://deno.land/std@0.177.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3'
import { arePhonesEquivalent, buildPhoneIlikeFilter } from '../_shared/postgrestFilters.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(async (req) => {
  // Manejar CORS (preflight request)
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const supabaseClient = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  )

  // Handshake de verificación de Meta: al configurar el webhook en el
  // Developer Console, Meta hace un GET con hub.mode/hub.verify_token/
  // hub.challenge y espera recibir hub.challenge de vuelta como texto plano,
  // solo si el verify_token coincide con el que configuramos nosotros.
  // Reusamos webhook_secret como verify_token (el mismo valor que ya viaja
  // como ?secret= en la URL que le pasamos al usuario para pegar en Meta).
  if (req.method === 'GET') {
    const url = new URL(req.url);
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');
    const secret = url.searchParams.get('secret');

    if (mode !== 'subscribe' || !token || !challenge) {
      return new Response('Bad Request', { status: 400, headers: corsHeaders });
    }

    let tokenValido = secret && token === secret;
    if (!tokenValido) {
      const { data } = await supabaseClient
        .from('integraciones_whatsapp')
        .select('id')
        .eq('webhook_secret', token)
        .maybeSingle();
      tokenValido = !!data;
    }

    if (!tokenValido) {
      console.error('Verificación de webhook de Meta falló: verify_token no reconocido.');
      return new Response('Forbidden', { status: 403, headers: corsHeaders });
    }

    return new Response(challenge, { status: 200, headers: { ...corsHeaders, 'Content-Type': 'text/plain' } });
  }

  try {
    const payload = await req.json();
    console.log("Received webhook payload:", JSON.stringify(payload, null, 2));

    let processedMessage = null;

    // Detectar proveedor basado en el payload
    if (payload.object === 'whatsapp_business_account' && payload.entry) {
      // 1. Formato WhatsApp Cloud API (Meta)
      const entry = payload.entry[0];
      const changes = entry.changes[0];
      const value = changes.value;
      
      if (value.messages && value.messages.length > 0) {
        const message = value.messages[0];
        const contact = value.contacts?.[0];
        // phone_number_id es el identificador estable que configuramos como
        // `instancia` al conectar (WhatsAppSettings.jsx); display_phone_number
        // es el número formateado para mostrar, no sirve para matchear.
        const phoneNumberId = value.metadata?.phone_number_id;

        const cloudMedia = message.image || message.document || message.video || message.audio || null;
        processedMessage = {
          proveedor: 'cloud_api',
          telefono_cliente: message.from,
          nombre_cliente: contact?.profile?.name || 'Cliente',
          texto: message.text?.body || cloudMedia?.caption || (cloudMedia ? '[Multimedia]' : '[Multimedia]'),
          numero_instancia: phoneNumberId,
          timestamp: message.timestamp,
          media_id: cloudMedia?.id || null,
          media_type: cloudMedia?.mime_type || null,
          media_name: message.document?.filename || (message.image ? `whatsapp_${Date.now()}.jpg` : null),
        };
      }
    } else if (payload.event === 'messages.upsert' && payload.data) {
      // 2. Formato Evolution API
      const messageData = payload.data.message;
      const jid = messageData.key.remoteJid;
      
      if (jid && !jid.includes('@g.us')) { // Ignorar grupos
        const telefono = jid.split('@')[0];
        const msgObj = messageData.message || {};
        const docMsg = msgObj.documentMessage || msgObj.documentWithCaptionMessage?.message?.documentMessage;
        const imgMsg = msgObj.imageMessage;
        const mediaObj = imgMsg || docMsg || null;
        const mediaMime = mediaObj?.mimetype || null;
        const mediaName = docMsg?.fileName || (imgMsg ? `whatsapp_${Date.now()}.jpg` : null);
        const mediaUrl = mediaObj?.url || payload.data?.mediaUrl || null;
        const mediaBase64 = payload.data?.base64 || msgObj.base64 || null;

        processedMessage = {
          proveedor: 'evolution_api',
          telefono_cliente: telefono,
          nombre_cliente: payload.data.pushName || 'Cliente',
          texto: msgObj.conversation || msgObj.extendedTextMessage?.text || imgMsg?.caption || docMsg?.caption || (mediaName ? `[Archivo] ${mediaName}` : '[Multimedia]'),
          numero_instancia: payload.instance,
          timestamp: messageData.messageTimestamp,
          media_url: mediaUrl,
          media_base64: mediaBase64,
          media_type: mediaMime,
          media_name: mediaName,
          evolution_message: mediaObj ? payload.data : null,
        };
      }
    }

    if (!processedMessage) {
      return new Response(JSON.stringify({ status: 'ignored', reason: 'Not a recognized message format' }), { 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200 
      })
    }

    // Empresa única: no hace falta resolver organización, solo autenticar
    // que el request viene de nuestra integración de WhatsApp (secreto por
    // query param, ver evolution-manager). Si la integración no tiene
    // webhook_secret configurado todavía (legacy / Cloud API pegado a mano
    // sin el query param), se deja pasar sin autenticar el origen — no hay
    // riesgo de suplantar a otro tenant porque ya no existen tenants.
    const webhookSecret = new URL(req.url).searchParams.get('secret');

    const { data: integracion } = await supabaseClient
      .from('integraciones_whatsapp')
      .select('id, webhook_secret, api_url, api_key, instancia, proveedor')
      .limit(1)
      .maybeSingle();

    if (integracion?.webhook_secret && integracion.webhook_secret !== webhookSecret) {
      console.error("Webhook secret inválido o no reconocido.");
      return new Response(JSON.stringify({ error: 'Invalid webhook secret' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 401
      })
    }

    // Buscar o crear cliente normalizando dígitos del teléfono para evitar duplicados
    // entre formatos (+55..., 55..., sin código país).
    let clienteId = null;
    const rawDigits = String(processedMessage.telefono_cliente || '').replace(/\D/g, '');
    const phoneFilter = buildPhoneIlikeFilter(rawDigits);
    const { data: clientesConTelefono, error: phoneLookupError } = phoneFilter
      ? await supabaseClient
          .from('clientes')
          .select('id, telefono')
          .or(phoneFilter)
          .order('id', { ascending: true })
          .limit(20)
      : { data: [], error: null };

    if (phoneLookupError) {
      console.error('[webhook-whatsapp-in] No se pudo buscar el cliente por teléfono:', phoneLookupError.message);
      return new Response(JSON.stringify({ error: 'Client lookup failed' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 500
      });
    }

    const cliente = (clientesConTelefono || []).find((c: any) => arePhonesEquivalent(c.telefono, processedMessage.telefono_cliente)) || null;

    if (cliente) {
      clienteId = cliente.id;
    } else {
      const { data: newCliente, error: createError } = await supabaseClient
        .from('clientes')
        .insert({
          telefono: processedMessage.telefono_cliente,
          nombre: processedMessage.nombre_cliente
        })
        .select('id')
        .single();

      if (!createError && newCliente) {
        clienteId = newCliente.id;
        const { data: again } = phoneFilter
          ? await supabaseClient
              .from('clientes')
              .select('id, telefono')
              .or(phoneFilter)
              .order('id', { ascending: true })
              .limit(20)
          : { data: [] };
        const older = (again || []).find((c: any) => c.id !== newCliente.id && arePhonesEquivalent(c.telefono, processedMessage.telefono_cliente));
        if (older) {
          await supabaseClient.from('clientes').delete().eq('id', newCliente.id);
          clienteId = older.id;
        }
      }
    }

    // Descargar/subir adjunto si llegó media en base64 o URL directa
    let savedMediaUrl: string | null = null;
    const rawMediaType = (processedMessage as any).media_type || '';
    const rawMediaName = (processedMessage as any).media_name || `whatsapp_${Date.now()}`;
    const isAudio = rawMediaType.startsWith('audio/');
    const decodeBase64 = (raw: string) => {
      const cleanB64 = String(raw).replace(/^data:[^;]+;base64,/, '');
      const bin = atob(cleanB64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    };

    if (clienteId && !isAudio && (
      (processedMessage as any).media_base64
      || (processedMessage as any).media_url
      || (processedMessage as any).media_id
      || ((processedMessage as any).evolution_message && ((processedMessage as any).media_url || (processedMessage as any).media_type))
    )) {
      try {
        let bytes: Uint8Array | null = null;
        if ((processedMessage as any).media_base64) {
          bytes = decodeBase64((processedMessage as any).media_base64);
        } else if ((processedMessage as any).media_id && integracion?.api_key) {
          const metaRes = await fetch(`https://graph.facebook.com/v19.0/${(processedMessage as any).media_id}`, {
            headers: { Authorization: `Bearer ${integracion.api_key}` },
          });
          if (metaRes.ok) {
            const meta = await metaRes.json();
            if (meta?.url) {
              const fileRes = await fetch(meta.url, { headers: { Authorization: `Bearer ${integracion.api_key}` } });
              if (fileRes.ok) bytes = new Uint8Array(await fileRes.arrayBuffer());
            }
          }
        } else if ((processedMessage as any).evolution_message && integracion?.api_url && integracion?.api_key) {
          const instanceName = (processedMessage as any).numero_instancia || integracion.instancia;
          const evoRes = await fetch(`${String(integracion.api_url).replace(/\/$/, '')}/chat/getBase64FromMediaMessage/${instanceName}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: integracion.api_key },
            body: JSON.stringify({ message: (processedMessage as any).evolution_message, convertToMp4: false }),
          });
          if (evoRes.ok) {
            const evoData = await evoRes.json();
            const b64 = evoData?.base64 || evoData?.base64?.base64;
            if (typeof evoData?.base64 === 'string') bytes = decodeBase64(evoData.base64);
            else if (typeof b64 === 'string') bytes = decodeBase64(b64);
          }
        }

        if (!bytes && (processedMessage as any).media_url && String((processedMessage as any).media_url).startsWith('http')) {
          const resp = await fetch((processedMessage as any).media_url);
          if (resp.ok) {
            const fetched = new Uint8Array(await resp.arrayBuffer());
            // Las URLs mmg.whatsapp.net vienen cifradas: un JPEG/PDF real
            // empieza por magic bytes conocidos. Si no, no guardar basura.
            const isJpeg = fetched[0] === 0xff && fetched[1] === 0xd8;
            const isPng = fetched[0] === 0x89 && fetched[1] === 0x50;
            const isPdf = fetched[0] === 0x25 && fetched[1] === 0x50;
            const isWebp = fetched[8] === 0x57 && fetched[9] === 0x45;
            if (isJpeg || isPng || isPdf || isWebp) bytes = fetched;
          }
        }

        if (bytes && bytes.byteLength > 0) {
          const safeName = `${Date.now()}_${rawMediaName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          const { error: upErr } = await supabaseClient.storage
            .from('whatsapp_media')
            .upload(safeName, bytes, { contentType: rawMediaType || 'application/octet-stream', upsert: true });
          if (!upErr) {
            const { data: signed } = await supabaseClient.storage.from('whatsapp_media').createSignedUrl(safeName, 315360000);
            savedMediaUrl = signed?.signedUrl || safeName;
            await supabaseClient.from('documentos_pendientes').insert({
              cliente_id: clienteId,
              telefono: processedMessage.telefono_cliente,
              url_archivo: savedMediaUrl,
              nombre_archivo: rawMediaName,
              tipo_contenido: rawMediaType || 'application/octet-stream',
              origen: processedMessage.proveedor,
              verificado: false,
            });
          }
        }
      } catch (mediaErr) {
        console.warn('[webhook-whatsapp-in] Error guardando adjunto:', mediaErr);
      }
    }

    // Insertar en tabla mensajes
    // remitente/telefono son las columnas legacy que todavía lee la UI de
    // chat (ClientWhatsApp.jsx); se mantienen en paralelo a tipo/proveedor.
    if (clienteId) {
      await supabaseClient
        .from('mensajes')
        .insert({
          cliente_id: clienteId,
          texto: processedMessage.texto,
          tipo: 'entrante',
          proveedor: processedMessage.proveedor,
          leido: false,
          remitente: 'incoming',
          telefono: processedMessage.telefono_cliente,
          ...(savedMediaUrl ? { media_url: savedMediaUrl, media_type: rawMediaType, media_name: rawMediaName } : {}),
        });
    }

    return new Response(JSON.stringify({ success: true, message: 'Processed successfully' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    })

  } catch (error) {
    console.error("Error processing webhook:", error);
    return new Response(JSON.stringify({ error: (error as Error).message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    })
  }
})
