/**
 * Decide qué datos puede aportar cada tipo de documento.
 * Un comprobante de pago, PIX o transferencia no identifica al cliente:
 * el CPF que aparece ahí no debe entrar a la ficha.
 */

const IDENTITY_KEYS = [
  'NOMBRE_COMPLETO', 'NOMBRES', 'APELLIDOS', 'NOMBRE_MADRE', 'NOMBRE_PADRE',
  'CPF', 'RNM', 'CARNET_IDENTIDAD', 'NUMERO_DOCUMENTO', 'NUMERO_PASAPORTE',
  'NUMERO_REFUGIO', 'FECHA_NACIMIENTO', 'FECHA_EMISION_PASAPORTE',
  'FECHA_VENCIMIENTO_PASAPORTE', 'FECHA_VENCIMIENTO_REFUGIO', 'SEXO',
  'NACIONALIDAD', 'LUGAR_NACIMIENTO', 'MRZ_LINEA_1', 'MRZ_LINEA_2',
  'TELEFONO', 'EMAIL',
  'nombre', 'cpf', 'nacionalidad', 'fecha_nacimiento', 'numero_pasaporte',
  'carnet_identidad', 'rnm', 'numero_refugio', 'nombre_padre', 'nombre_madre',
  'sexo', 'fecha_emision_pasaporte', 'fecha_vencimiento_pasaporte',
];

const CPF_SOURCE_TYPES = new Set([
  'CPF',
  'RNM',
  'CNH',
  'PROTOCOLO_REFUGIO',
  'PASAPORTE',
]);

const GENERIC_TYPES = new Set([
  '',
  'OTRO',
  'DOCUMENTO',
  'FOTO',
  'COMPROBANTE',
  'DOCUMENTO DE WHATSAPP',
  'OTRO DOCUMENTO',
  'IMAGEN KOMMO',
]);

const STRONG_IDENTITY_TYPES = new Set([
  'PASAPORTE',
  'CARNET_IDENTIDAD',
  'PROTOCOLO_REFUGIO',
  'RNM',
  'CNH',
  'COMPROBANTE_RESIDENCIA',
  'CERTIDAO_CASAMENTO',
  'CERTIDAO_NASCIMENTO',
]);

const TYPE_LABELS = {
  PASAPORTE: 'PASAPORTE',
  CARNET_IDENTIDAD: 'CARNET DE IDENTIDAD',
  PROTOCOLO_REFUGIO: 'PROTOCOLO DE REFUGIO',
  RNM: 'RNM',
  CPF: 'CPF',
  CNH: 'CNH',
  COMPROBANTE_PAGO: 'COMPROBANTE DE PAGO',
  COMPROBANTE_RESIDENCIA: 'COMPROBANTE DE RESIDENCIA',
  CERTIDAO_CASAMENTO: 'CERTIDAO DE CASAMENTO',
  CERTIDAO_NASCIMENTO: 'CERTIDAO DE NASCIMENTO',
  OTRO: 'DOCUMENTO',
};

const KEEP_CLIENT_FIELD_IDS = new Set([
  'rnm', 'numero_pasaporte', 'fecha_emision_pasaporte', 'fecha_vencimiento_pasaporte',
  'numero_refugio', 'fecha_vencimiento_refugio', 'carnet_identidad', 'cpf',
  'policia_federal', 'fecha_entrada_brasil', 'lugar_entrada_brasil',
  'nombre_madre', 'nombre_padre', 'tramite',
  'de_visto', 'fecha_de_emision_de_visto', 'numero_de_requerimiento_de_bo',
  'color_de_ojos', 'color_de_pelo', 'color_de_piel',
]);

const OCR_INTERNAL_FIELD_IDS = new Set([
  'firma_bbox', 'mrz_linea_1', 'mrz_linea_2', 'nombre_archivo',
]);

// Restos de OCR que se crearon sin el sufijo "(TIPO_DOCUMENTO)".
const OCR_LEFTOVER_FIELD_IDS = new Set([
  'abuelos_maternos', 'abuelos_paternos', 'amparo_legal', 'a_o', 'classificacao',
  'codigo_verificacion', 'emissao', 'endereco',
  'fecha_asiento', 'fecha_emision', 'fecha_expedicion', 'fecha_vencimiento',
  'folio_inscripcion', 'iei_numero', 'lugar_de_expedicion', 'lugar_expedicion',
  'lugar_nacimiento_madre', 'lugar_nacimiento_padre', 'municipio', 'nombre_conyuge',
  'numero_inscripcion_folio', 'numero_inscripcion_tomo', 'numero_requerimiento',
  'pin', 'prazo_de_residencia', 'provincia', 'registradora', 'registro_civil',
  'registro_estado_civil', 'tomo_inscripcion', 'validade',
  'estatura',
]);

function looksLikeDocumentTypeTag(tag) {
  const text = String(tag || '').trim();
  if (!text) return false;
  if (text.includes('_')) return true;
  const upper = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  return /\b(PASAPORTE|PASSAPORTE|CPF|RNM|CNH|PIX|PAGO|PAGAMENTO|REFUGIO|RESIDENCIA|NASCIMENTO|NACIMIENTO|MATRIMONIO|CASAMENTO|IDENTIDAD|DOCUMENTO|OTRO|EMAIL|FATURA|RECIBO|TRANSFERENCIA|DECLARACAO|DECLARACION|AUTORIZACAO|REGISTRO|FIRMA|HOJA|AVISO|CERTIFICADO|CERTIDAO|TRANSCRIPCION|TRANSCRICAO|SOLICITUD|COMPROVANTE|COMPROBANTE)\b/.test(upper);
}

/**
 * Campos que la extracción antigua creó sola a partir de un documento.
 * No son datos de la ficha: claves PIX, bbox de firma, horas de emisión, etc.
 */
export function isOcrDumpField(field = {}) {
  const id = String(field.identificador || field.id || '').toLowerCase();
  if (KEEP_CLIENT_FIELD_IDS.has(id)) return false;
  const category = field.categoria || field.category_name || '';
  // Dirección y estado civil son campos reales de la ficha. Solo se oculta
  // la copia que la extracción antigua dejó dentro de Documentos.
  if ((id === 'direccion' || id === 'estado_civil') && category === 'Documentos de Identidad') return true;
  if (OCR_INTERNAL_FIELD_IDS.has(id) || OCR_LEFTOVER_FIELD_IDS.has(id)) return true;
  const label = String(field.nombre_campo || field.nombre || '');
  const match = label.match(/\(([^)]+)\)\s*$/);
  return Boolean(match && looksLikeDocumentTypeTag(match[1]));
}

export function isOcrDumpKey(key) {
  return isOcrDumpField({ identificador: key });
}

const PRESERVED_STORED_TYPES = new Set([
  'FIRMA_DIGITAL',
  'GENERADO',
  'PDF_UNICO',
  'PDF_UNICO_BORRADOR',
]);

const INTERNAL_EXTRACTED_KEYS = new Set([
  'TIPO_DOCUMENTO',
  'tipo_documento',
  'tipo',
  'DOCUMENTO_BORROSO',
  'ILEGIBLE',
  'MOTIVO_ILEGIBLE',
  'FIRMA_BBOX',
  'NOMBRE_ARCHIVO',
]);

const USEFUL_FIELDS_BY_TYPE = {
  PASAPORTE: [
    'NOMBRE_COMPLETO', 'NUMERO_DOCUMENTO', 'NUMERO_PASAPORTE', 'CARNET_IDENTIDAD',
    'FECHA_NACIMIENTO', 'SEXO', 'NACIONALIDAD', 'LUGAR_NACIMIENTO',
    'FECHA_EMISION_PASAPORTE', 'FECHA_VENCIMIENTO_PASAPORTE',
  ],
  CARNET_IDENTIDAD: ['NOMBRE_COMPLETO', 'CARNET_IDENTIDAD', 'FECHA_NACIMIENTO', 'SEXO'],
  PROTOCOLO_REFUGIO: [
    'NOMBRE_COMPLETO', 'NUMERO_REFUGIO', 'FECHA_VENCIMIENTO_REFUGIO', 'FECHA_NACIMIENTO',
    'CPF', 'NOMBRE_MADRE', 'NOMBRE_PADRE', 'NACIONALIDAD', 'SEXO',
  ],
  RNM: [
    'NOMBRE_COMPLETO', 'RNM', 'CPF', 'FECHA_NACIMIENTO', 'NOMBRE_MADRE', 'NOMBRE_PADRE',
    'FECHA_VENCIMIENTO_RNM', 'FECHA_EMISION_RNM', 'SEXO', 'NACIONALIDAD',
  ],
  CPF: ['NOMBRE_COMPLETO', 'CPF', 'FECHA_NACIMIENTO'],
  CNH: ['NOMBRE_COMPLETO', 'CPF', 'FECHA_NACIMIENTO'],
  COMPROBANTE_RESIDENCIA: ['NOMBRE_COMPLETO', 'DIRECCION'],
  COMPROBANTE_PAGO: [],
  CERTIDAO_CASAMENTO: ['NOMBRE_COMPLETO', 'NOMBRE_MADRE', 'NOMBRE_PADRE', 'FECHA_NACIMIENTO'],
  CERTIDAO_NASCIMENTO: ['NOMBRE_COMPLETO', 'NOMBRE_MADRE', 'NOMBRE_PADRE', 'FECHA_NACIMIENTO', 'LUGAR_NACIMIENTO', 'SEXO'],
  OTRO: [
    'NOMBRE_COMPLETO', 'CPF', 'RNM', 'CARNET_IDENTIDAD', 'NUMERO_DOCUMENTO',
    'NUMERO_REFUGIO', 'FECHA_NACIMIENTO', 'DIRECCION',
  ],
};

export function usefulFieldsForDocumentType(tipo) {
  const canon = resolveDocumentType(tipo);
  return USEFUL_FIELDS_BY_TYPE[canon] || USEFUL_FIELDS_BY_TYPE.OTRO;
}

export function isInternalExtractedKey(key) {
  return INTERNAL_EXTRACTED_KEYS.has(key) || INTERNAL_EXTRACTED_KEYS.has(String(key || '').toUpperCase());
}

export function formatExtractedFieldValue(value) {
  if (value == null) return '';
  if (typeof value !== 'object') return String(value);
  if (value.found != null && value.x != null) return '';
  return [
    value.endereco,
    value.numero,
    value.complemento,
    value.bairro,
    value.cidade,
    value.estado,
    value.cep,
  ].filter(Boolean).join(', ');
}

/**
 * Deja solo los datos que ese documento puede aportar a la ficha.
 * MRZ, partes del nombre, firma y campos ajenos no se guardan ni se revisan.
 */
export function keepUsefulExtractedFields(data = {}, extraText = '') {
  if (!data || typeof data !== 'object') return {};
  const tipo = resolveDocumentType(data.TIPO_DOCUMENTO || data.tipo_documento || data.tipo, extraText);
  const allowed = new Set(usefulFieldsForDocumentType(tipo));
  const out = {};

  const fullName = data.NOMBRE_COMPLETO
    || [data.NOMBRES, data.APELLIDOS].filter(Boolean).join(' ').trim()
    || data.nombre
    || '';
  if (fullName && allowed.has('NOMBRE_COMPLETO')) out.NOMBRE_COMPLETO = fullName;

  for (const [key, value] of Object.entries(data)) {
    if (value == null || value === '') continue;
    if (key === 'NOMBRE_COMPLETO' || key === 'NOMBRES' || key === 'APELLIDOS' || key === 'nombre') continue;
    if (INTERNAL_EXTRACTED_KEYS.has(key)) {
      out[key] = value;
      continue;
    }
    if (allowed.has(key) || allowed.has(String(key).toUpperCase())) {
      out[key] = value;
    }
  }

  out.TIPO_DOCUMENTO = tipo;
  return out;
}

function upper(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isGenericDocumentType(rawType) {
  return GENERIC_TYPES.has(upper(rawType));
}

export function canonicalizeDocumentType(rawType) {
  const text = upper(rawType);
  if (!text) return 'OTRO';
  if (text.includes('SISCONARE') || text.includes('REFUGIO')) return 'PROTOCOLO_REFUGIO';
  if (text.includes('PASAPORTE') || text.includes('PASSAPORTE') || text.includes('PASSPORT')) return 'PASAPORTE';
  if (text.includes('CARNET') || text.includes('CEDULA') || text.includes('IDENTIDAD')) return 'CARNET_IDENTIDAD';
  if (text.includes('RNM') || text.includes('CRNM') || text.includes('RNE')) return 'RNM';
  if (text === 'CPF' || /\bCPF\b/.test(text) || text.includes('CADASTRO DE PESSOA')) return 'CPF';
  if (text.includes('CNH') || text.includes('HABILITAC')) return 'CNH';
  if (
    text.includes('PAGO') || text.includes('PAGAMENTO') || text.includes('PIX')
    || text.includes('BOLETO') || text.includes('TRANSFEREN') || text.includes('RECIBO')
  ) return 'COMPROBANTE_PAGO';
  if (text.includes('RESIDENCIA') || text.includes('DOMICILIO') || text.includes('COMPROVANTE DE RESIDENCIA')) {
    return 'COMPROBANTE_RESIDENCIA';
  }
  if (text.includes('CASAMENTO') || text.includes('MATRIMONIO')) return 'CERTIDAO_CASAMENTO';
  if (text.includes('NASCIMENTO') || text.includes('NACIMIENTO')) return 'CERTIDAO_NASCIMENTO';
  if (GENERIC_TYPES.has(text)) return 'OTRO';
  if (looksLikeStorageId(text)) return 'OTRO';
  return text.replace(/\s+/g, '_');
}

function looksLikeStorageId(text) {
  const compact = String(text || '').replace(/[^A-Z0-9]/g, '');
  if (/^[0-9A-F]{8}[0-9A-F]{4}[0-9A-F]{4}[0-9A-F]{4}[0-9A-F]{12}/.test(compact)) return true;
  return /^[0-9A-F]{12,}$/.test(compact);
}

export function isPaymentDocument(tipo, extraText = '') {
  const typeText = upper(tipo);
  const extra = upper(extraText);
  if (typeText.includes('SISCONARE') || typeText.includes('REFUGIO')) return false;
  if (typeText.includes('RESIDENCIA') || typeText.includes('DOMICILIO')) return false;
  if (canonicalizeDocumentType(tipo) === 'COMPROBANTE_PAGO') return true;
  if (!extra) return false;
  if (extra.includes('SISCONARE') || extra.includes('REFUGIO')) return false;
  if (extra.includes('RESIDENCIA') || extra.includes('DOMICILIO')) return false;
  return /\b(PAGO|PAGAMENTO|PIX|BOLETO|TRANSFERENCIA|RECIBO)\b/.test(extra);
}

export function resolveDocumentType(rawType, extraText = '') {
  const raw = String(rawType || '');
  if (PRESERVED_STORED_TYPES.has(raw) || raw.startsWith('PDF_UNICO')) return raw;

  if (isPaymentDocument(rawType, '')) return 'COMPROBANTE_PAGO';

  const fromType = canonicalizeDocumentType(rawType);
  const generic = isGenericDocumentType(rawType) || fromType === 'OTRO';

  // Un recibo de pago a veces se etiqueta como CPF porque el número se ve en la imagen.
  if (isPaymentDocument('', extraText) && !STRONG_IDENTITY_TYPES.has(fromType)) return 'COMPROBANTE_PAGO';
  if (!generic && fromType !== 'OTRO') return fromType;

  const fromName = canonicalizeDocumentType(extraText);
  if (fromName && fromName !== 'OTRO') return fromName;
  return fromType;
}

export function documentAllowsCpf(tipo) {
  return CPF_SOURCE_TYPES.has(canonicalizeDocumentType(tipo));
}

export function humanDocumentTypeLabel(tipo) {
  const raw = String(tipo || '');
  if (PRESERVED_STORED_TYPES.has(raw) || raw.startsWith('PDF_UNICO')) return raw;
  const canon = resolveDocumentType(tipo);
  return TYPE_LABELS[canon] || String(canon || 'DOCUMENTO').replace(/_/g, ' ');
}

export function resolveStoredDocumentType(doc = {}) {
  const raw = String(doc.tipo_documento || '');
  if (PRESERVED_STORED_TYPES.has(raw) || raw.startsWith('PDF_UNICO')) return raw;
  const resolved = resolveDocumentType(raw, doc.nombre_archivo || '');
  if (resolved === 'OTRO') return raw || 'DOCUMENTO';
  return humanDocumentTypeLabel(resolved);
}

export function buildClassifiedDocumentName(aiData = {}, originalName = '') {
  const tipo = resolveDocumentType(
    aiData.TIPO_DOCUMENTO || aiData.tipo_documento || aiData.tipo,
    originalName
  );
  const label = humanDocumentTypeLabel(tipo);
  if (tipo === 'COMPROBANTE_PAGO') {
    const cleanOriginal = String(originalName || 'PAGO')
      .replace(/^⚠️\s*BORROSO\s*-\s*/i, '')
      .replace(/\.[^.]+$/, '')
      .trim() || 'PAGO';
    return `${label} - ${cleanOriginal}`.toUpperCase();
  }
  const nombre = aiData.NOMBRE_COMPLETO || aiData.nombre || 'DESCONOCIDO';
  return `${label} - ${nombre}`.toUpperCase();
}

export function classifiedDocumentPatch(doc, aiData, originalName = '') {
  const sourceName = originalName || doc?.nombre_archivo || '';
  const nombre = buildClassifiedDocumentName(aiData, sourceName);
  const isPending = typeof doc?.id === 'string' && String(doc.id).includes('-');
  const tipo = humanDocumentTypeLabel(resolveDocumentType(
    aiData?.TIPO_DOCUMENTO || aiData?.tipo_documento,
    sourceName
  ));
  return {
    nombre_archivo: nombre,
    ...(isPending ? {} : { tipo_documento: tipo }),
  };
}

export function describeDocumentForAssistant(doc = {}) {
  const tipo = resolveStoredDocumentType(doc);
  const payment = tipo === 'COMPROBANTE DE PAGO' || isPaymentDocument(doc.tipo_documento, doc.nombre_archivo);
  return {
    nombre_archivo: doc.nombre_archivo,
    tipo_documento: tipo,
    estado: doc.estado,
    es_comprobante_de_pago: payment,
    aporta_cpf: !payment && documentAllowsCpf(tipo),
  };
}

function stripAdditionalIdentity(adicionales) {
  if (!adicionales || typeof adicionales !== 'object') return adicionales;
  const clean = { ...adicionales };
  for (const key of Object.keys(clean)) {
    if (/cpf|nombre|nome|pasaporte|passport|carnet|rnm|nascimento|nacimiento/i.test(key)) {
      clean[key] = null;
    }
  }
  return clean;
}

/**
 * Limpia la extracción según el tipo real del archivo.
 * En comprobantes de pago se conservan solo el tipo y las marcas de calidad.
 */
export function restrictExtractedDataByDocumentType(data = {}, extraText = '') {
  if (!data || typeof data !== 'object') return {};
  const rawType = data.TIPO_DOCUMENTO || data.tipo_documento || data.tipo || '';
  const tipo = resolveDocumentType(rawType, extraText);
  const out = { ...data };

  if (out.TIPO_DOCUMENTO != null || data.TIPO_DOCUMENTO != null || !out.tipo) out.TIPO_DOCUMENTO = tipo;
  if (out.tipo_documento != null) out.tipo_documento = tipo;
  if (out.tipo != null) out.tipo = tipo;

  if (tipo === 'COMPROBANTE_PAGO') {
    for (const key of IDENTITY_KEYS) {
      out[key] = null;
    }
    out.DIRECCION = null;
    out.direccion = null;
    if (out.CAMPOS_ADICIONALES) out.CAMPOS_ADICIONALES = stripAdditionalIdentity(out.CAMPOS_ADICIONALES);
    return out;
  }

  if (!documentAllowsCpf(tipo)) {
    out.CPF = null;
    out.cpf = null;
  }

  return out;
}
