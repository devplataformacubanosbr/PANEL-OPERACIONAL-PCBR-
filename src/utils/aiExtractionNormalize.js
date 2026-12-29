/**
 * Normaliza y valida la salida de la IA de documentos antes de mostrarla
 * o guardarla en la ficha. Evita persistir CPF inválidos, fechas imposibles
 * y documentos con formato incorrecto.
 */
import {
  validateAndFormatCpf,
  validateAndFormatDate,
  validateAndFormatEmail,
  validateAndFormatPhone,
  formatPersonName,
} from './entityParser.js';
import { isOcrDumpKey } from './documentExtractionPolicy.js';

const DATE_KEYS = [
  'FECHA_NACIMIENTO',
  'FECHA_EMISION_PASAPORTE',
  'FECHA_VENCIMIENTO_PASAPORTE',
  'FECHA_VENCIMIENTO_REFUGIO',
  'FECHA_VENCIMIENTO_RNM',
  'FECHA_EMISION_RNM',
  'FECHA_ENTRADA_BRASIL',
];

const NAME_KEYS = ['NOMBRE_COMPLETO', 'NOMBRES', 'APELLIDOS', 'NOMBRE_MADRE', 'NOMBRE_PADRE'];

const AI_VISIBLE_CUSTOM_KEYS = new Set([
  'rnm', 'numero_pasaporte', 'fecha_emision_pasaporte', 'fecha_vencimiento_pasaporte',
  'numero_refugio', 'fecha_vencimiento_refugio', 'carnet_identidad', 'cpf',
  'policia_federal', 'fecha_entrada_brasil', 'lugar_entrada_brasil',
  'nombre_madre', 'nombre_padre', 'tramite',
  'de_visto', 'fecha_de_emision_de_visto', 'numero_de_requerimiento_de_bo',
  'ocupacion', 'profesion', 'nivel_academico', 'direccion_del_trabajo', 'nombre_del_trabajo',
  'direccion_en_cuba', 'tomo', 'folio', 'salida_de_cuba',
  'direccion_del_domicilio_en_brasil', 'cep_domicilio',
  'utm_source', 'utm_campaign', 'utm_medium', 'utm_content', 'utm_term',
]);

export function hasCoreDocumentData(data = {}) {
  if (!data || typeof data !== 'object') return false;
  return Boolean(
    (data.NOMBRE_COMPLETO && String(data.NOMBRE_COMPLETO).trim().length > 3) ||
    data.NUMERO_DOCUMENTO ||
    data.CPF ||
    data.CARNET_IDENTIDAD ||
    data.RNM ||
    data.NUMERO_REFUGIO ||
    (data.DIRECCION && (data.DIRECCION.endereco || data.DIRECCION.cidade || data.DIRECCION.cep))
  );
}

function normalizeSexo(raw) {
  if (!raw) return null;
  const value = String(raw).trim().toUpperCase();
  if (!value) return null;
  if (value === 'M' || value.startsWith('MAS') || value === 'MASCULINO' || value === 'HOMBRE') return 'Masculino';
  if (value === 'F' || value.startsWith('FEM') || value === 'FEMENINO' || value === 'MUJER') return 'Feminino';
  return null;
}

function normalizeCarnet(raw) {
  if (!raw) return null;
  const digits = String(raw).replace(/\D/g, '');
  return digits.length === 11 ? digits : null;
}

function normalizeDocCode(raw) {
  if (!raw) return null;
  const clean = String(raw).trim().toUpperCase().replace(/\s+/g, '');
  return clean.length >= 4 ? clean : null;
}

export function normalizeExtractedDocumentData(parsed = {}) {
  if (!parsed || typeof parsed !== 'object') return {};
  const out = { ...parsed };

  if (out.CPF) out.CPF = validateAndFormatCpf(out.CPF);
  if (out.EMAIL) out.EMAIL = validateAndFormatEmail(out.EMAIL);
  if (out.TELEFONO) out.TELEFONO = validateAndFormatPhone(out.TELEFONO) || String(out.TELEFONO).trim() || null;
  if (out.CARNET_IDENTIDAD) out.CARNET_IDENTIDAD = normalizeCarnet(out.CARNET_IDENTIDAD);
  if (out.NUMERO_DOCUMENTO) out.NUMERO_DOCUMENTO = normalizeDocCode(out.NUMERO_DOCUMENTO);
  if (out.RNM) out.RNM = normalizeDocCode(out.RNM);
  if (out.NUMERO_REFUGIO) out.NUMERO_REFUGIO = String(out.NUMERO_REFUGIO).trim() || null;
  if (out.SEXO) out.SEXO = normalizeSexo(out.SEXO);

  for (const key of DATE_KEYS) {
    if (!out[key]) continue;
    const formatted = validateAndFormatDate(out[key]);
    out[key] = formatted.slash || null;
  }

  for (const key of NAME_KEYS) {
    if (!out[key]) continue;
    out[key] = formatPersonName(out[key]) || String(out[key]).trim() || null;
  }

  if (out.NOMBRES && out.APELLIDOS && (!out.NOMBRE_COMPLETO || String(out.NOMBRE_COMPLETO).startsWith(out.APELLIDOS))) {
    out.NOMBRE_COMPLETO = formatPersonName(`${out.NOMBRES} ${out.APELLIDOS}`);
  }

  if (out.DIRECCION && typeof out.DIRECCION === 'object') {
    const dir = { ...out.DIRECCION };
    if (dir.cep) dir.cep = String(dir.cep).replace(/\D/g, '').replace(/^(\d{5})(\d{3})$/, '$1-$2');
    if (dir.estado) dir.estado = String(dir.estado).trim().toUpperCase().slice(0, 2);
    out.DIRECCION = dir;
  }

  return out;
}

export function mergeExtractedDocumentData(primary = {}, secondary = {}) {
  const merged = { ...(secondary || {}), ...(primary || {}) };
  for (const [key, value] of Object.entries(secondary || {})) {
    const current = merged[key];
    const empty = current == null || current === '' || (typeof current === 'object' && !Array.isArray(current) && Object.values(current).every((v) => !v));
    if (empty && value) merged[key] = value;
  }
  if (!hasCoreDocumentData(primary) && hasCoreDocumentData(secondary)) {
    merged.DOCUMENTO_BORROSO = secondary.DOCUMENTO_BORROSO;
    merged.ILEGIBLE = secondary.ILEGIBLE;
    merged.MOTIVO_ILEGIBLE = secondary.MOTIVO_ILEGIBLE;
  }
  return merged;
}

export function sanitizeClienteForAi(cliente) {
  if (!cliente || typeof cliente !== 'object') return cliente;
  const safe = { ...cliente };
  delete safe.clave_acceso;
  delete safe.numero_cliente;
  if (safe.campos_personalizados && typeof safe.campos_personalizados === 'object') {
    const cleaned = {};
    for (const [key, value] of Object.entries(safe.campos_personalizados)) {
      if (isOcrDumpKey(key)) continue;
      if (/^(firma_bbox|mrz_linea_|nombre_archivo|chave_|pix_|receptor_|pagador_|recebedor_|destinatario_)/i.test(key)) continue;
      if (!AI_VISIBLE_CUSTOM_KEYS.has(String(key).toLowerCase())) continue;
      if (value && typeof value === 'object') continue;
      cleaned[key] = value;
    }
    safe.campos_personalizados = cleaned;
  }
  return safe;
}
