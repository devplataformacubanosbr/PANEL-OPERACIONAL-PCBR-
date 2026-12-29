/**
 * clientExtractionService.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Lógica pura (sin estado de React) para aplicar los datos que la IA extrajo
 * de un documento (ver aiService.analyzeDocumentImage) a la fila `clientes`
 * correspondiente. Extraída de useClientViewExtraction.handleSaveExtractedData
 * para poder reusarla en dos flujos:
 *   1. El modal de revisión manual (staff ve los datos, corrige si hace falta,
 *      confirma) -- comportamiento sin cambios, sigue pisando cualquier valor.
 *   2. El guardado automático apenas se sube un documento nuevo, ANTES de que
 *      un operacional lo vea (skipIfAlreadyFilled: true) -- para no pisar en
 *      silencio un dato que el staff ya cargó o verificó a mano.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { supabase } from '../supabaseClient';
import { normalizeDateToDDMMYYYY } from '../utils/dateFormatter';
import { toIsoDate, FIXED_FIELDS_CATALOG } from '../components/clientView.constants';
import { createCliente, getCliente, insertRelacion } from './clientesService';
import { getDocuments, reassignDocument, downloadDocumentBlob, saveDocumentClassification } from './storageService';
import { analyzeIncomingDocument } from './aiService';

import {
  validateAndFormatCpf,
  validateAndFormatEmail,
  validateAndFormatPhone,
  validateAndFormatDate,
  formatPersonName
} from '../utils/entityParser';
import { buildCpfOrFilter, buildPhoneIlikeFilter, CLIENT_IDENTITY_SELECT, identityDocOrFilter, quotePostgrestValue } from '../utils/postgrestFilters';

import {
  normalizePersonName,
  isPlaceholderName,
  tokenizePersonName,
  cleanCpfDigits,
  detectPersonMismatchSmart,
  findBestClientMatch,
  arePhonesEquivalent,
} from '../utils/personMatcher';
import { isPaymentDocument, keepUsefulExtractedFields, restrictExtractedDataByDocumentType } from '../utils/documentExtractionPolicy';

/** Lock compartido en memoria para evitar doble procesamiento simultáneo del mismo documento */
export const inFlightDocIds = new Set();

const NON_ANALYZABLE_DOC_TYPES = new Set([
  'FIRMA_DIGITAL',
  'GENERADO',
  'PDF_UNICO',
  'PDF_UNICO_BORRADOR',
]);

/** Imágenes y PDFs que la IA puede leer. Firmas y PDFs generados se omiten. */
export function isAnalyzableDoc(doc) {
  if (!doc) return false;
  const tipo = String(doc.tipo_documento || '').toUpperCase();
  if (NON_ANALYZABLE_DOC_TYPES.has(tipo) || tipo.startsWith('PDF_UNICO')) return false;
  if (doc.tipo_contenido?.startsWith('image/')) return true;
  if (doc.tipo_contenido === 'application/pdf') return true;
  const name = (doc.nombre_archivo || '').toLowerCase();
  return name.endsWith('.pdf') || name.endsWith('.jpg') || name.endsWith('.jpeg') || name.endsWith('.png') || name.endsWith('.webp');
}

export const normalizeName = normalizePersonName;

const FIXED_COLUMN_IDS = new Set(FIXED_FIELDS_CATALOG.map(f => f.id));

export const MIGRATION_FIELDS = new Set([
  'rnm',
  'numero_refugio',
  'fecha_vencimiento_refugio',
  'numero_pasaporte',
  'fecha_emision_pasaporte',
  'fecha_vencimiento_pasaporte',
  'carnet_identidad',
  'policia_federal',
  'fecha_entrada_brasil',
  'lugar_entrada_brasil',
  'nombre_madre',
  'nombre_padre',
  'tramite'
]);

/** Mapeo canónico de claves IA → columnas y campos de la tabla `clientes` */
export const AI_FIELD_MAP = {
  // Identidad personal
  'NOMBRE_COMPLETO': 'nombre',
  'NOMBRE': 'nombre',
  'NOME': 'nombre',
  'CPF': 'cpf',
  'CIC': 'cpf',
  'CADASTRO_PESSOAS_FISICAS': 'cpf',
  'TELEFONO': 'telefono',
  'TELEFONE': 'telefono',
  'CELULAR': 'telefono',
  'EMAIL': 'email',
  'E_MAIL': 'email',
  'EMAIL_PESSOAL': 'email',
  'ESTADO_CIVIL': 'estado_civil',
  'SEXO': 'sexo',
  'NACIONALIDAD': 'nacionalidad',
  'PAIS': 'pais',
  'PAIS_ORIGEN': 'pais',
  'CIUDAD': 'ciudad',
  'CIDADE': 'ciudad',
  'MUNICIPIO': 'ciudad',
  'ESTADO': 'estado',
  'UF': 'estado',
  'ESTADO_FEDERAL': 'estado_federal',
  'LUGAR_NACIMIENTO': 'lugar_nacimiento',
  'FECHA_NACIMIENTO': 'fecha_nacimiento',

  // Documentos migratorios
  'RNM': 'rnm',
  'CRNM': 'rnm',
  'CIE': 'rnm',
  'RNE': 'rnm',
  'REGISTRO_NACIONAL_MIGRATORIO': 'rnm',

  'CARNET_IDENTIDAD': 'carnet_identidad',
  'CARNET': 'carnet_identidad',
  'CEDULA': 'carnet_identidad',
  'DNI': 'carnet_identidad',
  'DOCUMENTO_IDENTIDAD': 'carnet_identidad',
  'CI': 'carnet_identidad',

  'NUMERO_DOCUMENTO': 'numero_pasaporte',
  'NUMERO_PASAPORTE': 'numero_pasaporte',
  'PASAPORTE': 'numero_pasaporte',
  'PASAPORTE_CUBANO': 'numero_pasaporte',

  'NUMERO_REFUGIO': 'numero_refugio',
  'PROTOCOLO_REFUGIO': 'numero_refugio',
  'SISCONARE': 'numero_refugio',
  'REFUGIO': 'numero_refugio',

  'FECHA_EMISION_PASAPORTE': 'fecha_emision_pasaporte',
  'FECHA_VENCIMIENTO_PASAPORTE': 'fecha_vencimiento_pasaporte',
  'FECHA_VENCIMIENTO_REFUGIO': 'fecha_vencimiento_refugio',
  'FECHA_VENCIMIENTO_RNM': 'fecha_vencimiento_rnm',
  'FECHA_EMISION_RNM': 'fecha_emision_rnm',

  'MRZ_LINEA_1': 'mrz_linea_1',
  'MRZ_LINEA_2': 'mrz_linea_2',

  'FECHA_ENTRADA_BRASIL': 'fecha_entrada_brasil',
  'FECHA_ENTRADA': 'fecha_entrada_brasil',
  'LUGAR_ENTRADA_BRASIL': 'lugar_entrada_brasil',
  'LUGAR_ENTRADA': 'lugar_entrada_brasil',
  'POLICIA_FEDERAL': 'policia_federal',
  'TRAMITE': 'tramite',

  // Familiares
  'NOMBRE_MADRE': 'nombre_madre',
  'NOMBRE_PADRE': 'nombre_padre',
  'FILIACAO_1': 'nombre_madre',
  'FILIACAO_2': 'nombre_padre',
};

const AI_DATE_KEYS = new Set([
  'FECHA_NACIMIENTO',
  'FECHA_EMISION_PASAPORTE',
  'FECHA_VENCIMIENTO_PASAPORTE',
  'FECHA_VENCIMIENTO_REFUGIO',
  'FECHA_VENCIMIENTO_RNM',
  'FECHA_EMISION_RNM',
  'FECHA_ENTRADA_BRASIL',
  'FECHA_ENTRADA',
  'FECHA_EXPEDICION',
  'FECHA_DECLARACION',
  'FECHA_FORMALIZACION',
  'SALIDA_DE_CUBA',
  'FECHA_SOLICITUD',
]);

const AI_IGNORED_KEYS = new Set([
  'ILEGIBLE',
  'DOCUMENTO_BORROSO',
  'MOTIVO_ILEGIBLE',
  'TIPO_DOCUMENTO',
  'NOMBRE_ARCHIVO',
  'FAMILIARES_MENCIONADOS',
  'CAMPOS_ADICIONALES',
  'FIRMA_BBOX',
  'MRZ_LINEA_1',
  'MRZ_LINEA_2',
  'NOMBRES',
  'APELLIDOS',
]);


/**
 * Aplica `extractedData` (salida cruda de analyzeDocumentImage) a la fila
 * `clientes` de `targetClientId`.
 *
 * @param {object} params
 * @param {number|string} params.targetClientId
 * @param {object} params.extractedData - Objeto crudo de analyzeDocumentImage.
 * @param {object} [params.targetClientData] - Fila actual del cliente destino
 *   (para no pisar otros campos de `campos_personalizados`, y para el chequeo
 *   de skipIfAlreadyFilled). Si no se pasa, se hace un fetch acá.
 * @param {Array} [params.customFieldsConfig] - Catálogo de campos dinámicos.
 * @param {boolean} [params.skipIfAlreadyFilled=false] - Si true, un campo que
 *   ya tiene valor no-vacío en el cliente NUNCA se pisa (modo automático,
 *   sin revisión humana previa). Si false (modo modal manual, comportamiento
 *   histórico), siempre se pisa con lo último extraído/editado.
 * @returns {Promise<{applied: string[]}>} columnas/campos que sí se escribieron.
 */
export async function applyExtractedDataToClient({
  targetClientId,
  extractedData,
  targetClientData = null,
  customFieldsConfig: _customFieldsConfig = [],
  skipIfAlreadyFilled = false,
}) {
  if (!targetClientId || !extractedData) return { applied: [] };
  extractedData = keepUsefulExtractedFields(restrictExtractedDataByDocumentType(extractedData));

  let clientRow = targetClientData;
  if (!clientRow) {
    const { data } = await supabase.from('clientes').select('*').eq('id', targetClientId).single();
    clientRow = data;
  }

  const updates = {};
  const customJsonUpdates = { ...(clientRow?.campos_personalizados || {}) };
  let hasCustomJsonUpdates = false;
  const applied = [];

  for (const [key, value] of Object.entries(extractedData)) {
    if (!value) continue;
    const upperKey = key.toUpperCase();
    if (AI_IGNORED_KEYS.has(upperKey)) continue;

    if (upperKey === 'DIRECCION') {
      let dirObj = null;
      if (typeof value === 'object' && value !== null) {
        dirObj = {
          cep: value.cep || '',
          endereco: value.endereco || '',
          numero: value.numero || '',
          complemento: value.complemento || '',
          bairro: value.bairro || '',
          cidade: value.cidade || '',
          estado: value.estado || '',
          ponto_referencia: value.ponto_referencia || '',
        };
      } else if (typeof value === 'string' && value.trim()) {
        try {
          if (value.startsWith('{')) dirObj = JSON.parse(value);
        } catch  {}
        if (!dirObj) {
          dirObj = { endereco: value.trim() };
        }
      }

      if (dirObj) {
        const currentValue = clientRow ? clientRow['direccion'] : null;
        const isCurrentlyEmpty = !currentValue || currentValue === '{}' || currentValue === 'null' || currentValue === '""';
        if (!skipIfAlreadyFilled || isCurrentlyEmpty) {
          updates['direccion'] = JSON.stringify(dirObj);
          if (dirObj.cidade && (!skipIfAlreadyFilled || !clientRow?.ciudad)) {
            updates['ciudad'] = dirObj.cidade.toUpperCase();
          }
          if (dirObj.estado && (!skipIfAlreadyFilled || !clientRow?.estado)) {
            updates['estado'] = dirObj.estado.toUpperCase();
          }
          applied.push('direccion');
        }
      }
      continue;
    }

    const mappedCol = AI_FIELD_MAP[upperKey];
    if (mappedCol) {
      let finalValue;
      if (mappedCol === 'cpf') {
        const cpfFmt = validateAndFormatCpf(value);
        if (!cpfFmt) continue;
        finalValue = cpfFmt;
      } else if (mappedCol === 'email') {
        const emailFmt = validateAndFormatEmail(value);
        finalValue = emailFmt || String(value).trim().toLowerCase();
      } else if (mappedCol === 'telefono') {
        const phoneFmt = validateAndFormatPhone(value);
        finalValue = phoneFmt || String(value).trim();
      } else if (mappedCol === 'nombre') {
        finalValue = formatPersonName(value) || String(value).trim();
      } else if (AI_DATE_KEYS.has(upperKey) || upperKey.includes('FECHA') || upperKey.includes('DATA')) {
        const dateNorm = validateAndFormatDate(value);
        finalValue = dateNorm.iso || toIsoDate(normalizeDateToDDMMYYYY(value)) || String(value).trim();
      } else {
        finalValue = String(value).trim().toUpperCase();
      }

      // Si es un campo fijo de la tabla clientes
      if (FIXED_COLUMN_IDS.has(mappedCol)) {
        const currentValue = clientRow ? clientRow[mappedCol] : null;
        const isCurrentlyEmpty = currentValue === null || currentValue === undefined || String(currentValue).trim() === '';
        const shouldReplacePlaceholderName = mappedCol === 'nombre' && isPlaceholderName(currentValue) && !isPlaceholderName(finalValue);
        if (!skipIfAlreadyFilled || isCurrentlyEmpty || shouldReplacePlaceholderName) {
          updates[mappedCol] = finalValue;
          applied.push(mappedCol);
        }
      }

      // Si es uno de los campos migratorios o no-fijo, guardar siempre en campos_personalizados para sincronía total
      if (MIGRATION_FIELDS.has(mappedCol) || !FIXED_COLUMN_IDS.has(mappedCol)) {
        const currentValue = clientRow?.campos_personalizados?.[mappedCol];
        const isCurrentlyEmpty = currentValue === null || currentValue === undefined || String(currentValue).trim() === '';
        if (!skipIfAlreadyFilled || isCurrentlyEmpty) {
          customJsonUpdates[mappedCol] = finalValue;
          hasCustomJsonUpdates = true;
          if (!applied.includes(mappedCol)) applied.push(mappedCol);
        }
      }
    } else if (!AI_IGNORED_KEYS.has(upperKey)) {
      // Un documento solo completa campos conocidos de la ficha.
      // No crea campos nuevos ni rellena datos ajenos al archivo.
      continue;
    }
  }

  if (hasCustomJsonUpdates) {
    updates.campos_personalizados = customJsonUpdates;
  }

  if (Object.keys(updates).length > 0) {
    await supabase.from('clientes').update(updates).eq('id', targetClientId);
  }

  return { applied };
}

/**
 * Heurística inteligente de "documento extraviado": ¿el nombre/CPF/documento que
 * la IA extrajo pertenece claramente a otra persona, distinta del dueño actual?
 */
export function detectPersonMismatch(currentCliente, extractedData) {
  return detectPersonMismatchSmart(currentCliente, extractedData);
}

/**
 * Extrae fragmentos ASCII puros (>= 3 letras) de los tokens de un nombre para
 * buscar en Postgres con ILIKE de forma resistente a acentos y variaciones.
 */
function buildAccentSafeSearchStems(nombre) {
  const tokens = tokenizePersonName(nombre);
  const stems = [];
  for (const tok of tokens) {
    const asciiRuns = tok.match(/[a-z]{3,}/g) || [];
    for (const run of asciiRuns) {
      // Tomar hasta 6 chars para tolerar ligeras variaciones al final (rodriguez/rodrigues)
      stems.push(run.slice(0, Math.min(run.length, 5)));
    }
  }
  return [...new Set(stems)].slice(0, 4);
}

/**
 * Busca un cliente existente en Supabase sin duplicar por variaciones de nombre,
 * acentos, orden de apellidos, formato de CPF o documentos migratorios.
 */
export async function findExistingClientInDb({
  excludeClientId = null,
  nombre = '',
  cpf = '',
  numero_pasaporte = '',
  carnet_identidad = '',
  rnm = '',
  email = '',
  telefono = '',
  matchByPhone = false,
} = {}) {
  const target = {
    nombre,
    cpf,
    numero_pasaporte,
    carnet_identidad,
    rnm,
    email,
    telefono,
  };

  const candidates = [];
  const seenIds = new Set();
  const addCandidates = (rows) => {
    for (const row of rows || []) {
      if (!row || seenIds.has(row.id)) continue;
      if (excludeClientId != null && String(row.id) === String(excludeClientId)) continue;
      seenIds.add(row.id);
      candidates.push(row);
    }
  };

  const identitySelect = CLIENT_IDENTITY_SELECT;

  // 1. Por CPF (limpio y formateado). El CPF con puntos va entre comillas:
  // PostgREST trata `.` como separador de filtro.
  const cleanCpf = cleanCpfDigits(cpf);
  if (cleanCpf) {
    const cpfFilter = buildCpfOrFilter(cleanCpf);
    const { data, error } = await supabase
      .from('clientes')
      .select(identitySelect)
      .or(cpfFilter)
      .limit(10);
    if (error) throw error;
    addCandidates(data);
    const direct = findBestClientMatch(candidates, target, { excludeClientId, matchByPhone });
    if (direct) return direct;
  }

  // 2. Por Pasaporte, Carnet o RNM guardados en campos_personalizados
  const docFilter = identityDocOrFilter({ numero_pasaporte, carnet_identidad, rnm });
  if (docFilter) {
    const { data, error } = await supabase
      .from('clientes')
      .select(identitySelect)
      .or(docFilter)
      .limit(10);
    if (error) throw error;
    addCandidates(data);
    const docHit = findBestClientMatch(candidates, target, { excludeClientId, matchByPhone });
    if (docHit) return docHit;
  }

  // 3. Por teléfono equivalente, antes del nombre, para no crear otra ficha
  // de la misma persona cuando el CPF todavía no está cargado.
  const phoneFilter = buildPhoneIlikeFilter(telefono);
  if (phoneFilter) {
    const { data, error } = await supabase
      .from('clientes')
      .select(identitySelect)
      .or(phoneFilter)
      .limit(20);
    if (error) throw error;
    addCandidates((data || []).filter(row => arePhonesEquivalent(row.telefono, telefono)));
    const phoneHit = findBestClientMatch(candidates, target, { excludeClientId, matchByPhone });
    if (phoneHit) return phoneHit;
  }

  // 4. Por Email
  const cleanEmail = validateAndFormatEmail(email);
  if (cleanEmail) {
    const { data, error } = await supabase
      .from('clientes')
      .select(identitySelect)
      .ilike('email', cleanEmail)
      .limit(5);
    if (error) throw error;
    addCandidates((data || []).filter(row => (row.email || '').trim().toLowerCase() === cleanEmail.toLowerCase()));
    const emailHit = findBestClientMatch(candidates, target, { excludeClientId, matchByPhone });
    if (emailHit) return emailHit;
  }

  // 5. Por nombre (stems sin acentos para evitar falsos negativos en Postgres ILIKE)
  if (nombre && !isPlaceholderName(nombre)) {
    const stems = buildAccentSafeSearchStems(nombre);
    if (stems.length > 0) {
      const nameOr = stems.map(s => `nombre.ilike.${quotePostgrestValue(`%${s}%`)}`).join(',');
      const { data, error } = await supabase
        .from('clientes')
        .select(identitySelect)
        .or(nameOr)
        .limit(100);
      if (error) throw error;
      addCandidates(data);
    }
  }

  return findBestClientMatch(candidates, target, { excludeClientId, matchByPhone });
}

/**
 * Cuando detectPersonMismatch da true: busca si la persona del documento ya
 * es cliente (por CPF, pasaporte/carnet/RNM o nombre normalizado/fuzzy) y si no
 * existe la crea -- siempre vinculada al cliente dueño de la cuenta vía
 * relaciones_clientes (tipo 'Familiar').
 */
export async function resolveOrCreateRelatedClient({ currentCliente, extractedData }) {
  const formattedCpf = validateAndFormatCpf(extractedData.CPF) || '';
  const formattedNombre = (formatPersonName(extractedData.NOMBRE_COMPLETO) || extractedData.NOMBRE_COMPLETO || '').trim().toUpperCase();

  let targetClient = await findExistingClientInDb({
    excludeClientId: currentCliente.id,
    nombre: formattedNombre,
    cpf: formattedCpf,
    numero_pasaporte: extractedData.NUMERO_DOCUMENTO || extractedData.NUMERO_PASAPORTE || '',
    carnet_identidad: extractedData.CARNET_IDENTIDAD || '',
    rnm: extractedData.RNM || '',
    email: extractedData.EMAIL || '',
  });

  let isNewClient = false;

  // Si no existe, crear la nueva ficha del familiar
  if (!targetClient) {
    const camposPersonalizados = {};
    if (extractedData.RNM) camposPersonalizados.rnm = String(extractedData.RNM).trim().toUpperCase();
    if (extractedData.CARNET_IDENTIDAD) camposPersonalizados.carnet_identidad = String(extractedData.CARNET_IDENTIDAD).trim().toUpperCase();
    if (extractedData.NUMERO_DOCUMENTO) camposPersonalizados.numero_pasaporte = String(extractedData.NUMERO_DOCUMENTO).trim().toUpperCase();
    if (extractedData.NUMERO_REFUGIO) camposPersonalizados.numero_refugio = String(extractedData.NUMERO_REFUGIO).trim().toUpperCase();
    if (extractedData.NOMBRE_MADRE) camposPersonalizados.nombre_madre = String(extractedData.NOMBRE_MADRE).trim().toUpperCase();
    if (extractedData.NOMBRE_PADRE) camposPersonalizados.nombre_padre = String(extractedData.NOMBRE_PADRE).trim().toUpperCase();

    const dateNorm = extractedData.FECHA_NACIMIENTO ? validateAndFormatDate(extractedData.FECHA_NACIMIENTO) : { iso: null };
    const isoDob = dateNorm.iso || (extractedData.FECHA_NACIMIENTO ? toIsoDate(normalizeDateToDDMMYYYY(extractedData.FECHA_NACIMIENTO)) : null);
    const validIsoDob = isoDob && /^\d{4}-\d{2}-\d{2}$/.test(isoDob) ? isoDob : null;

    try {
      targetClient = await createCliente({
        nombre: formattedNombre || 'NUEVO FAMILIAR',
        cpf: formattedCpf || null,
        nacionalidad: extractedData.NACIONALIDAD?.toUpperCase() || '',
        fecha_nacimiento: validIsoDob,
        sexo: extractedData.SEXO?.toUpperCase() || '',
        estado_cliente: 'nuevo',
        canal_adquisicion: 'Familiar Vinculado',
        ...(Object.keys(camposPersonalizados).length > 0 ? { campos_personalizados: camposPersonalizados } : {}),
      });
      isNewClient = true;
    } catch (err) {
      if (err?.code !== 'DUPLICATE_CLIENT' || !err.existingClient) throw err;
      targetClient = err.existingClient;
    }
  }

  // Crear relación en relaciones_clientes (bidireccional/única)
  const { data: existingRelation } = await supabase
    .from('relaciones_clientes')
    .select('id')
    .or(`and(cliente_id.eq.${currentCliente.id},cliente_relacionado_id.eq.${targetClient.id}),and(cliente_id.eq.${targetClient.id},cliente_relacionado_id.eq.${currentCliente.id})`)
    .limit(1);

  if (!existingRelation || existingRelation.length === 0) {
    try {
      await insertRelacion({
        cliente_id: currentCliente.id,
        cliente_relacionado_id: targetClient.id,
        tipo_relacion: 'Familiar',
        descripcion: 'Familiar vinculado automáticamente por análisis de documento'
      });
    } catch (err) {
      if (err?.code !== '23505') console.error('[clientExtractionService] Error creando relación automática:', err);
    }
  }

  return { targetClient, isNewClient };
}

/**
 * Crea o vincula un familiar mencionado (ej. desde el chat) al cliente titular.
 * @param {object} params
 * @param {object} params.currentCliente
 * @param {object} params.relativeData - { nombre, parentesco, cpf, detalles }
 * @returns {Promise<{targetClient: object, isNew: boolean}>}
 */
export async function createAndLinkRelative({ currentCliente, relativeData }) {
  if (!currentCliente || !relativeData?.nombre) return null;

  const rawName = (formatPersonName(relativeData.nombre) || relativeData.nombre).trim().toUpperCase();
  const formattedCpf = validateAndFormatCpf(relativeData.cpf) || '';

  let targetClient = await findExistingClientInDb({
    excludeClientId: currentCliente.id,
    nombre: rawName,
    cpf: formattedCpf,
  });

  let isNew = false;

  if (!targetClient) {
    try {
      targetClient = await createCliente({
        nombre: rawName,
        cpf: formattedCpf || null,
        estado_cliente: 'nuevo',
        canal_adquisicion: 'Familiar Vinculado'
      });
      isNew = true;
    } catch (err) {
      if (err?.code !== 'DUPLICATE_CLIENT' || !err.existingClient) throw err;
      targetClient = err.existingClient;
    }
  }

  const tipoRelacion = relativeData.parentesco?.trim() || 'Familiar';

  // Verificar si ya existe relación previa
  const { data: existingRelation } = await supabase
    .from('relaciones_clientes')
    .select('id')
    .or(`and(cliente_id.eq.${currentCliente.id},cliente_relacionado_id.eq.${targetClient.id}),and(cliente_id.eq.${targetClient.id},cliente_relacionado_id.eq.${currentCliente.id})`)
    .limit(1);

  if (!existingRelation || existingRelation.length === 0) {
    try {
      await insertRelacion({
        cliente_id: currentCliente.id,
        cliente_relacionado_id: targetClient.id,
        tipo_relacion: tipoRelacion,
        descripcion: relativeData.detalles || 'Detectado desde conversación de chat'
      });
    } catch (err) {
      if (err?.code !== '23505') console.error('[clientExtractionService] Error creando relación de familiar:', err);
    }
  }

  return { targetClient, isNew };
}

/**
 * Dado un documento ya extraído por la IA, decide a quién pertenecen sus
 * datos -- al cliente actual, o a uno relacionado si detectPersonMismatch da
 * true -- y los aplica (skipIfAlreadyFilled: true, nunca pisa un dato ya
 * cargado a mano). Si es de otra persona, además mueve el documento con
 * `moveDocument` (el mecanismo de "mover" difiere según el canal: subida
 * individual usa reassignDocument sobre un solo id, el organizador masivo
 * hace lo mismo por cada documento de la corrida).
 *
 * Comparte la misma lógica entre useClientViewDocuments.handleConfirmUpload
 * (un documento nuevo) y organizeClientDocuments (todos los documentos ya
 * subidos de un cliente) para que ambos flujos se comporten idéntico.
 *
 * @returns {Promise<{ moved: boolean, targetClient: object, isNewClient: boolean }>}
 */
export async function resolvePersonAndApplyData({ currentCliente, extractedData, customFieldsConfig = [], moveDocument, detectFamilies = true }) {
  // Si la imagen está borrosa o ilegible, NO inventar datos ni autocompletar la ficha
  if (extractedData.DOCUMENTO_BORROSO === true || extractedData.ILEGIBLE === true) {
    return {
      moved: false,
      targetClient: currentCliente,
      isNewClient: false,
      isBlurry: true,
      motivoIlegible: extractedData.MOTIVO_ILEGIBLE || 'Imagen borrosa o de baja resolución'
    };
  }

  if (detectFamilies && detectPersonMismatch(currentCliente, extractedData)) {
    const { targetClient, isNewClient } = await resolveOrCreateRelatedClient({ currentCliente, extractedData });

    const tipoDoc = extractedData.TIPO_DOCUMENTO || 'DOCUMENTO';
    const personaNombre = targetClient.nombre || extractedData.NOMBRE_COMPLETO || '';
    const suggestedFileName = personaNombre ? `${tipoDoc.toUpperCase()} - ${personaNombre.toUpperCase()}` : null;

    if (moveDocument) {
      const moveResult = await moveDocument(targetClient.id, suggestedFileName);
      if (moveResult && moveResult.success === false) {
        throw new Error(moveResult.error || 'No se pudo pasar el documento al cliente correcto.');
      }
    }

    await applyExtractedDataToClient({
      targetClientId: targetClient.id,
      extractedData,
      customFieldsConfig,
      skipIfAlreadyFilled: true,
    });
    return { moved: true, targetClient, isNewClient, suggestedFileName, isBlurry: false };
  }

  await applyExtractedDataToClient({
    targetClientId: currentCliente.id,
    extractedData,
    customFieldsConfig,
    skipIfAlreadyFilled: true,
  });
  return { moved: false, targetClient: currentCliente, isNewClient: false, isBlurry: false };
}

export async function organizeClientDocuments({ clienteId, extraCustomFieldsForAi = [] }) {
  const documentos = await getDocuments(clienteId);
  const candidatos = documentos.filter(d => isAnalyzableDoc(d) && d.estado !== 'rechazado');

  const resumen = { analizados: 0, movidos: 0, aplicados: 0, descartados: 0, omitidos: 0, errores: [] };

  for (const doc of candidatos) {
    const docKey = String(doc.id);
    if (inFlightDocIds.has(docKey)) {
      resumen.omitidos += 1;
      continue;
    }
    inFlightDocIds.add(docKey);
    try {
      const blob = await downloadDocumentBlob(doc);
      const isPdf = doc.tipo_contenido === 'application/pdf' || (doc.nombre_archivo || '').toLowerCase().endsWith('.pdf');

      const fileForAi = new File(
        [blob],
        doc.nombre_archivo || (isPdf ? 'documento.pdf' : 'documento.jpg'),
        { type: isPdf ? 'application/pdf' : (doc.tipo_contenido || blob.type || 'image/jpeg') }
      );
      const aiData = await analyzeIncomingDocument(fileForAi, extraCustomFieldsForAi);
      resumen.analizados += 1;

      // Si la imagen está borrosa o ilegible, marcar claramente y no inventar datos
      if (aiData.DOCUMENTO_BORROSO === true || aiData.ILEGIBLE === true) {
        const motivo = aiData.MOTIVO_ILEGIBLE || 'Imagen borrosa o de baja calidad';
        const isPendiente = typeof doc.id === 'string' && doc.id.includes('-');
        const table = isPendiente ? 'documentos_pendientes' : 'documentos_operacionales';

        const originalName = doc.nombre_archivo || 'Documento';
        const flaggedName = originalName.startsWith('⚠️ BORROSO - ') ? originalName : `⚠️ BORROSO - ${originalName}`;

        await supabase.from(table).update({
          nombre_archivo: flaggedName,
          ...(isPendiente ? {} : { motivo_rechazo: motivo })
        }).eq('id', doc.id);

        resumen.errores.push({
          documentoId: doc.id,
          nombre: doc.nombre_archivo,
          error: `Documento borroso (${motivo}). La IA no inventó datos; se requiere foto nítida.`
        });
        resumen.descartados += 1;
        continue;
      }

      const esPago = isPaymentDocument(aiData.TIPO_DOCUMENTO, doc.nombre_archivo);
      const tieneDatos = esPago || Object.keys(aiData).filter(k => aiData[k] && !['DOCUMENTO_BORROSO', 'ILEGIBLE', 'MOTIVO_ILEGIBLE'].includes(k)).length > 0;
      if (!tieneDatos) {
        const isPendiente = typeof doc.id === 'string' && doc.id.includes('-');
        if (isPendiente) {
          resumen.omitidos += 1;
        } else {
          await supabase.from('documentos_operacionales')
            .update({ estado: 'rechazado', motivo_rechazo: 'Sin datos legibles (organizador IA)' })
            .eq('id', doc.id);
          resumen.descartados += 1;
        }
        continue;
      }

      // Recargar el cliente en cada vuelta: si un documento anterior en esta
      // misma corrida ya llenó un campo suyo, skipIfAlreadyFilled tiene que
      // verlo actualizado, no la copia que teníamos en memoria al empezar.
      const clienteActual = await getCliente(clienteId);
      const { moved } = await resolvePersonAndApplyData({
        currentCliente: clienteActual,
        extractedData: aiData,
        customFieldsConfig: extraCustomFieldsForAi,
        moveDocument: (targetId, newName) => reassignDocument(doc.id, targetId, newName),
      });

      if (moved) {
        resumen.movidos += 1;
      } else {
        resumen.aplicados += 1;
        // Auto-renombrar también el documento del titular para que quede limpio y uniforme
        const tipoDoc = aiData.TIPO_DOCUMENTO || 'DOCUMENTO';
        const personaNombre = clienteActual.nombre || aiData.NOMBRE_COMPLETO || '';
        if (personaNombre || esPago) {
          const isUuid = typeof doc.id === 'string' && doc.id.includes('-');
          await saveDocumentClassification(doc, aiData, isUuid ? { verificado: true } : { estado: 'verificado' });

          // Si es un documento con firma, extraer firma digital en caneta azul automáticamente
          const isSignable = tipoDoc.includes('PASAPORTE') || tipoDoc.includes('CARNET') || tipoDoc.includes('RNM') || Boolean(aiData.FIRMA_BBOX?.found);
          if (isSignable) {
            try {
              const { autoExtractClientSignature } = await import('./autonomousAgentService');
              await autoExtractClientSignature(clienteId, fileForAi, personaNombre, () => {}, aiData.FIRMA_BBOX);
            } catch  {}
          }
        }
      }
    } catch (err) {
      console.error(`[clientExtractionService] Error organizando documento ${doc.id}:`, err);
      resumen.errores.push({ documentoId: doc.id, nombre: doc.nombre_archivo, error: err.message });
    } finally {
      inFlightDocIds.delete(docKey);
    }
  }

  return resumen;
}
