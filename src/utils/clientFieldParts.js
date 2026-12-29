/**
 * Partes de nombre, sexo, rasgos y lugar de nacimiento para plantillas PDF.
 */

export function normalizeTrait(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function splitPersonName(value) {
  return String(value || '').trim().split(/\s+/).filter(Boolean);
}

export function namePart(value, modifier) {
  const parts = splitPersonName(value);
  if (modifier === 'primero') return parts[0] || '';
  if (modifier === 'segundo') return parts.slice(1).join(' ');
  return parts.join(' ');
}

export function splitFullNameFallback(fullName) {
  const parts = splitPersonName(fullName);
  if (parts.length >= 3) {
    return {
      nombres: parts.slice(0, -2).join(' '),
      apellidos: parts.slice(-2).join(' '),
    };
  }
  if (parts.length === 2) {
    return { nombres: parts[0], apellidos: parts[1] };
  }
  return { nombres: parts[0] || '', apellidos: '' };
}

export function sexoMatches(value, modifier) {
  const v = normalizeTrait(value);
  if (!v) return false;
  const male = v === 'm' || v === 'hombre' || v === 'male' || v.startsWith('masc');
  const female = v === 'f' || v === 'mujer' || v === 'female' || v.startsWith('fem');
  if (modifier === 'masculino') return male;
  if (modifier === 'femenino') return female;
  return false;
}

const TRAIT_ALIASES = {
  claros: ['claro', 'claros', 'azul', 'azules', 'verde', 'verdes', 'gris', 'grises'],
  negros: ['negro', 'negros'],
  pardos: ['pardo', 'pardos', 'marron', 'marrones', 'cafe', 'cafes'],
  blanca: ['blanco', 'blanca'],
  negra: ['negro', 'negra'],
  amarilla: ['amarillo', 'amarilla'],
  mestiza: ['mestizo', 'mestiza', 'trigueno', 'triguena'],
  albina: ['albino', 'albina'],
  canoso: ['cano', 'canoso', 'canosa', 'gris', 'grises'],
  negro: ['negro', 'negros'],
  rubio: ['rubio', 'rubia', 'rubios'],
  castano: ['castano', 'castana', 'castanos', 'marron'],
  rojo: ['rojo', 'roja', 'pelirrojo', 'pelirroja'],
  otros: ['otro', 'otros', 'otra', 'otras'],
};

export function traitMatches(value, expected) {
  const actual = normalizeTrait(value);
  const wanted = normalizeTrait(expected);
  if (!actual || !wanted) return false;
  const aliases = TRAIT_ALIASES[wanted] || [wanted];
  return aliases.some((alias) => actual === alias || actual.split(' ').includes(alias));
}

export function resolveColorSelectValue(value, options = []) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const match = options.find((opt) => traitMatches(raw, opt.modifier || opt.value || opt.label));
  return match ? match.value : raw;
}

const COUNTRY_TOKENS = /^(cub|cuba|bra|brasil|brazil)$/i;

export function parseBirthPlace(raw, extras = {}) {
  const text = String(raw || '').trim();
  const parts = text.split(/[,;/|]+/).map((s) => s.trim()).filter(Boolean);
  let pais = extras.pais_nacimiento || extras.pais_nacionalidad || extras.pais || '';
  let provincia = extras.provincia_nacimiento || extras.provincia || extras.estado_federal || '';
  let municipio = extras.municipio_nacimiento || extras.municipio || extras.ciudad || extras.natural_de || '';

  if (parts.length === 1) {
    if (!provincia) provincia = parts[0];
  } else if (parts.length === 2) {
    if (COUNTRY_TOKENS.test(parts[1])) {
      if (!provincia) provincia = parts[0];
      if (!pais) pais = parts[1];
    } else {
      if (!municipio) municipio = parts[0];
      if (!provincia) provincia = parts[1];
    }
  } else if (parts.length >= 3) {
    if (!municipio) municipio = parts[0];
    if (!provincia) provincia = parts[1];
    if (!pais) pais = parts[parts.length - 1];
  }

  if (/^cub$/i.test(String(pais).trim())) pais = 'CUBA';
  if (/^bra$/i.test(String(pais).trim())) pais = 'BRASIL';

  return {
    pais: String(pais || '').trim(),
    provincia: String(provincia || '').trim(),
    municipio: String(municipio || '').trim(),
  };
}

export function formatDateDdMmYyyy(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  const dmy = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    return `${dmy[1].padStart(2, '0')}/${dmy[2].padStart(2, '0')}/${dmy[3]}`;
  }
  return raw;
}
