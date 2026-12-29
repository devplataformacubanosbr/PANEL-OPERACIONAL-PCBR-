/**
 * Helpers para armar filtros PostgREST seguros.
 * Los valores con `.` `,` `:` o espacios (CPF formateado, timestamps ISO)
 * tienen que ir entre comillas dobles o el filtro entero se interpreta mal.
 */

export function quotePostgrestValue(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function buildCpfOrFilter(cpf) {
  const digits = String(cpf || '').replace(/\D/g, '');
  if (digits.length !== 11) return null;
  const formatted = `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`;
  return `cpf.eq.${digits},cpf.eq.${quotePostgrestValue(formatted)}`;
}

/**
 * Patrones ILIKE para encontrar teléfonos guardados con o sin máscara.
 * `%88887777%` no matchea `98888-7777`; `%8888-7777%` sí.
 */
export function buildPhoneIlikeFilter(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 8) return null;
  const tail = digits.slice(-8);
  const a = tail.slice(0, 4);
  const b = tail.slice(4);
  const patterns = [
    `%${tail}%`,
    `%${a}-${b}%`,
    `%${a} ${b}%`,
    `%${a}.${b}%`,
  ];
  return patterns.map((p) => `telefono.ilike.${quotePostgrestValue(p)}`).join(',');
}

export function emailsMatch(stored, incoming) {
  return String(stored || '').trim().toLowerCase() === String(incoming || '').trim().toLowerCase();
}

// Pasaporte, carnet y RNM viven en campos_personalizados, no como columnas.
export const CLIENT_IDENTITY_SELECT =
  'id, nombre, cpf, telefono, email, id_kommo, campos_personalizados';

export function identityDocOrFilter(docs = {}) {
  const parts = [];
  const clean = (value) => String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const pas = clean(docs.numero_pasaporte);
  const ci = clean(docs.carnet_identidad);
  const rnm = clean(docs.rnm);
  if (pas) parts.push(`campos_personalizados->>numero_pasaporte.ilike.${quotePostgrestValue(pas)}`);
  if (ci) parts.push(`campos_personalizados->>carnet_identidad.ilike.${quotePostgrestValue(ci)}`);
  if (rnm) parts.push(`campos_personalizados->>rnm.ilike.${quotePostgrestValue(rnm)}`);
  return parts.length > 0 ? parts.join(',') : null;
}
