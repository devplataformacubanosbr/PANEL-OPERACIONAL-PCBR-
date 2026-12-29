import { supabase } from '../supabaseClient';
import { isAllowedUploadMime, resolveFileMime } from '../utils/storageFileMime';
import { comparePersonNames, normalizeDocCode } from '../utils/personMatcher';
import { isChatDocumentMedia, resolveChatDocumentMime } from '../utils/chatDocumentMedia';
import { classifiedDocumentPatch, resolveStoredDocumentType } from '../utils/documentExtractionPolicy';

export const CHAT_DOCUMENT_GAP_SINCE = '2026-10-22T20:41:09.000Z';

const BUCKET = 'documentos_operacionales';
const MAX_SIZE_MB = 10;

export { resolveFileMime };

/**
 * Valida un archivo antes de subirlo.
 * @param {File} file
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateFile(file) {
  if (!file) return { valid: false, error: 'No se seleccionó ningún archivo.' };
  if (file.size > MAX_SIZE_MB * 1024 * 1024) return { valid: false, error: `El archivo supera el límite de ${MAX_SIZE_MB}MB.` };
  const mime = resolveFileMime(file);
  if (!isAllowedUploadMime(mime)) return { valid: false, error: `Tipo de archivo no permitido: ${file.type || mime || 'desconocido'}` };
  return { valid: true, mime };
}

/**
 * Genera una URL firmada de corta duración (por defecto 60s) para un documento.
 * @param {string} storagePath - Ruta del archivo en el bucket.
 * @param {number} [expiresSec=60] - Tiempo de expiración en segundos.
 * @returns {Promise<string>}
 */
export async function getSignedUrl(storagePath, _expiresSec = 3600, preferredBucket = BUCKET) {
  try {
    if (!storagePath) return null;
    if (storagePath.startsWith('http')) return storagePath;

    const bucketsToTry = preferredBucket === 'whatsapp_media'
      ? ['whatsapp_media', BUCKET]
      : [BUCKET, 'whatsapp_media'];

    let lastError = null;
    for (const bkt of bucketsToTry) {
      const { data, error } = await supabase.storage
        .from(bkt)
        .createSignedUrl(storagePath, _expiresSec);

      if (!error && data?.signedUrl) {
        return data.signedUrl;
      }
      lastError = error;

      // Fallback para rutas con caracteres especiales si el path sin codificar falló
      const encodedPath = storagePath.split('/').map(segment => encodeURIComponent(segment)).join('/');
      if (encodedPath !== storagePath) {
        const { data: encData, error: encErr } = await supabase.storage
          .from(bkt)
          .createSignedUrl(encodedPath, _expiresSec);
        if (!encErr && encData?.signedUrl) {
          return encData.signedUrl;
        }
      }
    }

    throw lastError || new Error('No se pudo generar URL firmada');
  } catch (err) {
    console.error('[storageService] getSignedUrl error:', err);
    throw err;
  }
}

/**
 * Sube un documento al bucket de Supabase y lo registra en la tabla documentos_operacionales.
 */
export async function uploadDocument(file, clientId, customName = null, customType = null) {
  const validation = validateFile(file);
  if (!validation.valid) return { data: null, error: validation.error };

  try {
    const mime = validation.mime || resolveFileMime(file);
    const ext = (file.name.split('.').pop() || 'bin').toLowerCase();
    const uniqueName = `${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`;
    const storagePath = `${clientId}/${uniqueName}`;

    // 1. Subir al Storage
    const { error: uploadError } = await supabase.storage
      .from(BUCKET)
      .upload(storagePath, file, { upsert: false, contentType: mime });

    if (uploadError) throw uploadError;

    // 2. Registrar en la base de datos con la ruta relativa en lugar de URL pública
    const { data: docRecord, error: dbError } = await supabase
      .from('documentos_operacionales')
      .insert({
        id_cliente: clientId,
        tipo_documento: customType || (mime.startsWith('image/') ? 'FOTO' : 'DOCUMENTO'),
        nombre_archivo: customName || file.name,
        url_archivo: storagePath,
        tamaño_bytes: file.size,
        tipo_contenido: mime,
        subido_por: 'Admin',
        estado: 'pendiente',
      })
      .select()
      .single();

    if (dbError) throw dbError;

    return { data: docRecord, error: null };
  } catch (err) {
    console.error('[storageService] uploadDocument error:', err);
    return { data: null, error: err.message || 'Error desconocido al subir el archivo.' };
  }
}

/**
 * Guarda el tipo detectado por la IA. En WhatsApp el tipo vive en el nombre,
 * porque documentos_pendientes no tiene columna tipo_documento.
 */
export async function saveDocumentClassification(doc, aiData, extra = {}) {
  if (!doc?.id || !aiData) return null;
  const patch = { ...classifiedDocumentPatch(doc, aiData, doc.nombre_archivo), ...extra };
  const isPending = typeof doc.id === 'string' && String(doc.id).includes('-');
  const table = isPending ? 'documentos_pendientes' : 'documentos_operacionales';
  const { error } = await supabase.from(table).update(patch).eq('id', doc.id);
  if (error) throw error;
  return patch;
}

/**
 * Elimina un documento del Storage y de la base de datos.
 * Los documentos que llegaron por Kommo/WhatsApp (id uuid, tabla
 * documentos_pendientes) viven en el bucket whatsapp_media, no en el bucket
 * de documentos subidos a mano — hay que borrar del bucket/tabla correctos.
 */
export async function deleteDocument(doc) {
  try {
    const isPendiente = typeof doc.id === 'string' && doc.id.includes('-');
    const bucket = isPendiente ? 'whatsapp_media' : BUCKET;
    const table = isPendiente ? 'documentos_pendientes' : 'documentos_operacionales';

    let storagePath = doc.url_archivo;
    if (storagePath?.startsWith('http')) {
        const urlParts = storagePath.split(`/${bucket}/`);
        storagePath = urlParts?.length === 2 ? urlParts[1].split('?')[0] : null;
    }

    if (storagePath) {
      const { error: storageErr } = await supabase.storage.from(bucket).remove([storagePath]);
      if (storageErr) console.warn('[storageService] Storage remove warning:', storageErr.message);
    }

    // Eliminar el registro de la DB
    const { error: dbError } = await supabase.from(table).delete().eq('id', doc.id);
    if (dbError) throw dbError;

    return { success: true, error: null };
  } catch (err) {
    console.error('[storageService] deleteDocument error:', err);
    return { success: false, error: err.message || 'Error eliminando el documento.' };
  }
}

function mediaPathKey(urlOrPath) {
  const loc = parseStorageLocation(urlOrPath, 'whatsapp_media');
  if (loc.path) return loc.path;
  return String(urlOrPath || '').split('?')[0];
}

/**
 * Recupera adjuntos del chat que nunca llegaron a documentos_pendientes
 * y los registra en la ficha para que aparezcan en Documentos.
 */
export async function ensureClientChatDocuments(clientId) {
  if (!clientId) return { inserted: 0 };
  const { data: msgs, error } = await supabase
    .from('mensajes')
    .select('id, media_url, media_type, media_name, telefono, fecha_recepcion')
    .eq('cliente_id', clientId)
    .not('media_url', 'is', null)
    .neq('media_url', '');
  if (error) throw error;

  const candidates = (msgs || []).filter((msg) => isChatDocumentMedia(msg.media_type, msg.media_name, msg.media_url));
  if (candidates.length === 0) return { inserted: 0 };

  const [pendRes, opRes] = await Promise.all([
    supabase.from('documentos_pendientes').select('url_archivo').eq('cliente_id', clientId),
    supabase.from('documentos_operacionales').select('url_archivo').eq('id_cliente', clientId),
  ]);
  if (pendRes.error) throw pendRes.error;
  if (opRes.error) throw opRes.error;

  const existing = new Set(
    [...(pendRes.data || []), ...(opRes.data || [])]
      .map((doc) => mediaPathKey(doc.url_archivo))
      .filter(Boolean)
  );

  const rows = [];
  for (const msg of candidates) {
    const key = mediaPathKey(msg.media_url);
    if (!key || existing.has(key) || existing.has(msg.media_url)) continue;
    existing.add(key);
    rows.push({
      cliente_id: clientId,
      telefono: msg.telefono || null,
      url_archivo: msg.media_url,
      nombre_archivo: msg.media_name || 'Documento de WhatsApp',
      tipo_contenido: resolveChatDocumentMime(msg.media_type, msg.media_name, msg.media_url),
      origen: 'kommo',
      verificado: false,
      fecha_recepcion: msg.fecha_recepcion || new Date().toISOString(),
    });
  }
  if (rows.length === 0) return { inserted: 0 };

  const { error: batchErr } = await supabase.from('documentos_pendientes').insert(rows);
  if (!batchErr) return { inserted: rows.length };

  let inserted = 0;
  for (const row of rows) {
    const { error: insErr } = await supabase.from('documentos_pendientes').insert(row);
    if (!insErr) inserted += 1;
  }
  return { inserted };
}

/**
 * Si la ficha es de un familiar creado por un documento y todavía no tiene
 * archivos, recupera el único adjunto del titular recibido cerca del alta.
 */
function filenameMatchesClient(filename, clientName) {
  const raw = String(filename || '').trim();
  if (!raw.includes(' - ')) return false;
  const labeledName = raw.split(' - ').slice(1).join(' - ').replace(/^⚠️\s*BORROSO\s*-\s*/i, '').trim();
  if (!labeledName) return false;
  return comparePersonNames(clientName, labeledName).same;
}

function extractedDocMatchesClient(client, aiData) {
  if (!aiData) return false;
  if (aiData.NOMBRE_COMPLETO && comparePersonNames(client.nombre, aiData.NOMBRE_COMPLETO, { allowSingleTokenPartial: true }).same) {
    return true;
  }
  const storedCarnet = normalizeDocCode(client.campos_personalizados?.carnet_identidad);
  const extractedCarnet = normalizeDocCode(aiData.CARNET_IDENTIDAD);
  if (storedCarnet && extractedCarnet && storedCarnet === extractedCarnet) return true;
  const storedPassport = normalizeDocCode(client.campos_personalizados?.numero_pasaporte);
  const extractedPassport = normalizeDocCode(aiData.NUMERO_PASAPORTE || aiData.NUMERO_DOCUMENTO);
  if (storedPassport && extractedPassport && storedPassport === extractedPassport) return true;
  const storedCpf = String(client.cpf || '').replace(/\D/g, '');
  const extractedCpf = String(aiData.CPF || '').replace(/\D/g, '');
  return Boolean(storedCpf.length === 11 && storedCpf === extractedCpf);
}

async function matchFamilyDocumentsByOcr(client, messages) {
  const { analyzeIncomingDocument } = await import('./aiService');
  const matched = [];
  const createdAt = new Date(client.creado_en).getTime();
  const ordered = [...messages].sort((a, b) => (
    Math.abs(new Date(a.fecha_recepcion || 0).getTime() - createdAt)
    - Math.abs(new Date(b.fecha_recepcion || 0).getTime() - createdAt)
  )).slice(0, 8);

  for (const msg of ordered) {
    try {
      const blob = await downloadDocumentBlob({
        id: 'chat-media',
        url_archivo: msg.media_url,
        tipo_contenido: msg.media_type,
        nombre_archivo: msg.media_name,
      });
      const file = new File([blob], msg.media_name || 'documento.jpg', { type: msg.media_type || blob.type || 'image/jpeg' });
      const aiData = await analyzeIncomingDocument(file);
      if (extractedDocMatchesClient(client, aiData)) matched.push(msg);
    } catch (err) {
      console.warn('[storageService] No se pudo identificar el adjunto del familiar:', err);
    }
  }
  return matched;
}

async function ensureFamilyLinkedDocument(clientId, { ocr = true, ocrRecentDays = 14 } = {}) {
  const { data: client, error: clientErr } = await supabase
    .from('clientes')
    .select('id, nombre, cpf, canal_adquisicion, creado_en, campos_personalizados')
    .eq('id', clientId)
    .maybeSingle();
  if (clientErr) throw clientErr;
  if (!client || client.canal_adquisicion !== 'Familiar Vinculado' || !client.creado_en) return { inserted: 0 };

  const [{ data: ownPend }, { data: ownOps }] = await Promise.all([
    supabase.from('documentos_pendientes').select('id').eq('cliente_id', clientId).limit(1),
    supabase.from('documentos_operacionales').select('id').eq('id_cliente', clientId).limit(1),
  ]);
  if ((ownPend && ownPend.length > 0) || (ownOps && ownOps.length > 0)) return { inserted: 0 };

  const { data: relations, error: relErr } = await supabase
    .from('relaciones_clientes')
    .select('cliente_id, cliente_relacionado_id')
    .or(`cliente_id.eq.${clientId},cliente_relacionado_id.eq.${clientId}`);
  if (relErr) throw relErr;

  const relatedIds = [...new Set((relations || []).map((rel) => (
    String(rel.cliente_id) === String(clientId) ? rel.cliente_relacionado_id : rel.cliente_id
  )).filter(Boolean))];
  if (relatedIds.length === 0) return { inserted: 0 };

  const createdAt = new Date(client.creado_en).getTime();
  const fromIso = new Date(createdAt - 20 * 60 * 1000).toISOString();
  const toIso = new Date(createdAt + 5 * 60 * 1000).toISOString();

  const [{ data: msgs, error: msgErr }, { data: relatedDocs, error: docsErr }] = await Promise.all([
    supabase
      .from('mensajes')
      .select('cliente_id, media_url, media_type, media_name, telefono, fecha_recepcion')
      .in('cliente_id', relatedIds)
      .not('media_url', 'is', null)
      .gte('fecha_recepcion', fromIso)
      .lte('fecha_recepcion', toIso),
    supabase
      .from('documentos_pendientes')
      .select('cliente_id, url_archivo, tipo_contenido, nombre_archivo, telefono, fecha_recepcion')
      .in('cliente_id', relatedIds)
      .gte('fecha_recepcion', fromIso)
      .lte('fecha_recepcion', toIso),
  ]);
  if (msgErr) throw msgErr;
  if (docsErr) throw docsErr;

  const candidates = [
    ...(msgs || []).filter((msg) => isChatDocumentMedia(msg.media_type, msg.media_name, msg.media_url)),
    ...(relatedDocs || [])
      .filter((doc) => isChatDocumentMedia(doc.tipo_contenido, doc.nombre_archivo, doc.url_archivo))
      .map((doc) => ({
        cliente_id: doc.cliente_id,
        media_url: doc.url_archivo,
        media_type: doc.tipo_contenido,
        media_name: doc.nombre_archivo,
        telefono: doc.telefono,
        fecha_recepcion: doc.fecha_recepcion,
      })),
  ];
  const byKey = new Map();
  for (const msg of candidates) {
    const key = mediaPathKey(msg.media_url);
    if (!key) continue;
    const previous = byKey.get(key);
    const labeled = String(msg.media_name || '').includes(' - ');
    const previousLabeled = String(previous?.media_name || '').includes(' - ');
    if (!previous || (labeled && !previousLabeled)) byKey.set(key, msg);
  }
  const unique = [...byKey.values()];
  const { data: relatedClients } = await supabase
    .from('clientes')
    .select('id, nombre')
    .in('id', relatedIds);
  const samePerson = (relatedClients || []).some((related) => comparePersonNames(client.nombre, related.nombre, { allowSingleTokenPartial: true }).same);
  const namedMatches = unique.filter((msg) => filenameMatchesClient(msg.media_name, client.nombre));
  const recentEnoughForOcr = createdAt >= Date.now() - ocrRecentDays * 86400000;
  const shouldOcr = ocr === true || (ocr === 'recent' && recentEnoughForOcr);

  let chosen = samePerson ? unique : (namedMatches.length > 0 ? namedMatches : (unique.length === 1 ? unique : []));
  if (chosen.length === 0 && unique.length > 0 && shouldOcr) {
    chosen = await matchFamilyDocumentsByOcr(client, unique);
  }
  if (chosen.length === 0) return { inserted: 0 };

  let inserted = 0;
  for (const msg of chosen) {
    const { data: existing } = await supabase
      .from('documentos_pendientes')
      .select('id, cliente_id, url_archivo')
      .in('cliente_id', [clientId, msg.cliente_id]);
    const alreadyHere = (existing || []).some((doc) => String(doc.cliente_id) === String(clientId) && mediaPathKey(doc.url_archivo) === mediaPathKey(msg.media_url));
    if (alreadyHere) continue;

    const match = (existing || []).find((doc) => String(doc.cliente_id) === String(msg.cliente_id) && mediaPathKey(doc.url_archivo) === mediaPathKey(msg.media_url));
    if (match && !samePerson) {
      const { error: moveErr } = await supabase
        .from('documentos_pendientes')
        .update({ cliente_id: clientId })
        .eq('id', match.id);
      if (moveErr) throw moveErr;
      inserted += 1;
      continue;
    }

    const { error: insErr } = await supabase.from('documentos_pendientes').insert({
      cliente_id: clientId,
      telefono: msg.telefono || null,
      url_archivo: msg.media_url,
      nombre_archivo: msg.media_name || 'Documento de WhatsApp',
      tipo_contenido: resolveChatDocumentMime(msg.media_type, msg.media_name, msg.media_url),
      origen: 'kommo',
      verificado: false,
      fecha_recepcion: msg.fecha_recepcion || client.creado_en,
    });
    if (insErr) throw insErr;
    inserted += 1;
  }
  return { inserted };
}

async function fetchClientPage(cursor, pageSize = 60) {
  let query = supabase
    .from('clientes')
    .select('id, canal_adquisicion, creado_en')
    .order('id', { ascending: false })
    .limit(pageSize);
  if (cursor) query = query.lt('id', cursor);
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

async function clientIdsWithGapMedia(clientIds, since) {
  if (clientIds.length === 0) return [];
  const { data, error } = await supabase
    .from('mensajes')
    .select('cliente_id, media_url, media_type, media_name, fecha_recepcion')
    .in('cliente_id', clientIds)
    .not('media_url', 'is', null)
    .neq('media_url', '');
  if (error) throw error;

  const sinceMs = new Date(since).getTime();
  const found = new Set();
  for (const msg of data || []) {
    if (!msg.cliente_id || found.has(msg.cliente_id)) continue;
    if (new Date(msg.fecha_recepcion || 0).getTime() < sinceMs) continue;
    if (!isChatDocumentMedia(msg.media_type, msg.media_name, msg.media_url)) continue;
    found.add(msg.cliente_id);
  }
  return [...found];
}

/**
 * Recupera en segundo plano los adjuntos del chat que no quedaron en Documentos.
 * Recorre las fichas de la más nueva a la más vieja, usando el índice por cliente.
 * Los familiares recientes se identifican con OCR; los más viejos se resuelven al abrir la ficha.
 */
export async function rescueMissingChatDocuments({ since = CHAT_DOCUMENT_GAP_SINCE, onProgress = null, familyOcr = 'recent' } = {}) {
  let inserted = 0;
  let failed = 0;
  let clients = 0;
  let familiars = 0;
  let cursor = null;

  for (let page = 0; page < 600; page += 1) {
    let clientRows = [];
    try {
      clientRows = await fetchClientPage(cursor);
    } catch (err) {
      failed += 1;
      console.warn('[storageService] No se pudo leer el lote de clientes para recuperar documentos:', err);
      break;
    }
    if (clientRows.length === 0) break;
    cursor = clientRows[clientRows.length - 1].id;

    let mediaClientIds = [];
    try {
      mediaClientIds = await clientIdsWithGapMedia(clientRows.map((row) => row.id), since);
    } catch (err) {
      failed += 1;
      console.warn('[storageService] No se pudieron leer los adjuntos del lote:', err);
    }

    for (const clientId of mediaClientIds) {
      clients += 1;
      try {
        const result = await ensureClientChatDocuments(clientId);
        inserted += result.inserted || 0;
      } catch (err) {
        failed += 1;
        console.warn('[storageService] No se pudo recuperar el chat del cliente', clientId, err);
      }
    }

    for (const row of clientRows) {
      if (row.canal_adquisicion !== 'Familiar Vinculado') continue;
      if (row.creado_en && new Date(row.creado_en).getTime() < new Date(since).getTime()) continue;
      familiars += 1;
      try {
        const result = await ensureFamilyLinkedDocument(row.id, { ocr: familyOcr, ocrRecentDays: 14 });
        inserted += result.inserted || 0;
      } catch (err) {
        failed += 1;
        console.warn('[storageService] No se pudo recuperar el documento del familiar', row.id, err);
      }
    }

    if (onProgress) onProgress({ current: clients, total: clients, inserted, failed });
    if (clientRows.length < 60) break;
  }

  return { inserted, failed, clients, familiars };
}

/**
 * Obtiene todos los documentos de un cliente ordenados por fecha descendente.
 * Combina documentos_operacionales (subidos a mano desde el dashboard) con
 * documentos_pendientes (archivos que un cliente mandó por WhatsApp/Kommo,
 * pendientes de que el equipo los revise/verifique) en una sola lista.
 */
export async function getDocuments(clientId) {
  try {
    await ensureClientChatDocuments(clientId);
    await ensureFamilyLinkedDocument(clientId);
  } catch (rescueErr) {
    console.warn('[storageService] No se pudieron recuperar adjuntos del chat:', rescueErr);
  }

  const [operacionales, pendientes] = await Promise.all([
    supabase
      .from('documentos_operacionales')
      .select('*')
      .eq('id_cliente', clientId)
      .order('creado_en', { ascending: false }),
    supabase
      .from('documentos_pendientes')
      .select('*')
      .eq('cliente_id', clientId)
      .order('fecha_recepcion', { ascending: false }),
  ]);

  if (operacionales.error) throw operacionales.error;
  if (pendientes.error) throw pendientes.error;

  const normalizedPendientes = (pendientes.data || []).map((doc) => {
    let extractedType = 'DOCUMENTO DE WHATSAPP';
    const match = (doc.nombre_archivo || '').match(/^([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ0-9_ ]{1,28})\s+-\s+/i);
    if (match && !/^[0-9a-f]{8}$/i.test(match[1].trim())) {
      extractedType = match[1].trim().toUpperCase();
    }
    const normalized = {
      ...doc,
      id_cliente: doc.cliente_id,
      creado_en: doc.fecha_recepcion,
      tipo_documento: extractedType,
      subido_por: 'Kommo',
      estado: doc.verificado ? 'verificado' : 'pendiente',
    };
    return { ...normalized, tipo_documento: resolveStoredDocumentType(normalized) };
  });

  const normalizedOperacionales = (operacionales.data || []).map((doc) => ({
    ...doc,
    tipo_documento: resolveStoredDocumentType(doc),
  }));

  return [...normalizedOperacionales, ...normalizedPendientes].sort(
    (a, b) => new Date(b.creado_en) - new Date(a.creado_en)
  );
}

/**
 * Extrae el bucket y ruta relativa si `urlOrPath` es una ruta de Storage o una URL
 * firmada/pública de Supabase Storage.
 */
export function parseStorageLocation(urlOrPath, defaultBucket = BUCKET) {
  if (!urlOrPath) return { bucket: defaultBucket, path: null, isExternalHttp: false };
  const str = String(urlOrPath).trim();
  if (!str.startsWith('http')) {
    return { bucket: defaultBucket, path: str, isExternalHttp: false };
  }

  for (const bkt of ['whatsapp_media', BUCKET]) {
    const marker = `/${bkt}/`;
    const idx = str.indexOf(marker);
    if (idx !== -1) {
      const rawPath = str.slice(idx + marker.length).split('?')[0];
      return { bucket: bkt, path: decodeURIComponent(rawPath), isExternalHttp: false };
    }
  }

  return { bucket: defaultBucket, path: null, isExternalHttp: true };
}

/**
 * Descarga los bytes (Blob) de un documento desde Supabase Storage (con fallback
 * entre buckets y fetch externo si aplica). Evita URLs firmadas expiradas.
 */
export async function downloadDocumentBlob(docOrUrl) {
  const isDocObj = typeof docOrUrl === 'object' && docOrUrl !== null;
  const urlOrPath = isDocObj ? docOrUrl.url_archivo : docOrUrl;
  if (!urlOrPath) throw new Error('No se especificó la ruta o URL del documento.');

  const isPendiente = isDocObj && typeof docOrUrl.id === 'string' && docOrUrl.id.includes('-');
  const preferredBucket = isPendiente || String(urlOrPath).includes('/whatsapp_media/')
    ? 'whatsapp_media'
    : BUCKET;
  const secondaryBucket = preferredBucket === 'whatsapp_media' ? BUCKET : 'whatsapp_media';

  const loc = parseStorageLocation(urlOrPath, preferredBucket);

  if (loc.path) {
    const bucketsToTry = [...new Set([loc.bucket, preferredBucket, secondaryBucket])];
    for (const bkt of bucketsToTry) {
      const { data, error } = await supabase.storage.from(bkt).download(loc.path);
      if (!error && data) return data;

      const encodedPath = loc.path.split('/').map(s => encodeURIComponent(s)).join('/');
      if (encodedPath !== loc.path) {
        const { data: encData, error: encErr } = await supabase.storage.from(bkt).download(encodedPath);
        if (!encErr && encData) return encData;
      }
    }
  }

  if (String(urlOrPath).startsWith('http')) {
    const res = await fetch(urlOrPath);
    if (!res.ok) throw new Error(`Error al descargar archivo: HTTP ${res.status}`);
    const blob = await res.blob();
    const head = await blob.slice(0, 32).text();
    if (head.toLowerCase().includes('<!doctype') || head.toLowerCase().includes('<html')) {
      throw new Error('La URL devolvió una página HTML en lugar del archivo.');
    }
    return blob;
  }

  throw new Error('No se pudo descargar el archivo desde Storage.');
}

const MIME_TO_EXT = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
};

/**
 * Descarga un documento directamente al dispositivo del usuario con nombre y
 * extensión correctos, funcionando tanto para documentos_operacionales como
 * para documentos_pendientes (whatsapp_media).
 */
export async function downloadDocumentFile(doc) {
  const blob = await downloadDocumentBlob(doc);
  const mime = (blob.type || doc?.tipo_contenido || '').toLowerCase().split(';')[0].trim();
  let filename = (doc?.nombre_archivo || 'documento').trim();
  const hasKnownExt = /\.(pdf|jpe?g|png|webp|gif|docx?|txt)$/i.test(filename);
  if (!hasKnownExt) {
    let ext = MIME_TO_EXT[mime] || '';
    if (!ext && doc?.url_archivo) {
      const urlExtMatch = String(doc.url_archivo).split('?')[0].match(/\.(pdf|jpe?g|png|webp|gif|docx?)$/i);
      if (urlExtMatch) ext = `.${urlExtMatch[1].toLowerCase()}`;
    }
    if (ext) filename += ext;
  }

  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    window.URL.revokeObjectURL(url);
    a.remove();
  }, 1000);
  return { filename };
}

/**
 * Reasigna un documento a otro cliente.
 * Los documentos que llegaron por Kommo/WhatsApp (id uuid) viven en
 * documentos_pendientes y usan la columna `cliente_id`, no `id_cliente`
 * de documentos_operacionales.
 */
export async function reassignDocument(documentId, newClientId, newFileName = null, options = {}) {
  try {
    const isPendiente = typeof documentId === 'string' && documentId.includes('-');
    const table = isPendiente ? 'documentos_pendientes' : 'documentos_operacionales';
    const column = isPendiente ? 'cliente_id' : 'id_cliente';
    const markVerified = options.markVerified !== false;

    const updates = { [column]: newClientId };
    if (newFileName) updates.nombre_archivo = newFileName;
    if (markVerified) {
      if (isPendiente) updates.verificado = true;
      else updates.estado = 'verificado';
    }

    const { error } = await supabase
      .from(table)
      .update(updates)
      .eq('id', documentId);
    if (error) throw error;
    return { success: true, error: null };
  } catch (err) {
    console.error('[storageService] reassignDocument error:', err);
    return { success: false, error: err.message || 'Error al reasignar el documento.' };
  }
}
