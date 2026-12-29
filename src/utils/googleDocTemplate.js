const GOOGLE_DOC_ID_RE = /^[a-zA-Z0-9_-]{20,}$/;
const GOOGLE_DOC_URL_RE = /https:\/\/docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]+)/i;
const GOOGLE_DRIVE_FILE_RE = /https:\/\/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?id=)([a-zA-Z0-9_-]+)/i;

const TAG_ALIASES = {
  nombre: 'nombre',
  nombre_completo: 'nombre',
  nome: 'nombre',
  nome_completo: 'nombre',
  cpf: 'cpf',
  rua: 'direccion:endereco',
  endereco: 'direccion:endereco',
  endereco_completo: 'direccion',
  direccion: 'direccion',
  numero: 'direccion:numero',
  barrio: 'direccion:bairro',
  bairro: 'direccion:bairro',
  ciudad: 'direccion:cidade',
  cidade: 'direccion:cidade',
  estado: 'direccion:estado',
  uf: 'direccion:estado',
  cep: 'direccion:cep',
  fecha_nacimiento: 'fecha_nacimiento',
  data_nascimento: 'fecha_nacimiento',
  nacionalidad: 'nacionalidad',
  nacionalidade: 'nacionalidad',
  nombre_padre: 'nombre_padre',
  nome_pai: 'nombre_padre',
  nombre_madre: 'nombre_madre',
  nome_mae: 'nombre_madre',
  fecha_hoy: 'fecha_hoy',
  fecha_de_hoy: 'fecha_hoy',
  fecha_actual: 'fecha_hoy',
  data_hoje: 'fecha_hoy',
  email: 'email',
  telefono: 'telefono',
  telefone: 'telefono',
  rnm: 'rnm',
};

export function isGoogleDocId(value) {
  return GOOGLE_DOC_ID_RE.test(String(value || '').trim());
}

export function parseGoogleDocId(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  const docUrl = raw.match(GOOGLE_DOC_URL_RE);
  if (docUrl && isGoogleDocId(docUrl[1])) return docUrl[1];

  const driveUrl = raw.match(GOOGLE_DRIVE_FILE_RE);
  if (driveUrl && isGoogleDocId(driveUrl[1])) return driveUrl[1];

  if (raw.startsWith('{')) {
    try {
      const json = JSON.parse(raw);
      const fromJson = json.doc_id || json.docId || json.id || '';
      if (isGoogleDocId(fromJson)) return String(fromJson).trim();
      const nested = parseGoogleDocId(json.url || json.resource_id || '');
      if (nested) return nested;
      const resource = String(json.resource_id || '');
      const resourceMatch = resource.match(/document:([a-zA-Z0-9_-]+)/);
      if (resourceMatch && isGoogleDocId(resourceMatch[1])) return resourceMatch[1];
    } catch {
      // El atajo .gdoc a veces no es JSON válido si Drive no hidrató el archivo.
    }
  }

  if (isGoogleDocId(raw) && !raw.includes('.')) return raw;
  return null;
}

export function isGoogleDocFile(file) {
  const name = String(file?.name || '').toLowerCase();
  const type = String(file?.type || '').toLowerCase();
  return (
    name.endsWith('.gdoc')
    || type === 'application/vnd.google-apps.document'
    || type === 'application/vnd.google-apps.shortcut'
  );
}

export function looksLikeGoogleDocLink(value) {
  return Boolean(parseGoogleDocId(value));
}

export async function readGoogleDocIdFromFile(file) {
  if (!file) return null;
  try {
    const text = await file.text();
    const fromText = parseGoogleDocId(text);
    if (fromText) return fromText;
  } catch {
    // Google Drive File Stream a veces no deja leer el atajo .gdoc.
  }
  return parseGoogleDocId(file.name);
}

export function normalizeDocxTag(tag) {
  return String(tag || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function guessClientFieldForDocxTag(tag, availableFields = []) {
  const normalized = normalizeDocxTag(tag);
  if (!normalized) return null;
  if (TAG_ALIASES[normalized]) return TAG_ALIASES[normalized];

  const exact = availableFields.find((field) => field.id === tag || field.id === normalized);
  if (exact) return exact.id;

  const byLabel = availableFields.find((field) => normalizeDocxTag(field.label) === normalized);
  return byLabel?.id || null;
}

export function buildGuessedDocxMappings(tags, availableFields = []) {
  return (tags || [])
    .filter((tag) => tag && tag !== 'ayuda_etiquetas')
    .map((tag) => {
      const kommoFieldId = guessClientFieldForDocxTag(tag, availableFields);
      return kommoFieldId
        ? { pdfFieldName: tag, kommoFieldId }
        : { pdfFieldName: tag };
    });
}

export function detectDocxDelimiters(text) {
  if (/\{\{\s*[^{}]+?\s*\}\}/.test(String(text || ''))) {
    return { start: '{{', end: '}}' };
  }
  return { start: '{', end: '}' };
}

const ADJACENT_DOCX_RUNS_RE = /<\/w:t>(?:<w:proofErr\b[^>]*\/>)*<\/w:r>\s*<w:r\b[^>]*>(?:<w:rPr\b[^>]*\/>|<w:rPr\b[^>]*>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>)?\s*<w:t(?:\s[^>]*)?>/g;

export function mergeAdjacentDocxRuns(xml) {
  // Une runs partidos (típico de Google Docs) para que {{etiquetas}} queden juntas.
  // El rPr del segundo run no puede cruzar </w:rPr>: si no, el regex se comía
  // tablas, dibujos y celdas hasta el siguiente <w:t> y el XML quedaba inválido.
  let current = String(xml || '');
  let previous = '';
  while (current !== previous) {
    previous = current;
    current = current.replace(ADJACENT_DOCX_RUNS_RE, '');
  }
  return current;
}

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function isWordTemplateRecord(template) {
  const name = String(template?.nombre || '').toLowerCase();
  const path = String(template?.url_archivo || '').toLowerCase();
  return (
    template?.tipo_contenido === DOCX_MIME
    || name.endsWith('.docx')
    || path.endsWith('.docx')
  );
}
