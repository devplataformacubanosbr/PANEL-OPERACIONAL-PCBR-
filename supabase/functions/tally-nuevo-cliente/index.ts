import { serve } from "https://deno.land/std@0.177.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3'
import {
  arePhonesEquivalent,
  buildCpfOrFilter,
  buildPhoneIlikeFilter,
  emailsMatch,
} from '../_shared/postgrestFilters.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, tally-signature',
};

const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
const supabaseServiceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

const supabaseClient = createClient(supabaseUrl, supabaseServiceRoleKey);

// Función utilitaria para verificar firma HMAC de Tally
async function verifySignature(payload: string, signature: string, secret: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );
  
  const binarySig = atob(signature);
  const signatureBytes = new Uint8Array(binarySig.length);
  for (let i = 0; i < binarySig.length; i++) {
    signatureBytes[i] = binarySig.charCodeAt(i);
  }
  
  const payloadBytes = encoder.encode(payload);

  return await crypto.subtle.verify(
    'HMAC',
    key,
    signatureBytes,
    payloadBytes
  );
}

serve(async (req) => {
  // Manejo de preflight CORS
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    if (req.method !== 'POST') {
      return new Response('Method not allowed', { status: 405, headers: corsHeaders });
    }

    const rawBody = await req.text();
    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      console.error("Invalid JSON payload");
      return new Response(JSON.stringify({ error: 'Invalid JSON payload' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Verificación opcional de firma HMAC si está configurada en la BD
    const { data: configData } = await supabaseClient
      .from('configuraciones_app')
      .select('valor')
      .eq('clave', 'tally_signing_secret')
      .single();
    
    const tallySigningSecret = configData?.valor;

    if (tallySigningSecret) {
      const tallySignature = req.headers.get('tally-signature');
      if (!tallySignature) {
        console.error("Missing Tally-Signature header");
        return new Response(JSON.stringify({ error: 'Unauthorized - Missing Signature' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      try {
        const isValid = await verifySignature(rawBody, tallySignature, tallySigningSecret);
        if (!isValid) {
          console.error("Invalid Tally Signature");
          return new Response(JSON.stringify({ error: 'Unauthorized - Invalid Signature' }), {
            status: 401,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
      } catch (e) {
        console.error("Error verifying signature:", e);
        return new Response(JSON.stringify({ error: 'Unauthorized - Error verifying signature' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    const data = body?.data;
    if (!data || !data.fields) {
      console.error("Payload missing data.fields");
      return new Response(JSON.stringify({ error: 'Invalid payload format' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const formName = data.formName || 'Formulario Nuevo Cliente';
    
    // Objeto con columnas dedicadas
    const clientData: Record<string, any> = {
      estado_cliente: 'nuevo',
      canal_adquisicion: 'Tally Form',
      fecha_entrada_cliente: new Date().toISOString()
    };
    
    const campos_personalizados: Record<string, any> = {};
    const uploadedFiles: Array<{ url: string; label: string; name?: string; mimeType?: string }> = [];

    for (const field of data.fields) {
      const key = (field.key || '').toLowerCase().trim();
      const label = (field.label || field.key || '').trim();
      const value = field.value;

      if (value === null || value === undefined || value === '') continue;

      // Normalizar texto de label para comparaciones
      const normalizedLabel = label.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

      // Mapeo directo a columnas de clientes
      if (key === 'nombre' || key === 'name' || key === 'nome' || normalizedLabel.includes('nombre') || normalizedLabel.includes('nome')) {
        clientData.nombre = String(value).trim();
      } else if (key === 'email' || normalizedLabel.includes('email') || normalizedLabel.includes('correo')) {
        clientData.email = String(value).trim();
      } else if (key === 'telefono' || key === 'phone' || key === 'celular' || key === 'whatsapp' || normalizedLabel.includes('telefono') || normalizedLabel.includes('celular') || normalizedLabel.includes('whatsapp')) {
        clientData.telefono = String(value).trim();
      } else if (key === 'cpf' || normalizedLabel.includes('cpf')) {
        clientData.cpf = String(value).trim();
      } else if (key === 'pais' || key === 'country' || normalizedLabel.includes('pais')) {
        clientData.pais = String(value).trim();
      } else if (key === 'ciudad' || key === 'cidade' || key === 'city' || normalizedLabel.includes('ciudad') || normalizedLabel.includes('cidade')) {
        clientData.ciudad = String(value).trim();
      } else if (key === 'estado' || key === 'state' || key === 'uf' || normalizedLabel.includes('estado')) {
        clientData.estado = String(value).trim();
      } else if (key === 'nacionalidad' || key === 'nacionalidade' || normalizedLabel.includes('nacionalidad') || normalizedLabel.includes('nacionalidade')) {
        clientData.nacionalidad = String(value).trim();
      } else if (key === 'direccion' || key === 'endereco' || normalizedLabel.includes('direccion') || normalizedLabel.includes('endereco')) {
        clientData.direccion = String(value).trim();
      } else if (key === 'fecha_nacimiento' || key === 'birth_date' || normalizedLabel.includes('nacimiento') || normalizedLabel.includes('nascimento')) {
        clientData.fecha_nacimiento = String(value).trim();
      } else if (key === 'sexo' || key === 'gender' || normalizedLabel.includes('sexo') || normalizedLabel.includes('genero')) {
        clientData.sexo = String(value).trim();
      } else if (key === 'estado_civil' || normalizedLabel.includes('estado civil')) {
        clientData.estado_civil = String(value).trim();
      } else if (key === 'lugar_nacimiento' || key === 'naturalidade' || normalizedLabel.includes('lugar de nacimiento') || normalizedLabel.includes('naturalidade')) {
        clientData.lugar_nacimiento = String(value).trim();
      } else {
        // Archivos o campos específicos
        if (field.type === 'FILE_UPLOAD' && Array.isArray(value)) {
          campos_personalizados[label] = value.map((f: any) => typeof f === 'object' ? f.url : f);
          for (const f of value) {
            const url = typeof f === 'object' ? f?.url : f;
            if (url && typeof url === 'string' && url.startsWith('http')) {
              uploadedFiles.push({
                url,
                label,
                name: typeof f === 'object' ? f?.name : undefined,
                mimeType: typeof f === 'object' ? f?.mimeType : undefined,
              });
            }
          }
        } else {
          campos_personalizados[label] = value;
        }
      }
    }

    if (!clientData.nombre) {
      console.error("No 'nombre' found in Tally payload");
      return new Response(JSON.stringify({ error: 'Missing required field: nombre' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (Object.keys(campos_personalizados).length > 0) {
      clientData.campos_personalizados = campos_personalizados;
    }

    // Deduplicación: verificar si ya existe cliente con el mismo CPF, email o teléfono
    let existingClient: any = null;
    const cleanCpf = String(clientData.cpf || '').replace(/\D/g, '');
    if (cleanCpf.length === 11) {
      const fmtCpf = `${cleanCpf.slice(0, 3)}.${cleanCpf.slice(3, 6)}.${cleanCpf.slice(6, 9)}-${cleanCpf.slice(9, 11)}`;
      clientData.cpf = fmtCpf;
      const cpfFilter = buildCpfOrFilter(cleanCpf);
      if (cpfFilter) {
        const { data: byCpf, error: cpfError } = await supabaseClient.from('clientes').select('*').or(cpfFilter).order('id', { ascending: true }).limit(1);
        if (cpfError) {
          console.error('[tally-nuevo-cliente] No se pudo buscar por CPF:', cpfError.message);
          return new Response(JSON.stringify({ error: 'Client lookup failed' }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        if (byCpf && byCpf.length > 0) existingClient = byCpf[0];
      }
    }
    if (!existingClient && clientData.email) {
      const incomingEmail = String(clientData.email).trim();
      const { data: byEmail, error: emailError } = await supabaseClient.from('clientes').select('*').ilike('email', incomingEmail).limit(5);
      if (emailError) {
        console.error('[tally-nuevo-cliente] No se pudo buscar por email:', emailError.message);
        return new Response(JSON.stringify({ error: 'Client lookup failed' }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
      existingClient = (byEmail || []).find((c: any) => emailsMatch(c.email, incomingEmail)) || null;
    }
    if (!existingClient && clientData.telefono) {
      const phoneFilter = buildPhoneIlikeFilter(clientData.telefono);
      if (phoneFilter) {
        const { data: byPhone, error: phoneError } = await supabaseClient.from('clientes').select('*').or(phoneFilter).order('id', { ascending: true }).limit(20);
        if (phoneError) {
          console.error('[tally-nuevo-cliente] No se pudo buscar por teléfono:', phoneError.message);
          return new Response(JSON.stringify({ error: 'Client lookup failed' }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        const phoneMatch = (byPhone || []).find((c: any) => {
          if (!arePhonesEquivalent(c.telefono, clientData.telefono)) return false;
          const incomingName = String(clientData.nombre || '').trim().toLowerCase();
          const storedName = String(c.nombre || '').trim().toLowerCase();
          const placeholder = !storedName || storedName === 'sin nombre' || storedName.startsWith('cliente');
          const namesCompatible = placeholder || !incomingName || storedName === incomingName || storedName.includes(incomingName) || incomingName.includes(storedName);
          const cpfConflict = String(c.cpf || '').replace(/\D/g, '').length === 11
            && cleanCpf.length === 11
            && String(c.cpf || '').replace(/\D/g, '') !== cleanCpf;
          return namesCompatible && !cpfConflict;
        }) || null;
        if (phoneMatch) existingClient = phoneMatch;
      }
    }

    let resolvedClientId: number;
    if (existingClient) {
      const patch: Record<string, any> = {};
      for (const [k, v] of Object.entries(clientData)) {
        if (k === 'campos_personalizados' || k === 'estado_cliente' || k === 'canal_adquisicion' || k === 'fecha_entrada_cliente') continue;
        if ((existingClient[k] === null || existingClient[k] === undefined || String(existingClient[k]).trim() === '') && v) {
          patch[k] = v;
        }
      }
      if (Object.keys(campos_personalizados).length > 0) {
        patch.campos_personalizados = { ...(existingClient.campos_personalizados || {}), ...campos_personalizados };
      }
      if (Object.keys(patch).length > 0) {
        await supabaseClient.from('clientes').update(patch).eq('id', existingClient.id);
      }
      resolvedClientId = existingClient.id;
    } else {
      const { data: newClient, error: insertError } = await supabaseClient
        .from('clientes')
        .insert(clientData)
        .select('id')
        .single();

      if (insertError || !newClient) {
        console.error("Error inserting client into Supabase:", insertError);
        return new Response(JSON.stringify({ error: 'Error creating client', details: insertError }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
      resolvedClientId = newClient.id;
    }

    const newClient = { id: resolvedClientId };

    // Descargar archivos subidos en Tally y guardarlos en documentos_operacionales
    for (const fileItem of uploadedFiles) {
      try {
        const fileRes = await fetch(fileItem.url);
        if (!fileRes.ok) continue;
        const blob = await fileRes.blob();
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const mimeType = fileItem.mimeType || fileRes.headers.get('content-type') || blob.type || 'application/octet-stream';
        const rawExt = (fileItem.name || '').split('.').pop()?.toLowerCase() || (mimeType.split('/')[1] || 'bin').split(';')[0];
        const ext = rawExt.replace(/[^a-z0-9]/g, '') || 'bin';
        const storagePath = `${resolvedClientId}/${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`;

        const { error: upErr } = await supabaseClient.storage
          .from('documentos_operacionales')
          .upload(storagePath, bytes, { contentType: mimeType, upsert: false });
        if (upErr) continue;

        const docName = `${fileItem.label}${fileItem.name ? ' - ' + fileItem.name : ''}`.slice(0, 180);
        await supabaseClient.from('documentos_operacionales').insert({
          id_cliente: resolvedClientId,
          tipo_documento: mimeType.startsWith('image/') ? 'FOTO' : 'COMPROBANTE',
          nombre_archivo: docName,
          url_archivo: storagePath,
          tamaño_bytes: bytes.byteLength,
          tipo_contenido: mimeType,
          subido_por: 'Tally Form',
          estado: 'pendiente',
        });
      } catch (fErr) {
        console.warn('[tally-nuevo-cliente] Error descargando archivo adjunto de Tally:', fErr);
      }
    }

    console.log(`Successfully created client ${clientData.nombre} with ID ${newClient.id}`);

    // Asignar número oficial de cliente si no lo tiene (PCBR-XXXX)
    let numeroCliente: string | null = null;
    try {
      const { data: numData, error: numError } = await supabaseClient
        .rpc('generar_numero_cliente', { p_cliente_id: newClient.id });
      if (!numError && numData) {
        numeroCliente = numData;
      }
    } catch (e) {
      console.warn("Could not generate numero_cliente:", e);
    }

    // Registrar la sumisión en formularios_clientes
    try {
      await supabaseClient
        .from('formularios_clientes')
        .insert({
          cliente_id: newClient.id,
          tipo_formulario: formName,
          estado: 'Completado',
          respuestas: {
            datos_principales: clientData,
            campos_personalizados: campos_personalizados
          }
        });
    } catch (fErr) {
      console.warn("Could not save to formularios_clientes:", fErr);
    }

    return new Response(JSON.stringify({
      success: true,
      cliente_id: newClient.id,
      numero_cliente: numeroCliente,
      message: 'Cliente creado exitosamente'
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (err) {
    console.error("Unhandled error:", err);
    return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
})
