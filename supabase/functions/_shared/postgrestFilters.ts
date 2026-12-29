/**
 * Helpers PostgREST compartidos por las Edge Functions.
 * Los valores con `.` `,` `:` (CPF formateado) deben ir entre comillas.
 */

export function quotePostgrestValue(value: string): string {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function buildCpfOrFilter(cpf: string | null | undefined): string | null {
  const digits = String(cpf || '').replace(/\D/g, '');
  if (digits.length !== 11) return null;
  const formatted = `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`;
  return `cpf.eq.${digits},cpf.eq.${quotePostgrestValue(formatted)}`;
}

export function buildPhoneIlikeFilter(phone: string | null | undefined): string | null {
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

export function arePhonesEquivalent(phoneA: unknown, phoneB: unknown): boolean {
  const a = String(phoneA || '').replace(/\D/g, '');
  const b = String(phoneB || '').replace(/\D/g, '');
  if (!a || !b || a.length < 8 || b.length < 8) return false;
  if (a === b) return true;
  const tA = a.length > 11 && a.startsWith('55') ? a.slice(2) : a;
  const tB = b.length > 11 && b.startsWith('55') ? b.slice(2) : b;
  if (tA === tB) return true;
  if (tA.length >= 10 && tB.length >= 10 && tA.slice(-8) === tB.slice(-8) && tA.slice(0, 2) === tB.slice(0, 2)) {
    return true;
  }
  return false;
}

export function emailsMatch(stored: unknown, incoming: unknown): boolean {
  return String(stored || '').trim().toLowerCase() === String(incoming || '').trim().toLowerCase();
}

// Pasaporte, carnet y RNM viven en campos_personalizados. Pedirlos como
// columnas hace fallar el SELECT y el webhook termina creando otra ficha.
export const CLIENT_IDENTITY_SELECT =
  'id, nombre, cpf, telefono, email, id_kommo, campos_personalizados';

export function identityDocOrFilter(docs: {
  numero_pasaporte?: string | null;
  carnet_identidad?: string | null;
  rnm?: string | null;
}): string | null {
  const parts: string[] = [];
  const pas = docs.numero_pasaporte ? String(docs.numero_pasaporte).trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
  const ci = docs.carnet_identidad ? String(docs.carnet_identidad).trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
  const rnm = docs.rnm ? String(docs.rnm).trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
  if (pas) {
    parts.push(`campos_personalizados->>numero_pasaporte.ilike.${quotePostgrestValue(pas)}`);
  }
  if (ci) {
    parts.push(`campos_personalizados->>carnet_identidad.ilike.${quotePostgrestValue(ci)}`);
  }
  if (rnm) {
    parts.push(`campos_personalizados->>rnm.ilike.${quotePostgrestValue(rnm)}`);
  }
  return parts.length > 0 ? parts.join(',') : null;
}

export function readIdentityDoc(client: Record<string, any> | null | undefined, field: 'numero_pasaporte' | 'carnet_identidad' | 'rnm'): string {
  if (!client) return '';
  const fromColumn = client[field];
  const fromJson = client.campos_personalizados?.[field];
  return String(fromColumn || fromJson || '');
}
