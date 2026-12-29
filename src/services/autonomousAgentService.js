/**
 * autonomousAgentService.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Motor del Agente Autónomo Operacional (Piloto Automático).
 * 
 * Capacidades 100% automatizadas:
 * 1. Auto-organización y clasificación de documentos entrantes (WhatsApp/Kommo).
 * 2. Detección automática de familiares (creación de fichas y traspaso de archivos).
 * 3. Autocompletado de datos del cliente (CPF mod 11, pasaportes, carnet, fechas).
 * 4. Extracción autónoma de firmas de pasaportes (Caneta Azul Bic transparente).
 * 5. Generación automática de borradores de "PDF Único".
 * 6. Rescate de datos y entidades desde conversaciones de chat.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { supabase } from '../supabaseClient.js';
import { analyzeIncomingDocument, detectSignatureBoundingBox } from './aiService.js';
import { hasCoreDocumentData } from '../utils/aiExtractionNormalize.js';
import { getCliente } from './clientesService.js';
import { reassignDocument, uploadDocument, downloadDocumentBlob, parseStorageLocation, saveDocumentClassification } from './storageService.js';
import { resolvePersonAndApplyData, inFlightDocIds } from './clientExtractionService.js';
import { convertPdfPageToImageBase64 } from './pdfToImage.js';
import { processSignatureImage, PASSPORT_SIGNATURE_PRESETS } from '../utils/signatureExtractor.js';
import { parseBrazilianAddress, extractEntitiesRegex } from '../utils/entityParser.js';
import { quotePostgrestValue, buildCpfOrFilter } from '../utils/postgrestFilters.js';
import { cleanCpfDigits } from '../utils/personMatcher.js';

// ── 1. PROCESAR SIGUIENTE DOCUMENTO PENDIENTE DE WHATSAPP / KOMMO ───────────
export async function processNextPendingDocument(options = {}, logCallback = () => {}) {
  let currentDoc = null;
  try {
    // Buscar el documento pendiente más reciente que aún no haya sido verificado ni organizado
    const { data: candidates, error: fetchErr } = await supabase
      .from('documentos_pendientes')
      .select('*')
      .eq('verificado', false)
      .not('nombre_archivo', 'ilike', '%BORROSO%')
      .not('nombre_archivo', 'ilike', '%ERROR%')
      .not('nombre_archivo', 'ilike', '%HEIC%')
      .order('fecha_recepcion', { ascending: false })
      .limit(10);

    if (fetchErr) throw fetchErr;
    if (!candidates || candidates.length === 0) {
      return { success: false, message: 'No hay documentos pendientes sin organizar en la cola.' };
    }

    const heicDoc = candidates.find((d) => {
      const tc = (d.tipo_contenido || '').toLowerCase();
      const n = (d.nombre_archivo || '').toLowerCase();
      return tc.includes('heic') || tc.includes('heif') || n.endsWith('.heic') || n.endsWith('.heif');
    });
    if (heicDoc) {
      const flaggedName = `⚠️ HEIC - ${heicDoc.nombre_archivo || 'Documento'}`;
      await supabase.from('documentos_pendientes').update({ nombre_archivo: flaggedName }).eq('id', heicDoc.id);
      return {
        success: true,
        action: 'flagged_unsupported',
        docId: heicDoc.id,
        clientId: heicDoc.cliente_id,
        motivo: 'El archivo HEIC no se puede leer en el navegador. Pedir JPG o PNG.',
      };
    }

    // Filtrar candidatos analizables (ignorar audios y docs ya en proceso en otra parte)
    const doc = candidates.find(d => {
      if (inFlightDocIds.has(String(d.id))) return false;
      const tc = (d.tipo_contenido || '').toLowerCase();
      const n = (d.nombre_archivo || '').toLowerCase();
      if (tc.startsWith('audio/')) return false;
      return tc.startsWith('image/') || tc === 'application/pdf' || n.endsWith('.pdf') || n.endsWith('.jpg') || n.endsWith('.jpeg') || n.endsWith('.png') || n.endsWith('.webp');
    });

    if (!doc) {
      return { success: false, message: 'Los documentos en cola no son imágenes o PDFs legibles.' };
    }

    currentDoc = doc;
    inFlightDocIds.add(String(doc.id));

    logCallback({
      type: 'info',
      message: `📄 Analizando documento pendiente #${doc.id}: "${doc.nombre_archivo || 'Sin nombre'}"...`,
      clientId: doc.cliente_id
    });

    // Resolver cliente para contexto
    const currentCliente = await getCliente(doc.cliente_id).catch(() => null);
    const clientName = currentCliente?.nombre || `Cliente #${doc.cliente_id}`;

    // Descargar archivo usando helper unificado (resuelve bucket y evita URLs expiradas)
    const blob = await downloadDocumentBlob(doc).catch(() => null);
    if (!blob) {
      throw new Error(`No se pudo descargar el archivo del documento #${doc.id}`);
    }

    const isPdf = doc.tipo_contenido === 'application/pdf' || (doc.nombre_archivo || '').toLowerCase().endsWith('.pdf');
    let fileOrBase64 = blob;
    if (isPdf) {
      const converted = await convertPdfPageToImageBase64(blob, 1, 2.5);
      fileOrBase64 = converted.base64;
    }

    // Analizar con IA de visión (reglas estrictas anti-alucinación)
    const fileForAi = new File(
      [blob],
      doc.nombre_archivo || (isPdf ? 'documento.pdf' : 'documento.jpg'),
      { type: doc.tipo_contenido || blob.type || (isPdf ? 'application/pdf' : 'image/jpeg') }
    );
    const aiData = await analyzeIncomingDocument(fileForAi);
    if (!aiData || Object.keys(aiData).length === 0) {
      throw new Error('La IA no devolvió datos estructurados para este documento.');
    }

    // Comprobar si la IA logró extraer datos esenciales de identificación
    const hasCoreData = hasCoreDocumentData(aiData) ||
      Boolean(aiData.TIPO_DOCUMENTO && !['OTRO', 'DOCUMENTO'].includes(String(aiData.TIPO_DOCUMENTO).toUpperCase()));

    // Un documento va a REVISIÓN sólo si es genuinamente un sticker/meme/vacío sin ningún dato
    const isTrulyUnreadable = Boolean(aiData.DOCUMENTO_BORROSO && aiData.ILEGIBLE && !hasCoreData);

    // CASO A: Imagen genuinamente borrosa o sin datos identificables (HUMAN INTERVENTION REQUIRED)
    if (isTrulyUnreadable || (!hasCoreData && !aiData.TIPO_DOCUMENTO)) {
      const motivo = aiData.MOTIVO_ILEGIBLE || 'Imagen borrosa o sin datos de identificación legibles';
      const flaggedName = `⚠️ BORROSO - ${doc.nombre_archivo || 'Documento'}`;
      await supabase.from('documentos_pendientes').update({ nombre_archivo: flaggedName }).eq('id', doc.id);

      // Crear alerta en notificaciones_equipo para que el operador lo vea en la campana
      try {
        await supabase.from('notificaciones_equipo').insert({
          cliente_id: doc.cliente_id,
          mensaje: `⚠️ Documento borroso recibido para ${clientName} (#${doc.cliente_id}): ${motivo}. Solicitar reenvío nítido.`
        });
      } catch  {}

      const firstName = (clientName || '').split(' ')[0];
      const suggestedMessage = `Hola ${firstName ? firstName + ', ' : ''}la foto del documento que nos envió no se puede leer con claridad (${motivo.toLowerCase()}). Por favor, ¿podría enviarnos una foto más nítida, enfocada y con buena iluminación?`;

      logCallback({
        type: 'warning',
        message: `⚠️ Documento #${doc.id} marcado como BORROSO (${motivo}) para "${clientName}". Se aisló para revisión manual y se preparó mensaje de WhatsApp.`,
        clientId: doc.cliente_id,
        clientName,
        docId: doc.id,
        motivo,
        suggestedMessage
      });

      return {
        success: true,
        action: 'flagged_blurry',
        docId: doc.id,
        clientId: doc.cliente_id,
        clientName,
        motivo,
        suggestedMessage
      };
    }

    // CASO B: Documento con datos válidos (100% AUTOMATIZADO)
    if (!currentCliente) {
      throw new Error(`Cliente #${doc.cliente_id} no encontrado en base de datos.`);
    }

    const tipoDoc = aiData.TIPO_DOCUMENTO || 'DOCUMENTO';

    const { moved, targetClient, isNewClient, isBlurry, motivoIlegible } = await resolvePersonAndApplyData({
      currentCliente,
      extractedData: aiData,
      detectFamilies: options.autoDetectFamilies !== false,
      moveDocument: (targetId, newName) => reassignDocument(doc.id, targetId, newName),
    });

    if (isBlurry) {
      const motivo = motivoIlegible || aiData.MOTIVO_ILEGIBLE || 'Imagen borrosa o sin nitidez suficiente';
      const flaggedName = `⚠️ BORROSO - ${doc.nombre_archivo || 'Documento'}`;
      await supabase.from('documentos_pendientes').update({ nombre_archivo: flaggedName }).eq('id', doc.id);
      try {
        await supabase.from('notificaciones_equipo').insert({
          cliente_id: doc.cliente_id,
          mensaje: `⚠️ Documento borroso recibido para ${clientName} (#${doc.cliente_id}): ${motivo}. Solicitar reenvío nítido.`
        });
      } catch  {}
      return {
        success: true,
        action: 'flagged_blurry',
        docId: doc.id,
        clientId: doc.cliente_id,
        clientName,
        motivo,
      };
    }

    const finalClientId = targetClient?.id || currentCliente.id;
    const finalName = targetClient?.nombre || currentCliente.nombre || aiData.NOMBRE_COMPLETO || '';

    if (moved) {
      logCallback({
        type: 'success',
        message: `🔀 Documento "${tipoDoc}" pertenecía a un familiar: ${isNewClient ? 'Ficha creada para' : 'Vinculado a'} "${finalName}" con documento reasignado y ficha completada.`,
        clientId: finalClientId,
        clientName: finalName
      });
    } else {
      const classified = await saveDocumentClassification(doc, aiData, { verificado: true });
      const formattedName = classified?.nombre_archivo || `${tipoDoc.toUpperCase()} - ${finalName.toUpperCase()}`;

      logCallback({
        type: 'success',
        message: `✨ Documento clasificado automáticamente como "${formattedName}" y ficha de ${finalName} actualizada.`,
        clientId: finalClientId,
        clientName: finalName
      });
    }

    // Disparar eventos para refrescar UI en tiempo real
    window.dispatchEvent(new CustomEvent('documentProcessed', { detail: { documentId: doc.id, clientId: finalClientId } }));
    window.dispatchEvent(new CustomEvent('generatePdfUnicoCheck', { detail: { clientId: finalClientId } }));

    // Si el documento clasificado fue un Pasaporte, Carnet, RNM o tiene firma detectada, extraer de inmediato
    let signatureRes = null;
    const isSignableDoc = tipoDoc.includes('PASAPORTE') ||
                          tipoDoc.includes('PASSAPORTE') ||
                          tipoDoc.includes('CARNET') ||
                          tipoDoc.includes('RNM') ||
                          tipoDoc.includes('CRNM') ||
                          tipoDoc.includes('CEDULA') ||
                          tipoDoc.includes('IDENTIDAD') ||
                          Boolean(aiData.FIRMA_BBOX?.found);

    if (options.autoExtractSignatures && isSignableDoc) {
      signatureRes = await autoExtractClientSignature(finalClientId, fileOrBase64, finalName, logCallback, aiData.FIRMA_BBOX);
    }

    const formattedName = `${tipoDoc.toUpperCase()} - ${finalName.toUpperCase()}`;

    return {
      success: true,
      action: moved ? 'moved_to_relative' : 'organized_client_doc',
      docId: doc.id,
      clientId: finalClientId,
      clientName: finalName,
      tipoDoc,
      originalFileName: doc.nombre_archivo,
      newFileName: formattedName,
      extractedData: aiData,
      signatureBase64: signatureRes?.signatureBase64 || null,
      signatureExtracted: Boolean(signatureRes?.success && signatureRes?.signatureBase64),
      moved,
      isNewClient,
      targetClient: finalName
    };
  } catch (err) {
    // Si falló sobre un documento específico, marcarlo como ERROR para no trabar el ciclo
    if (currentDoc?.id) {
      const errorName = `🚨 ERROR - ${currentDoc.nombre_archivo || 'Documento'}`;
      try {
        const { error: markErr } = await supabase.from('documentos_pendientes').update({ nombre_archivo: errorName }).eq('id', currentDoc.id);
        if (markErr) console.warn('No se pudo marcar el documento como ERROR:', markErr.message);
      } catch (markEx) {
        console.warn('No se pudo marcar el documento como ERROR:', markEx);
      }
      try {
        await supabase.from('notificaciones_equipo').insert({
          cliente_id: currentDoc.cliente_id,
          mensaje: `🚨 Revisión manual: Error en documento #${currentDoc.id} (Cliente #${currentDoc.cliente_id}): ${err.message}`
        });
      } catch  {}
    }

    logCallback({
      type: 'error',
      message: `❌ Error en documento #${currentDoc?.id || 'desconocido'}: ${err.message}. Aislado para revisión manual humana.`,
      clientId: currentDoc?.cliente_id,
      docId: currentDoc?.id,
      error: err.message
    });
    return { success: false, error: err.message, docId: currentDoc?.id, clientId: currentDoc?.cliente_id };
  } finally {
    if (currentDoc?.id) {
      inFlightDocIds.delete(String(currentDoc.id));
    }
  }
}

// ── 2. AUTO-EXTRAER FIRMA DIGITAL EN CANETA AZUL DESDE PASAPORTE / CARNET ───
export async function autoExtractClientSignature(clientId, imageSource, clientName, logCallback = () => {}, providedBbox = null) {
  try {
    // 1. Verificar si el cliente ya tiene FIRMA_DIGITAL
    const { data: existingFirma } = await supabase
      .from('documentos_operacionales')
      .select('id')
      .eq('id_cliente', clientId)
      .eq('tipo_documento', 'FIRMA_DIGITAL')
      .maybeSingle();

    if (existingFirma) {
      return { skipped: true, reason: 'El cliente ya cuenta con firma digital registrada.' };
    }

    logCallback({
      type: 'info',
      message: `🖋️ Extrayendo automáticamente firma digital para ${clientName || `Cliente #${clientId}`}...`,
      clientId
    });

    // 2. Cargar imagen en un elemento Image en memoria
    const img = new Image();
    img.crossOrigin = 'anonymous';

    let srcUrl = imageSource;
    if (typeof imageSource !== 'string') {
      srcUrl = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(r.result);
        r.onerror = () => rej(new Error('No se pudo leer el archivo de imagen para extraer firma.'));
        r.readAsDataURL(imageSource);
      });
    }

    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('No se pudo decodificar la imagen del documento.'));
      img.src = srcUrl;
    });

    // 3. Localizar el recuadro exacto de la firma usando IA de Visión (Groq Qwen 3.8)
    let cropPx = null;
    const candidateBbox = (providedBbox && providedBbox.found && typeof providedBbox.x === 'number')
      ? providedBbox
      : null;

    if (candidateBbox) {
      const padW = Math.max(1.5, (candidateBbox.width || 30) * 0.08);
      const padH = Math.max(2.0, (candidateBbox.height || 15) * 0.12);
      const normX = Math.max(0, candidateBbox.x - padW);
      const normY = Math.max(0, candidateBbox.y - padH);
      const normW = Math.min(100 - normX, (candidateBbox.width || 30) + padW * 2);
      const normH = Math.min(100 - normY, (candidateBbox.height || 15) + padH * 2);

      cropPx = {
        x: (normX / 100) * img.width,
        y: (normY / 100) * img.height,
        width: (normW / 100) * img.width,
        height: (normH / 100) * img.height
      };
    } else {
      try {
        const bbox = await detectSignatureBoundingBox(srcUrl);
        if (bbox && bbox.found && typeof bbox.x === 'number' && typeof bbox.y === 'number') {
          const padW = Math.max(1.5, (bbox.width || 30) * 0.08);
          const padH = Math.max(2.0, (bbox.height || 15) * 0.12);
          const normX = Math.max(0, bbox.x - padW);
          const normY = Math.max(0, bbox.y - padH);
          const normW = Math.min(100 - normX, (bbox.width || 30) + padW * 2);
          const normH = Math.min(100 - normY, (bbox.height || 15) + padH * 2);

          cropPx = {
            x: (normX / 100) * img.width,
            y: (normY / 100) * img.height,
            width: (normW / 100) * img.width,
            height: (normH / 100) * img.height
          };
        }
      } catch (bboxErr) {
        console.warn('[autoExtractClientSignature] IA bbox fallback:', bboxErr.message);
      }
    }

    // Fallback de seguridad al preset si la IA no detectó recuadro
    if (!cropPx) {
      const preset = PASSPORT_SIGNATURE_PRESETS[0].crop;
      cropPx = {
        x: (preset.x / 100) * img.width,
        y: (preset.y / 100) * img.height,
        width: (preset.width / 100) * img.width,
        height: (preset.height / 100) * img.height
      };
    }

    // 4. Procesar y convertir a Caneta Azul Bic transparente con autotrim
    const result = processSignatureImage(img, cropPx, {
      threshold: 165,
      invert: false,
      inkColor: '#0033aa', // Caneta Azul Bic con degradado fotorrealista por presión
      enhanceThinLines: true,
      autoTrim: true
    });

    if (!result || result.isEmpty) {
      logCallback({
        type: 'warning',
        message: `⚠️ No se detectó suficiente trazo en la zona de firma de ${clientName}. Se requerirá recorte manual.`,
        clientId
      });
      return { success: false, reason: 'Firma vacía o tenue' };
    }

    // 5. Convertir a Blob y guardar en Supabase Storage
    const res = await fetch(result.base64);
    const blob = await res.blob();
    const safeName = (clientName || 'cliente').replace(/\s+/g, '_').toLowerCase();
    const file = new File([blob], `firma_${safeName}.png`, { type: 'image/png' });

    const uploadRes = await uploadDocument(file, clientId, `Firma Digital - ${clientName}`, 'FIRMA_DIGITAL');
    if (uploadRes.error) throw new Error(uploadRes.error);

    // 6. Actualizar campo personalizado en la ficha del cliente
    const { data: cli } = await supabase.from('clientes').select('campos_personalizados').eq('id', clientId).single();
    const curCampos = cli?.campos_personalizados || {};

    await supabase.from('clientes').update({
      campos_personalizados: {
        ...curCampos,
        firma_digital_url: uploadRes.data.url_archivo,
        tiene_firma_digital: true,
        extraido_por_agente: true
      }
    }).eq('id', clientId);

    logCallback({
      type: 'success',
      message: `✅ Firma en Caneta Azul extraída y guardada en bóveda digital para ${clientName}.`,
      clientId
    });

    window.dispatchEvent(new CustomEvent('refreshClientData', { detail: { clientId } }));
    return { success: true, docId: uploadRes.data.id, signatureBase64: result.base64 };
  } catch (err) {
    logCallback({
      type: 'error',
      message: `❌ Error al extraer firma de ${clientName}: ${err.message}`,
      clientId
    });
    return { success: false, error: err.message };
  }
}

// Cursor en memoria para no re-escanear siempre los mismos clientes
let lastHarvestCursorId = null;
let lastMediaRescueCursor = null;

const buildMediaRescueQuery = (cursor) => {
  let query = supabase
    .from('mensajes')
    .select('id, cliente_id, media_url, media_type, media_name, telefono, fecha_recepcion')
    .not('media_url', 'is', null)
    .neq('media_url', '')
    .order('fecha_recepcion', { ascending: false })
    .order('id', { ascending: false })
    .limit(15);

  if (cursor?.fecha && cursor?.id) {
    const ts = quotePostgrestValue(cursor.fecha);
    const id = quotePostgrestValue(cursor.id);
    query = query.or(`fecha_recepcion.lt.${ts},and(fecha_recepcion.eq.${ts},id.lt.${id})`);
  }
  return query;
};

// ── 2.5 RESCATAR DOCUMENTOS DE MENSAJES QUE NO LLEGARON A DOCUMENTACIÓN ─────
export async function syncNextMissingMediaDocument(logCallback = () => {}) {
  try {
    let { data: msgs, error } = await buildMediaRescueQuery(lastMediaRescueCursor);
    if (error) throw error;

    if ((!msgs || msgs.length === 0) && lastMediaRescueCursor) {
      lastMediaRescueCursor = null;
      const retry = await buildMediaRescueQuery(null);
      if (retry.error) throw retry.error;
      msgs = retry.data;
    }

    if (!msgs || msgs.length === 0) {
      return { success: false, message: 'Sin adjuntos pendientes de rescatar en mensajes.' };
    }

    for (const msg of msgs) {
      lastMediaRescueCursor = { fecha: msg.fecha_recepcion, id: msg.id };
      if (!msg.cliente_id || !msg.media_url) continue;
      const mt = (msg.media_type || '').toLowerCase();
      if (mt.startsWith('audio/') || mt.startsWith('video/')) continue;

      const loc = parseStorageLocation(msg.media_url, 'whatsapp_media');
      const [pendRes, opRes] = await Promise.all([
        supabase.from('documentos_pendientes').select('id, url_archivo').eq('cliente_id', msg.cliente_id),
        supabase.from('documentos_operacionales').select('id, url_archivo').eq('id_cliente', msg.cliente_id),
      ]);

      const alreadyExists = [...(pendRes.data || []), ...(opRes.data || [])].some(d => {
        if (!d.url_archivo) return false;
        if (d.url_archivo === msg.media_url) return true;
        if (loc.path) {
          const dLoc = parseStorageLocation(d.url_archivo, 'whatsapp_media');
          if (dLoc.path && dLoc.path === loc.path) return true;
        }
        return false;
      });
      if (alreadyExists) continue;

      let finalUrl = msg.media_url;
      let finalType = msg.media_type || 'application/octet-stream';
      const rawName = msg.media_name || `WhatsApp_${msg.id.slice(0, 8)}`;

      // Si era URL externa (no Supabase Storage), descargar y subir a whatsapp_media
      if (loc.isExternalHttp && msg.media_url.startsWith('http')) {
        try {
          const resp = await fetch(msg.media_url);
          if (!resp.ok) continue;
          const blob = await resp.blob();
          finalType = resp.headers.get('content-type') || blob.type || finalType;
          const safeName = `${msg.id}_${rawName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          const { error: upErr } = await supabase.storage.from('whatsapp_media').upload(safeName, blob, { contentType: finalType, upsert: true });
          if (upErr) continue;
          const { data: signed } = await supabase.storage.from('whatsapp_media').createSignedUrl(safeName, 315360000);
          finalUrl = signed?.signedUrl || safeName;
        } catch {
          continue;
        }
      }

      const { error: insErr } = await supabase.from('documentos_pendientes').insert({
        cliente_id: msg.cliente_id,
        telefono: msg.telefono || null,
        url_archivo: finalUrl,
        nombre_archivo: rawName,
        tipo_contenido: finalType,
        origen: 'kommo',
        verificado: false,
      });

      if (!insErr) {
        logCallback({
          type: 'success',
          message: `📥 Documento rescatado del chat para Cliente #${msg.cliente_id}: "${rawName}" añadido a su documentación.`,
          clientId: msg.cliente_id,
        });
        return { success: true, action: 'media_rescued', clientId: msg.cliente_id, fileName: rawName };
      }
    }

    return { success: false, message: 'No faltaban documentos de mensajes en este lote.' };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ── 3. RESCATAR Y VALIDAR DATOS DESDE CHATS DE WHATSAPP ─────────────────────
export async function harvestNextClientChat(logCallback = () => {}) {
  try {
    // Buscar lote de clientes con CPF vacío avanzando con cursor
    let query = supabase
      .from('clientes')
      .select('id, nombre, cpf, email, direccion, ciudad, estado, estado_federal, campos_personalizados')
      .or('cpf.is.null,cpf.eq.,email.is.null,email.eq.,direccion.is.null,direccion.eq.')
      .order('id', { ascending: false })
      .limit(10);

    if (lastHarvestCursorId !== null) {
      query = query.lt('id', lastHarvestCursorId);
    }

    let { data: clients, error: cErr } = await query;
    if (cErr) throw cErr;

    // Si llegamos al final de la tabla, reiniciar cursor una vez
    if ((!clients || clients.length === 0) && lastHarvestCursorId !== null) {
      lastHarvestCursorId = null;
      const retry = await supabase
        .from('clientes')
        .select('id, nombre, cpf, email, direccion, ciudad, estado, estado_federal, campos_personalizados')
        .or('cpf.is.null,cpf.eq.,email.is.null,email.eq.,direccion.is.null,direccion.eq.')
        .order('id', { ascending: false })
        .limit(10);
      if (retry.error) throw retry.error;
      clients = retry.data;
    }

    if (!clients || clients.length === 0) return { success: false, message: 'Todos los clientes ya tienen CPF o datos completos.' };

    for (const client of clients) {
      lastHarvestCursorId = client.id;

      const { data: msgs, error: mErr } = await supabase
        .from('mensajes')
        .select('texto')
        .eq('cliente_id', client.id)
        .order('fecha_recepcion', { ascending: false })
        .limit(50);

      if (mErr || !msgs || msgs.length === 0) continue;

      const texts = msgs.map(m => m.texto || '').filter(Boolean);
      const fullChat = texts.join('\n');
      const entities = extractEntitiesRegex(fullChat);

      const validCpf = entities.cpfs[0] || null;
      const validEmail = entities.emails[0] || null;

      let address = null;
      if (entities.ceps.length > 0) {
        const addrLine = texts.find(t => entities.ceps.some(c => t.includes(c.replace('-', '')) || t.includes(c)));
        if (addrLine) address = parseBrazilianAddress(addrLine);
      }
      if (!address) address = parseBrazilianAddress(fullChat);

      const updates = {};
      if (validCpf && (!client.cpf || client.cpf.trim() === '')) {
        const cpfFilter = buildCpfOrFilter(validCpf);
        let conflict = null;
        if (cpfFilter) {
          const { data: cpfHits } = await supabase.from('clientes').select('id, cpf').or(cpfFilter).limit(5);
          conflict = (cpfHits || []).find(row => String(row.id) !== String(client.id) && cleanCpfDigits(row.cpf) === cleanCpfDigits(validCpf));
        }
        if (!conflict) updates.cpf = validCpf;
      }
      if (validEmail && (!client.email || client.email.trim() === '')) {
        const { data: emailHits } = await supabase.from('clientes').select('id, email').ilike('email', validEmail).limit(5);
        const conflict = (emailHits || []).find(row => String(row.id) !== String(client.id) && String(row.email || '').trim().toLowerCase() === validEmail.toLowerCase());
        if (!conflict) updates.email = validEmail;
      }
      if (address && (address.endereco || address.cep)) {
        if (!client.direccion || client.direccion === '{}' || client.direccion === 'null') {
          updates.direccion = JSON.stringify(address);
        }
        if (address.cidade && !client.ciudad) updates.ciudad = address.cidade.toUpperCase();
        if (address.estado) {
          if (!client.estado) updates.estado = address.estado.toUpperCase();
          if (!client.estado_federal) updates.estado_federal = address.estado.toUpperCase();
        }
      }
      if (entities.passaporte && !client.campos_personalizados?.numero_pasaporte) {
        updates.campos_personalizados = {
          ...(client.campos_personalizados || {}),
          numero_pasaporte: entities.passaporte,
        };
      }

      if (Object.keys(updates).length > 0) {
        const { error: upErr } = await supabase.from('clientes').update(updates).eq('id', client.id);
        if (upErr) {
          console.warn('[autonomousAgentService] Error actualizando cliente desde chat:', upErr.message);
          continue;
        }

        logCallback({
          type: 'success',
          message: `💬 Chat cosechado para ${client.nombre}: rescatado ${updates.cpf ? 'CPF ' + updates.cpf : ''} ${updates.email ? 'Email ' + updates.email : ''} ${entities.passaporte ? 'Pasaporte ' + entities.passaporte : ''}`,
          clientId: client.id,
          clientName: client.nombre
        });

        return {
          success: true,
          action: 'chat_harvested',
          clientId: client.id,
          clientName: client.nombre,
          updates
        };
      }
    }

    return { success: false, message: 'No se encontraron entidades nuevas en los chats analizados.' };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ── 4. EJECUTOR DE UNA RONDA COMPLETA DEL AGENTE (SINGLE CYCLE CON WEB LOCK) ──
async function runAgentCycleInternal(settings = {}, logCallback = () => {}) {
  const {
    autoOrganizeDocs = true,
    autoExtractSignatures = true,
    autoDetectFamilies = true,
    autoHarvestChats = true,
  } = settings;

  // 1. Intentar organizar documento pendiente
  if (autoOrganizeDocs) {
    const docRes = await processNextPendingDocument({ autoExtractSignatures, autoDetectFamilies }, logCallback);
    if (docRes.success) return { task: 'document_organized', details: docRes };
    if (docRes.error) return { task: 'document_error', details: docRes };

    // 1.5 Rescatar documentos adjuntos en mensajes que aún no están en documentación
    const rescueRes = await syncNextMissingMediaDocument(logCallback);
    if (rescueRes.success) return { task: 'media_rescued', details: rescueRes };
  }

  // 2. Intentar cosechar datos de chat
  if (autoHarvestChats) {
    const chatRes = await harvestNextClientChat(logCallback);
    if (chatRes.success) return { task: 'chat_harvested', details: chatRes };
  }

  return { task: 'idle', message: 'No hay tareas pendientes en este ciclo.' };
}

export async function runAgentCycle(settings = {}, logCallback = () => {}) {
  // Evitar que dos pestañas abiertas del mismo navegador procesen el mismo documento en paralelo
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request('pcbr_autopilot_agent_cycle', { ifAvailable: true }, async (lock) => {
      if (!lock) {
        return { task: 'idle', message: 'Ciclo en ejecución en otra pestaña.' };
      }
      return runAgentCycleInternal(settings, logCallback);
    });
  }
  return runAgentCycleInternal(settings, logCallback);
}

// ── 5. OBTENER COLA DE PRÓXIMAS TAREAS (BACKLOG) ─────────────────────────────
export async function getUpcomingQueue(limit = 8) {
  try {
    const { data: docs, error, count } = await supabase
      .from('documentos_pendientes')
      .select('id, cliente_id, nombre_archivo, tipo_contenido, fecha_recepcion', { count: 'exact' })
      .eq('verificado', false)
      .not('nombre_archivo', 'ilike', '%BORROSO%')
      .not('nombre_archivo', 'ilike', '%ERROR%')
      .not('nombre_archivo', 'ilike', '%HEIC%')
      .order('fecha_recepcion', { ascending: false })
      .limit(limit);

    if (error || !docs) return { items: [], totalPending: 0 };

    const clientIds = [...new Set(docs.map(d => d.cliente_id).filter(Boolean))];
    let clientMap = {};
    if (clientIds.length > 0) {
      const { data: clients } = await supabase
        .from('clientes')
        .select('id, nombre')
        .in('id', clientIds);
      if (clients) {
        clientMap = clients.reduce((acc, c) => ({ ...acc, [c.id]: c.nombre }), {});
      }
    }

    const enriched = docs.map(d => ({
      ...d,
      clientName: clientMap[d.cliente_id] || `Cliente #${d.cliente_id}`
    }));

    return { items: enriched, totalPending: count || docs.length };
  } catch {
    return { items: [], totalPending: 0 };
  }
}
