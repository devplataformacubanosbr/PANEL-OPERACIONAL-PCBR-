/**
 * dataQualityService.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Capa de servicio para auditoría, limpieza, rescate y normalización masiva
 * de datos existentes en la base de datos (clientes, mensajes y documentos).
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { supabase } from '../supabaseClient';
import {
  validateAndFormatCpf,
  validateAndFormatEmail,
  parseBrazilianAddress,
  extractEntitiesRegex
} from '../utils/entityParser';
import {
  arePhonesEquivalent,
  cleanCpfDigits,
  comparePersonNames,
  isPlaceholderName,
  normalizePersonName,
} from '../utils/personMatcher';
import { parseStorageLocation, rescueMissingChatDocuments } from './storageService';

/**
 * Obtiene un diagnóstico del estado actual de calidad de los datos en la base de datos.
 */
export async function getDatabaseHealthReport() {
  const [
    totalClientsRes,
    conCpfRes,
    formattedCpfRes,
    conEmailRes,
    conTelefonoRes,
    conNacimientoRes,
    conDireccionRes,
    conCustomFieldsRes,
    docsOpRes,
    docsPendRes,
    mensajesRes
  ] = await Promise.all([
    supabase.from('clientes').select('id', { count: 'exact', head: true }),
    supabase.from('clientes').select('id', { count: 'exact', head: true }).not('cpf', 'is', null).neq('cpf', ''),
    supabase.from('clientes').select('id', { count: 'exact', head: true }).filter('cpf', 'match', '^[0-9]{3}\\.[0-9]{3}\\.[0-9]{3}-[0-9]{2}$'),
    supabase.from('clientes').select('id', { count: 'exact', head: true }).not('email', 'is', null).neq('email', ''),
    supabase.from('clientes').select('id', { count: 'exact', head: true }).not('telefono', 'is', null).neq('telefono', ''),
    supabase.from('clientes').select('id', { count: 'exact', head: true }).not('fecha_nacimiento', 'is', null).neq('fecha_nacimiento', ''),
    supabase.from('clientes').select('id', { count: 'exact', head: true }).not('direccion', 'is', null).neq('direccion', '').neq('direccion', '{}'),
    supabase.from('clientes').select('id', { count: 'exact', head: true }).not('campos_personalizados', 'is', null),
    supabase.from('documentos_operacionales').select('id', { count: 'exact', head: true }),
    supabase.from('documentos_pendientes').select('id', { count: 'exact', head: true }),
    supabase.from('mensajes').select('id', { count: 'exact', head: true }),
  ]);

  const totalClientes = totalClientsRes.count || 0;

  return {
    totalClientes,
    conCpf: conCpfRes.count || 0,
    cpfFormateados: formattedCpfRes.count || 0,
    cpfSinFormato: (conCpfRes.count || 0) - (formattedCpfRes.count || 0),
    sinCpf: totalClientes - (conCpfRes.count || 0),
    conEmail: conEmailRes.count || 0,
    conTelefono: conTelefonoRes.count || 0,
    conNacimiento: conNacimientoRes.count || 0,
    conDireccion: conDireccionRes.count || 0,
    conCamposPersonalizados: conCustomFieldsRes.count || 0,
    documentosOperacionales: docsOpRes.count || 0,
    documentosPendientes: docsPendRes.count || 0,
    totalMensajes: mensajesRes.count || 0,
  };
}

/**
 * Normaliza y valida todos los CPFs existentes en la tabla `clientes`.
 * Si tienen 11 dígitos y pasan el algoritmo módulo 11, los formatea a XXX.XXX.XXX-XX.
 */
export async function normalizeExistingCpfs(onProgress = null) {
  const { data: clients, error } = await supabase
    .from('clientes')
    .select('id, cpf')
    .not('cpf', 'is', null)
    .neq('cpf', '');

  if (error) throw error;
  if (!clients || clients.length === 0) return { checked: 0, updated: 0, invalid: 0 };

  let updated = 0;
  let invalid = 0;
  const total = clients.length;

  for (let i = 0; i < total; i++) {
    const c = clients[i];
    const formatted = validateAndFormatCpf(c.cpf);
    if (formatted) {
      if (formatted !== c.cpf) {
        await supabase.from('clientes').update({ cpf: formatted }).eq('id', c.id);
        updated += 1;
      }
    } else {
      invalid += 1;
    }

    if (onProgress && (i % 50 === 0 || i === total - 1)) {
      onProgress({ current: i + 1, total, updated, invalid });
    }
  }

  return { checked: total, updated, invalid };
}

/**
 * Normaliza todos los correos electrónicos de clientes a minúsculas y sin espacios.
 */
export async function normalizeExistingEmails() {
  const { data: clients, error } = await supabase
    .from('clientes')
    .select('id, email')
    .not('email', 'is', null)
    .neq('email', '');

  if (error) throw error;
  if (!clients) return { updated: 0 };

  let updated = 0;
  for (const c of clients) {
    const clean = validateAndFormatEmail(c.email);
    if (clean && clean !== c.email) {
      await supabase.from('clientes').update({ email: clean }).eq('id', c.id);
      updated += 1;
    }
  }

  return { updated };
}

/**
 * Rescata datos (CPF, Email, Teléfono, Dirección) desde los mensajes de WhatsApp/Kommo
 * de clientes que actualmente tienen esos campos vacíos.
 */
export async function harvestChatEntities(onProgress = null) {
  // 1. Obtener mensajes de clientes sin CPF o sin email
  const { data: messages, error } = await supabase
    .from('mensajes')
    .select('cliente_id, texto')
    .not('texto', 'is', null)
    .neq('texto', '')
    .order('fecha_recepcion', { ascending: false });

  if (error) throw error;
  if (!messages || messages.length === 0) return { cpfsFound: 0, emailsFound: 0, addressesFound: 0 };

  // Agrupar mensajes por cliente
  const clientMessages = new Map();
  for (const m of messages) {
    if (!m.cliente_id) continue;
    if (!clientMessages.has(m.cliente_id)) {
      clientMessages.set(m.cliente_id, []);
    }
    clientMessages.get(m.cliente_id).push(m.texto);
  }

  let cpfsFound = 0;
  let emailsFound = 0;
  let addressesFound = 0;
  const clientIds = [...clientMessages.keys()];
  const total = clientIds.length;

  for (let i = 0; i < total; i++) {
    const clientId = clientIds[i];
    const texts = clientMessages.get(clientId);
    const fullText = texts.join('\n');

    // Extraer entidades deterministas
    const entities = extractEntitiesRegex(fullText);

    // Verificar estado actual del cliente
    const { data: client } = await supabase
      .from('clientes')
      .select('id, cpf, email, telefono, direccion, ciudad, estado')
      .eq('id', clientId)
      .single();

    if (!client) continue;

    const updates = {};

    // 1. Aplicar CPF válido si no tenía
    if ((!client.cpf || client.cpf.trim() === '') && entities.cpfs.length > 0) {
      updates.cpf = entities.cpfs[0];
      cpfsFound += 1;
    }

    // 2. Aplicar Email si no tenía
    if ((!client.email || client.email.trim() === '') && entities.emails.length > 0) {
      updates.email = entities.emails[0];
      emailsFound += 1;
    }

    // 3. Aplicar Teléfono si no tenía
    if ((!client.telefono || client.telefono.trim() === '') && entities.phones.length > 0) {
      updates.telefono = entities.phones[0];
    }

    // 4. Aplicar Dirección si no tenía
    if ((!client.direccion || client.direccion === '{}') && entities.ceps.length > 0) {
      // Buscar la línea que contiene el CEP
      const addressLine = texts.find(t => entities.ceps.some(c => t.includes(c.replace('-', '')) || t.includes(c)));
      if (addressLine) {
        const parsedAddr = parseBrazilianAddress(addressLine);
        if (parsedAddr && parsedAddr.endereco) {
          updates.direccion = JSON.stringify(parsedAddr);
          if (parsedAddr.cidade && !client.ciudad) updates.ciudad = parsedAddr.cidade;
          if (parsedAddr.estado && !client.estado) updates.estado = parsedAddr.estado;
          addressesFound += 1;
        }
      }
    }

    if (Object.keys(updates).length > 0) {
      await supabase.from('clientes').update(updates).eq('id', clientId);
    }

    if (onProgress && (i % 20 === 0 || i === total - 1)) {
      onProgress({ current: i + 1, total, cpfsFound, emailsFound, addressesFound });
    }
  }

  return { cpfsFound, emailsFound, addressesFound };
}

/**
 * Normaliza los nombres de tipos de documento en `documentos_operacionales`
 * (corrige registros guardados con nombres de archivo o variantes como tipo_documento).
 */
export async function normalizeDocumentTypes() {
  const { data: docs, error } = await supabase
    .from('documentos_operacionales')
    .select('id, tipo_documento, nombre_archivo');

  if (error) throw error;
  if (!docs) return { updated: 0 };

  let updated = 0;
  for (const doc of docs) {
    const rawType = (doc.tipo_documento || '').toUpperCase();
    let newType = null;

    if (rawType.startsWith('CPF - ') || rawType === 'CPF') newType = 'CPF';
    else if (rawType.startsWith('PASAPORTE - ') || rawType === 'PASAPORTE') newType = 'PASAPORTE';
    else if (rawType.startsWith('RNM - ') || rawType.startsWith('PROTOCOLO RNM - ') || rawType === 'RNM') newType = 'RNM';
    else if (rawType.startsWith('PROTOCOLO REFUGIO - ') || rawType.includes('SISCONARE')) newType = 'RECIBO SISCONARE';
    else if (rawType.startsWith('REQ ') || rawType.startsWith('FORMULARIO ') || rawType.startsWith('DESPACHO ') || rawType.startsWith('ALTERAÇÃO ')) newType = 'FORMULARIO';
    else if (rawType === 'FATURA.JPEG' || rawType.includes('FATURA')) newType = 'COMPROBANTE';
    else if (rawType === 'IMAGEN KOMMO') newType = 'DOCUMENTO';

    if (newType && newType !== doc.tipo_documento) {
      await supabase.from('documentos_operacionales').update({ tipo_documento: newType }).eq('id', doc.id);
      updated += 1;
    }
  }

  return { updated };
}

/**
 * Sincroniza campos migratorios almacenados en `campos_personalizados`
 * (ciudad, estado, etc.) hacia las columnas correspondientes de la tabla `clientes`.
 */
export async function synchronizeCustomFields() {
  const { data: clients, error } = await supabase
    .from('clientes')
    .select('id, ciudad, estado, direccion, campos_personalizados')
    .not('campos_personalizados', 'is', null);

  if (error) throw error;
  if (!clients) return { updated: 0 };

  let updated = 0;
  for (const c of clients) {
    const custom = c.campos_personalizados || {};
    const updates = {};

    // Sincronizar ciudad si estaba vacía en la columna pero presente en custom
    if ((!c.ciudad || c.ciudad.trim() === '') && (custom.cidade || custom.ciudad || custom.municipio)) {
      updates.ciudad = String(custom.cidade || custom.ciudad || custom.municipio).toUpperCase();
    }

    // Sincronizar estado si estaba vacío
    if ((!c.estado || c.estado.trim() === '') && (custom.estado || custom.uf)) {
      updates.estado = String(custom.estado || custom.uf).toUpperCase();
    }

    // Sincronizar dirección
    if ((!c.direccion || c.direccion === '{}') && (custom.endereco || custom.direccion)) {
      const dirVal = custom.endereco || custom.direccion;
      updates.direccion = typeof dirVal === 'object' ? JSON.stringify(dirVal) : String(dirVal);
    }

    if (Object.keys(updates).length > 0) {
      await supabase.from('clientes').update(updates).eq('id', c.id);
      updated += 1;
    }
  }

  return { updated };
}

/**
 * Escanea mensajes con adjuntos (WhatsApp/Kommo) y formularios (Tally) que
 * aún no existen en la documentación del cliente (`documentos_pendientes` /
 * `documentos_operacionales`), los descarga a Storage si hace falta y los registra.
 */
export async function syncMissingDocumentsFromSources(onProgress = null) {
  let rescuedFromForms = 0;
  let skipped = 0;
  let failed = 0;

  const chatRescue = await rescueMissingChatDocuments({
    familyOcr: 'recent',
    onProgress: (progress) => onProgress?.({
      current: progress.current,
      total: progress.total,
      rescuedFromChats: progress.inserted,
      rescuedFromForms: 0,
    }),
  });
  const rescuedFromChats = chatRescue.inserted || 0;

  // Formularios con URLs de archivos subidos (Tally)
  const { data: formRows } = await supabase
    .from('formularios_clientes')
    .select('id, cliente_id, tipo_formulario, respuestas')
    .limit(1000);

  const existingByClient = new Map();
  const loadClientExistingDocs = async (clienteId) => {
    if (existingByClient.has(clienteId)) return existingByClient.get(clienteId);
    const [pendRes, opRes] = await Promise.all([
      supabase.from('documentos_pendientes').select('url_archivo, nombre_archivo').eq('cliente_id', clienteId),
      supabase.from('documentos_operacionales').select('url_archivo, nombre_archivo').eq('id_cliente', clienteId),
    ]);
    if (pendRes.error) throw pendRes.error;
    if (opRes.error) throw opRes.error;
    const urlSet = new Set();
    const pathSet = new Set();
    const nameSet = new Set();
    for (const d of [...(pendRes.data || []), ...(opRes.data || [])]) {
      if (d.url_archivo) {
        urlSet.add(d.url_archivo);
        const loc = parseStorageLocation(d.url_archivo, 'whatsapp_media');
        if (loc.path) pathSet.add(loc.path);
      }
      if (d.nombre_archivo) nameSet.add(d.nombre_archivo.toLowerCase());
    }
    const entry = { urlSet, pathSet, nameSet };
    existingByClient.set(clienteId, entry);
    return entry;
  };

  // Rescatar URLs de archivos adjuntos guardadas en formularios_clientes (Tally)
  for (const form of (formRows || [])) {
    if (!form.cliente_id || !form.respuestas || typeof form.respuestas !== 'object') continue;
    const existing = await loadClientExistingDocs(form.cliente_id);

    const flatUrls = [];
    const scanObj = (obj, prefix = '') => {
      for (const [k, v] of Object.entries(obj || {})) {
        if (typeof v === 'string' && v.startsWith('http') && /(tally|storage|amazonaws|upload|file|pdf|jpg|jpeg|png|webp)/i.test(v)) {
          flatUrls.push({ label: prefix || k, url: v });
        } else if (Array.isArray(v)) {
          v.forEach((item) => {
            if (typeof item === 'string' && item.startsWith('http')) flatUrls.push({ label: k, url: item });
            else if (item && typeof item === 'object' && typeof item.url === 'string' && item.url.startsWith('http')) {
              flatUrls.push({ label: k, url: item.url, name: item.name });
            }
          });
        } else if (v && typeof v === 'object') {
          scanObj(v, k);
        }
      }
    };
    scanObj(form.respuestas);

    for (const item of flatUrls) {
      const docLabel = `${item.label}${item.name ? ' - ' + item.name : ''}`.slice(0, 180);
      if (existing.urlSet.has(item.url) || existing.nameSet.has(docLabel.toLowerCase())) {
        skipped++;
        continue;
      }
      try {
        const resp = await fetch(item.url);
        if (!resp.ok) { failed++; continue; }
        const blob = await resp.blob();
        const mimeType = resp.headers.get('content-type') || blob.type || 'application/octet-stream';
        const rawExt = (item.name || '').split('.').pop()?.toLowerCase() || (mimeType.split('/')[1] || 'bin').split(';')[0];
        const ext = rawExt.replace(/[^a-z0-9]/g, '') || 'bin';
        const storagePath = `${form.cliente_id}/${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`;

        const { error: upErr } = await supabase.storage
          .from('documentos_operacionales')
          .upload(storagePath, blob, { contentType: mimeType, upsert: false });
        if (upErr) { failed++; continue; }

        const { error: insErr } = await supabase.from('documentos_operacionales').insert({
          id_cliente: form.cliente_id,
          tipo_documento: mimeType.startsWith('image/') ? 'FOTO' : 'COMPROBANTE',
          nombre_archivo: docLabel,
          url_archivo: storagePath,
          tamaño_bytes: blob.size,
          tipo_contenido: mimeType,
          subido_por: 'Tally Form',
          estado: 'pendiente',
        });
        if (!insErr) {
          rescuedFromForms++;
          existing.urlSet.add(item.url);
          existing.nameSet.add(docLabel.toLowerCase());
        } else {
          failed++;
        }
      } catch {
        failed++;
      }
    }
  }

  return { rescuedFromChats, rescuedFromForms, skipped, failed };
}

/**
 * Busca grupos de clientes duplicados usando 3 señales complementarias:
 * 1. Teléfono equivalente junto con el mismo nombre, o junto con el mismo CPF
 * 2. CPF idéntico (11 dígitos)
 * 3. Nombres muy similares o idénticos sin acentos (respetando familiares en relaciones_clientes)
 * El teléfono solo, con nombres distintos, no arma un grupo de fusión.
 */
export async function findSmartDuplicateGroups() {
  let allClients = [];
  let from = 0;
  const step = 1000;

  while (true) {
    const { data, error } = await supabase
      .from('clientes')
      .select('*')
      .order('id', { ascending: true })
      .range(from, from + step - 1);

    if (error) throw error;
    if (!data || data.length === 0) break;
    allClients = allClients.concat(data);
    if (data.length < step) break;
    from += step;
  }

  const { data: relationsData, error: relError } = await supabase
    .from('relaciones_clientes')
    .select('cliente_id, cliente_relacionado_id');
  if (relError) throw relError;

  const relatedPairs = new Set();
  (relationsData || []).forEach((r) => {
    relatedPairs.add(`${r.cliente_id}-${r.cliente_relacionado_id}`);
    relatedPairs.add(`${r.cliente_relacionado_id}-${r.cliente_id}`);
  });

  const n = allClients.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const reasonsByPair = new Map();
  let skippedFamilyGroups = 0;

  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (i, j, reason) => {
    const ri = find(i);
    const rj = find(j);
    if (ri !== rj) {
      parent[rj] = ri;
    }
    const key = `${Math.min(ri, rj)}-${Math.max(ri, rj)}`;
    if (!reasonsByPair.has(key)) reasonsByPair.set(key, new Set());
    reasonsByPair.get(key).add(reason);
  };

  const byPhoneTail = new Map();
  const byCpf = new Map();
  const byNameToken = new Map();

  for (let i = 0; i < n; i++) {
    const c = allClients[i];
    const phoneDigits = String(c.telefono || '').replace(/\D/g, '');
    if (phoneDigits.length >= 8) {
      const tail = phoneDigits.slice(-8);
      if (!byPhoneTail.has(tail)) byPhoneTail.set(tail, []);
      byPhoneTail.get(tail).push(i);
    }

    const cpf = cleanCpfDigits(c.cpf);
    if (cpf) {
      if (!byCpf.has(cpf)) byCpf.set(cpf, []);
      byCpf.get(cpf).push(i);
    }

    if (c.nombre && !isPlaceholderName(c.nombre)) {
      const norm = normalizePersonName(c.nombre);
      const tokens = norm.split(' ').filter(t => t.length >= 3);
      for (const tok of tokens) {
        const stem = tok.slice(0, 4);
        if (!byNameToken.has(stem)) byNameToken.set(stem, []);
        byNameToken.get(stem).push(i);
      }
    }
  }

  const areRelated = (i, j) => relatedPairs.has(`${allClients[i].id}-${allClients[j].id}`);

  for (const idxs of byPhoneTail.values()) {
    if (idxs.length < 2) continue;
    for (let a = 0; a < idxs.length; a++) {
      for (let b = a + 1; b < idxs.length; b++) {
        const i = idxs[a], j = idxs[b];
        if (!arePhonesEquivalent(allClients[i].telefono, allClients[j].telefono)) continue;
        if (areRelated(i, j)) { skippedFamilyGroups++; continue; }
        const cA = cleanCpfDigits(allClients[i].cpf), cB = cleanCpfDigits(allClients[j].cpf);
        if (cA && cB && cA !== cB) continue;
        const samePhoneCpf = Boolean(cA && cB && cA === cB);
        const samePhoneName = isPlaceholderName(allClients[i].nombre)
          || isPlaceholderName(allClients[j].nombre)
          || comparePersonNames(allClients[i].nombre, allClients[j].nombre, { allowSingleTokenPartial: true }).same;
        if (!samePhoneCpf && !samePhoneName) {
          skippedFamilyGroups++;
          continue;
        }
        union(i, j, samePhoneCpf ? 'Teléfono y CPF' : 'Teléfono y nombre');
      }
    }
  }

  for (const idxs of byCpf.values()) {
    if (idxs.length < 2) continue;
    for (let a = 0; a < idxs.length; a++) {
      for (let b = a + 1; b < idxs.length; b++) {
        const i = idxs[a], j = idxs[b];
        if (areRelated(i, j)) continue;
        union(i, j, 'Mismo CPF');
      }
    }
  }

  const checkedPairs = new Set();
  for (const idxs of byNameToken.values()) {
    if (idxs.length < 2 || idxs.length > 150) continue;
    for (let a = 0; a < idxs.length; a++) {
      for (let b = a + 1; b < idxs.length; b++) {
        const i = idxs[a], j = idxs[b];
        const pairKey = i < j ? `${i}-${j}` : `${j}-${i}`;
        if (checkedPairs.has(pairKey)) continue;
        checkedPairs.add(pairKey);

        if (areRelated(i, j)) continue;
        const cA = cleanCpfDigits(allClients[i].cpf), cB = cleanCpfDigits(allClients[j].cpf);
        if (cA && cB && cA !== cB) continue;

        const cmp = comparePersonNames(allClients[i].nombre, allClients[j].nombre, { allowSingleTokenPartial: false });
        if (cmp.same) {
          union(i, j, 'Nombre similar');
        }
      }
    }
  }

  const groupMap = new Map();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    if (!groupMap.has(root)) groupMap.set(root, []);
    groupMap.get(root).push(allClients[i]);
  }

  const groups = [];
  for (const [root, members] of groupMap.entries()) {
    if (members.length < 2) continue;
    let hasInternalRel = false;
    for (let a = 0; a < members.length && !hasInternalRel; a++) {
      for (let b = a + 1; b < members.length; b++) {
        if (relatedPairs.has(`${members[a].id}-${members[b].id}`)) {
          hasInternalRel = true;
          break;
        }
      }
    }
    if (hasInternalRel) {
      skippedFamilyGroups++;
      continue;
    }

    const reasonSet = new Set();
    for (const [k, rSet] of reasonsByPair.entries()) {
      const [r1, r2] = k.split('-').map(Number);
      if (find(r1) === root || find(r2) === root) {
        rSet.forEach(r => reasonSet.add(r));
      }
    }

    groups.push({
      reason: [...reasonSet].join(' · ') || 'Duplicado detectado',
      clients: members,
    });
  }

  return { groups, skippedFamilyGroups };
}
