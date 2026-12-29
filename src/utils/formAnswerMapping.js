import {
  COLOR_FIELD_OPTIONS,
  ESTADO_CIVIL_OPTIONS,
  SEXO_OPTIONS,
} from '../components/clientView.constants.js';

export const CLIENT_TABLE_FIELDS = new Set([
  'nombre',
  'cpf',
  'email',
  'telefono',
  'fecha_nacimiento',
  'estado_civil',
  'sexo',
  'nacionalidad',
  'pais',
  'lugar_nacimiento',
  'estado_federal',
  'ciudad',
  'direccion',
]);

const DATE_FIELDS = new Set([
  'fecha_nacimiento',
  'fecha_entrada_brasil',
  'fecha_emision_pasaporte',
  'fecha_vencimiento_pasaporte',
  'fecha_vencimiento_refugio',
  'salida_de_cuba',
]);

const SKIP_PREFIXES = ['fecha_hoy'];

const FIELD_LABELS = {
  nombre: 'Nombre completo',
  nombres: 'Nombres',
  apellidos: 'Apellidos',
  seconde_nom: 'Segundo nombre',
  cpf: 'CPF',
  rnm: 'RNM',
  email: 'Email',
  telefono: 'Teléfono',
  fecha_nacimiento: 'Fecha de nacimiento',
  estado_civil: 'Estado civil',
  sexo: 'Sexo',
  nacionalidad: 'Nacionalidad',
  pais: 'País de origen',
  lugar_nacimiento: 'Lugar de nacimiento',
  estado_federal: 'Estado de origen',
  ciudad: 'Ciudad de origen',
  direccion: 'Dirección',
  fecha_entrada_brasil: 'Fecha de entrada a Brasil',
  lugar_entrada_brasil: 'Lugar de entrada a Brasil',
  numero_pasaporte: 'Número de pasaporte',
  fecha_emision_pasaporte: 'Fecha de emisión del pasaporte',
  fecha_vencimiento_pasaporte: 'Fecha de vencimiento del pasaporte',
  numero_refugio: 'Protocolo de refugio',
  fecha_vencimiento_refugio: 'Fecha de vencimiento del refugio',
  carnet_identidad: 'Carnet de identidad',
  nombre_madre: 'Nombre de la madre',
  nombre_padre: 'Nombre del padre',
  salida_de_cuba: 'Salida de Cuba',
  color_de_ojos: 'Color de ojos',
  color_de_pelo: 'Color de pelo',
  color_de_piel: 'Color de piel',
  estatura: 'Estatura',
};

export function slugifyQuestionId(label, fallback = 'campo') {
  const slug = String(label || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || fallback;
}

export function normalizeMappedFieldId(fieldId) {
  if (!fieldId) return null;
  const raw = String(fieldId).trim();
  if (!raw) return null;
  if (SKIP_PREFIXES.some((prefix) => raw === prefix || raw.startsWith(`${prefix}:`))) {
    return null;
  }
  if (raw.startsWith('custom:')) return raw;

  const [base] = raw.split(':');
  if (!base) return null;
  if (base === 'nombres' || base === 'apellidos') return base;
  if (base === 'nombre_padre' || base === 'nombre_madre') return base;
  if (base === 'sexo' || base.startsWith('color_de_')) return base;
  if (DATE_FIELDS.has(base)) return base;
  if (base === 'lugar_nacimiento' || base === 'direccion' || base === 'telefono') return base;
  return base;
}

export function inferQuestionFromFieldId(fieldId, extras = {}) {
  const destino = normalizeMappedFieldId(fieldId);
  if (!destino) return null;

  const label = extras.label
    || FIELD_LABELS[destino]
    || destino.replace(/^custom:/, '').replace(/_/g, ' ');

  let tipo = 'text';
  let opciones;
  if (DATE_FIELDS.has(destino)) tipo = 'date';
  else if (destino === 'email') tipo = 'email';
  else if (destino === 'telefono') tipo = 'tel';
  else if (destino === 'direccion' || destino.startsWith('direccion_')) tipo = 'textarea';
  else if (destino === 'sexo') {
    tipo = 'select';
    opciones = SEXO_OPTIONS;
  } else if (destino === 'estado_civil') {
    tipo = 'select';
    opciones = ESTADO_CIVIL_OPTIONS;
  } else if (COLOR_FIELD_OPTIONS[destino]) {
    tipo = 'select';
    opciones = COLOR_FIELD_OPTIONS[destino].map((opt) => opt.value);
  }

  return {
    id: slugifyQuestionId(destino.replace('custom:', ''), destino),
    label,
    tipo,
    requerido: Boolean(extras.requerido),
    destino,
    ...(opciones ? { opciones } : {}),
  };
}

export function buildQuestionsFromMappings(mappings = [], extrasById = {}) {
  const seen = new Set();
  const questions = [];

  (mappings || []).forEach((mapping) => {
    if (mapping?.isCustomText) return;
    const fieldId = mapping?.kommoFieldId || mapping?.fieldId || mapping;
    const destino = normalizeMappedFieldId(fieldId);
    if (!destino || seen.has(destino)) return;
    seen.add(destino);
    const question = inferQuestionFromFieldId(destino, extrasById[destino] || {});
    if (question) questions.push(question);
  });

  return questions;
}

export function toIsoDateValue(value) {
  if (!value) return '';
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const parts = raw.split('/');
  if (parts.length === 3) return `${parts[2]}-${parts[1]}-${parts[0]}`;
  return raw;
}

export function toSlashDateValue(value) {
  if (!value) return '';
  const raw = String(value).trim();
  const parts = raw.split('-');
  if (parts.length === 3 && parts[0].length === 4) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return raw;
}

export function publicFormUrl(token) {
  const base = `${window.location.origin}${window.location.pathname}`.replace(/\/?$/, '/');
  return `${base}?formulario=${encodeURIComponent(token)}`;
}

export function readPublicFormToken(locationLike = typeof window !== 'undefined' ? window.location : null) {
  if (!locationLike) return null;

  const hash = String(locationLike.hash || '');
  if (hash.startsWith('#formulario/')) {
    const token = decodeURIComponent(hash.replace('#formulario/', '').trim());
    if (token) return token;
  }

  const params = new URLSearchParams(locationLike.search || '');
  const fromQuery = String(params.get('formulario') || '').trim();
  return fromQuery || null;
}
