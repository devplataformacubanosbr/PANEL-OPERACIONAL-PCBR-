/**
 * personMatcher.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Utilidades puras y deterministas para normalización de nombres, detección de
 * discrepancias de identidad (documentos de familiares vs. titular) y búsqueda
 * sin duplicados en la base de datos.
 *
 * Resuelve:
 * - Acentos y puntuación ("GARCÍA, JUAN" ↔ "JUAN GARCIA")
 * - Nombres parciales o con segundo nombre/apellido omitido
 *   ("JUAN PEREZ" ↔ "JUAN CARLOS PEREZ GARCIA")
 * - Orden invertido ("PEREZ GARCIA JUAN" ↔ "JUAN PEREZ GARCIA")
 * - Variaciones ortográficas/OCR comunes en nombres cubanos y brasileños
 *   ("RODRIGUEZ" ↔ "RODRIGUES", "OSMANY" ↔ "OSMANI", "YUSLEIDY" ↔ "YUSLEIDIS")
 * - Protección contra falsos positivos entre géneros ("MARIO" ≠ "MARIA",
 *   "JULIO" ≠ "JULIA", "LUIS" ≠ "LUISA") y entre hermanos ("JUAN PEREZ" ≠ "PEDRO PEREZ")
 * - Nombres genéricos de WhatsApp/Kommo ("Sin Nombre", teléfonos, etc.)
 * ─────────────────────────────────────────────────────────────────────────────
 */

const NAME_CONNECTORS = new Set([
  'de', 'del', 'la', 'las', 'los', 'da', 'das', 'do', 'dos', 'e', 'y'
]);

const PLACEHOLDER_EXACT = new Set([
  'sin nombre', 'cliente', 'nuevo cliente', 'nuevo familiar', 'desconocido',
  'desconocida', 'usuario', 'whatsapp', 'kommo', 'contacto', 'lead',
  'no name', 'unknown', 's/n', 'na', 'n/a', 'none', 'null', 'test'
]);

export const NON_IDENTITY_DOCUMENT_TYPES = [
  'RESIDENCIA',
  'DOMICILIO',
  'PIX',
  'PAGO',
  'FATURA',
  'FACTURA',
  'COMPROBANTE',
  'COMPROVANTE',
  'RECIBO',
  'FORMULARIO',
  'OTRO',
];

/**
 * Normaliza un nombre para comparación: sin acentos, minúsculas, sin puntuación.
 */
export function normalizePersonName(name) {
  if (!name) return '';
  return String(name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.,;:/\\\-_()[\]{}"'`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Detecta si un nombre es un placeholder genérico o un número de teléfono
 * (típico en contactos recién creados desde WhatsApp/Kommo).
 */
export function isPlaceholderName(name) {
  const norm = normalizePersonName(name);
  if (!norm || norm.length < 2) return true;
  if (PLACEHOLDER_EXACT.has(norm)) return true;

  const letters = norm.replace(/[^a-z]/g, '');
  const digits = norm.replace(/\D/g, '');
  if (letters.length < 2) return true;
  if (digits.length >= 6 && letters.length <= 4) return true;
  if (/^(cliente|contacto|whatsapp|usuario|lead)\s*\d*$/.test(norm)) return true;

  return false;
}

/**
 * Tokeniza un nombre normalizado quitando conectores y opcionalmente iniciales.
 */
export function tokenizePersonName(name, { keepSingleLetters = false } = {}) {
  const norm = normalizePersonName(name);
  if (!norm) return [];
  const rawTokens = norm.split(' ').filter(Boolean);
  const filtered = rawTokens.filter(t => !NAME_CONNECTORS.has(t));
  const tokens = keepSingleLetters ? filtered : filtered.filter(t => t.length >= 2);
  return tokens;
}

/**
 * Normaliza un número de documento alfanumérico (pasaporte, RNM, carnet).
 */
export function normalizeDocCode(val) {
  if (!val) return '';
  return String(val).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Normaliza un CPF a solo 11 dígitos (o '' si no tiene 11 dígitos).
 */
export function cleanCpfDigits(val) {
  if (!val) return '';
  const digits = String(val).replace(/\D/g, '');
  return digits.length === 11 ? digits : '';
}

/**
 * Normaliza un teléfono a solo dígitos (sin +, espacios ni guiones).
 */
export function cleanPhoneDigits(val) {
  if (!val) return '';
  return String(val).replace(/\D/g, '');
}

/**
 * Compara dos teléfonos tolerando prefijo de país (+55 / 55) y formato.
 */
export function arePhonesEquivalent(phoneA, phoneB) {
  const a = cleanPhoneDigits(phoneA);
  const b = cleanPhoneDigits(phoneB);
  if (!a || !b || a.length < 8 || b.length < 8) return false;
  if (a === b) return true;
  // Comparar últimos 10-11 dígitos (DDD + número) cuando uno incluye 55 y el otro no
  const tailA = a.length > 11 && a.startsWith('55') ? a.slice(2) : a;
  const tailB = b.length > 11 && b.startsWith('55') ? b.slice(2) : b;
  if (tailA === tailB) return true;
  // Tolerar el noveno dígito móvil de Brasil (8 vs 9 dígitos locales) si comparten DDD
  if (tailA.length >= 10 && tailB.length >= 10 && tailA.slice(-8) === tailB.slice(-8) && tailA.slice(0, 2) === tailB.slice(0, 2)) {
    return true;
  }
  return false;
}

function levenshteinDistance(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const prev = new Array(n + 1);
  const curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      );
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

function isGenderPairDifference(a, b) {
  if (a === b) return false;
  // Ej: mario vs maria, julio vs julia, fernando vs fernanda
  if (a.length === b.length && a.length >= 4 && a.slice(0, -1) === b.slice(0, -1)) {
    const endPair = new Set([a.slice(-1), b.slice(-1)]);
    if (endPair.has('a') && endPair.has('o')) return true;
  }
  // Ej: luis vs luisa, daniel vs daniela, juan vs juana, carlos vs carla
  const shorter = a.length < b.length ? a : b;
  const longer = a.length < b.length ? b : a;
  if (longer.length === shorter.length + 1 && longer === `${shorter}a` && shorter.length >= 4) {
    return true;
  }
  return false;
}

function phoneticKey(token) {
  return token
    .replace(/ph/g, 'f')
    .replace(/qu/g, 'k')
    .replace(/z/g, 's')
    .replace(/y/g, 'i')
    .replace(/v/g, 'b')
    .replace(/(.)\1+/g, '$1');
}

/**
 * Compara dos palabras individuales de un nombre tolerando variantes OCR/ortográficas
 * comunes, pero protegiendo diferencias de género (MARIO vs MARIA).
 */
export function areNameTokensEqual(a, b, { allowInitial = false } = {}) {
  if (!a || !b) return false;
  if (a === b) return true;
  if ((a === 'miguel' && b === 'miquel') || (a === 'miquel' && b === 'miguel')) return true;

  if (allowInitial) {
    if (a.length === 1 && b.length >= 3 && b.startsWith(a)) return true;
    if (b.length === 1 && a.length >= 3 && a.startsWith(b)) return true;
  }

  if (a.length < 2 || b.length < 2) return false;
  if (isGenderPairDifference(a, b)) return false;

  if (phoneticKey(a) === phoneticKey(b) && Math.min(a.length, b.length) >= 3) {
    return true;
  }

  const minLen = Math.min(a.length, b.length);
  const maxDist = minLen >= 8 ? 2 : minLen >= 4 ? 1 : 0;
  if (maxDist === 0) return false;

  return levenshteinDistance(a, b) <= maxDist;
}

/**
 * Evalúa si dos nombres completos corresponden a la misma persona.
 * @param {string} nameA
 * @param {string} nameB
 * @param {{ allowSingleTokenPartial?: boolean }} [options]
 * @returns {{ same: boolean, score: number, reason: string }}
 */
export function comparePersonNames(nameA, nameB, { allowSingleTokenPartial = false } = {}) {
  const normA = normalizePersonName(nameA);
  const normB = normalizePersonName(nameB);

  if (!normA || !normB) return { same: false, score: 0, reason: 'empty' };
  if (normA === normB) return { same: true, score: 1, reason: 'exact' };

  const tokensA = tokenizePersonName(nameA, { keepSingleLetters: true });
  const tokensB = tokenizePersonName(nameB, { keepSingleLetters: true });
  const meaningfulA = tokensA.filter(t => t.length >= 2);
  const meaningfulB = tokensB.filter(t => t.length >= 2);

  if (meaningfulA.length === 0 || meaningfulB.length === 0) {
    return { same: false, score: 0, reason: 'no_meaningful_tokens' };
  }

  // Emparejamiento 1-a-1 del conjunto más corto contra el más largo (independiente del orden)
  const shorter = tokensA.length <= tokensB.length ? tokensA : tokensB;
  const longer = tokensA.length <= tokensB.length ? tokensB : tokensA;

  const usedLonger = new Set();
  let matchedCount = 0;

  for (const sTok of shorter) {
    const idx = longer.findIndex((lTok, j) => !usedLonger.has(j) && areNameTokensEqual(sTok, lTok, { allowInitial: true }));
    if (idx !== -1) {
      usedLonger.add(idx);
      matchedCount++;
    }
  }

  // Caso 1: Uno de los nombres tiene un solo token total (sin inicial ni segundo apellido, ej. alias "Yanelis" vs "Yanelis Rodriguez")
  if (tokensA.length === 1 || tokensB.length === 1) {
    if (!allowSingleTokenPartial) {
      return { same: false, score: matchedCount / Math.max(tokensA.length, tokensB.length), reason: 'single_token_strict' };
    }
    const singleTok = tokensA.length === 1 ? tokensA[0] : tokensB[0];
    const multiTokens = tokensA.length === 1 ? tokensB : tokensA;
    const directMatch = multiTokens.some(t =>
      areNameTokensEqual(singleTok, t) ||
      (singleTok.length >= 4 && t.startsWith(singleTok))
    );
    return {
      same: directMatch,
      score: directMatch ? 0.75 : 0,
      reason: directMatch ? 'single_token_match' : 'single_token_mismatch',
    };
  }

  const coverageShorter = matchedCount / shorter.length;
  const coverageLonger = matchedCount / longer.length;
  const firstNamesMatch = areNameTokensEqual(tokensA[0], tokensB[0], { allowInitial: true });

  // Todos los tokens del nombre más corto aparecen en el más largo (ej. "JUAN PEREZ" ⊂ "JUAN CARLOS PEREZ GARCIA" o invertido)
  if (matchedCount === shorter.length && matchedCount >= 2) {
    return {
      same: true,
      score: 0.85 + 0.15 * coverageLonger,
      reason: 'subset_match',
    };
  }

  // Nombres largos con >= 3 palabras donde coinciden >= 2 tokens y el primer nombre coincide (tolera 1 variación en apellido/segundo nombre)
  if (shorter.length >= 3 && matchedCount >= 2 && (firstNamesMatch || coverageShorter >= 0.75)) {
    return {
      same: true,
      score: 0.75 + 0.2 * coverageShorter,
      reason: 'strong_partial_match',
    };
  }

  return {
    same: false,
    score: coverageShorter * 0.5,
    reason: 'distinct_person',
  };
}

function isNonIdentityDocType(tipoDocumento) {
  const upper = String(tipoDocumento || '').toUpperCase().trim();
  if (!upper) return false;
  // Recibo Sisconare / Protocolo de Refugio SÍ identifica a la persona
  if (upper.includes('SISCONARE') || upper.includes('REFUGIO')) return false;
  return NON_IDENTITY_DOCUMENT_TYPES.some(t => upper.includes(t));
}

/**
 * Determina si un documento extraído pertenece claramente a OTRA persona
 * distinta del cliente actual (ej. un familiar).
 */
export function detectPersonMismatchSmart(currentCliente, extractedData) {
  if (!currentCliente || !extractedData) return false;

  const tipoDoc = extractedData.TIPO_DOCUMENTO || extractedData.tipo_documento || '';
  if (isNonIdentityDocType(tipoDoc)) {
    return false;
  }

  // 1. Comparación dura por CPF (11 dígitos)
  const extractedCpf = cleanCpfDigits(extractedData.CPF || extractedData.cpf);
  const currentCpf = cleanCpfDigits(currentCliente.cpf);
  if (extractedCpf && currentCpf) {
    return extractedCpf !== currentCpf;
  }

  // 2. Comparación dura por documentos únicos del titular (Pasaporte, Carnet, RNM)
  const curCampos = currentCliente.campos_personalizados || {};
  const extPasaporte = normalizeDocCode(extractedData.NUMERO_DOCUMENTO || extractedData.NUMERO_PASAPORTE || extractedData.numero_pasaporte);
  const curPasaporte = normalizeDocCode(curCampos.numero_pasaporte || currentCliente.numero_pasaporte);
  if (extPasaporte && curPasaporte && extPasaporte === curPasaporte) return false;

  const extCarnet = normalizeDocCode(extractedData.CARNET_IDENTIDAD || extractedData.carnet_identidad);
  const curCarnet = normalizeDocCode(curCampos.carnet_identidad || currentCliente.carnet_identidad);
  if (extCarnet && curCarnet && extCarnet === curCarnet) return false;

  const extRnm = normalizeDocCode(extractedData.RNM || extractedData.rnm);
  const curRnm = normalizeDocCode(curCampos.rnm || currentCliente.rnm);
  if (extRnm && curRnm && extRnm === curRnm) return false;

  // 3. Si el cliente actual tiene nombre genérico/placeholder/teléfono, NO crear otra persona
  if (isPlaceholderName(currentCliente.nombre)) {
    return false;
  }

  const extractedName = extractedData.NOMBRE_COMPLETO || extractedData.nombre;
  if (!extractedName || isPlaceholderName(extractedName)) {
    return false;
  }

  // 4. Comparación inteligente de nombres (tolerando alias cortos en WhatsApp)
  const cmp = comparePersonNames(currentCliente.nombre, extractedName, { allowSingleTokenPartial: true });
  return !cmp.same;
}

/**
 * Dado un array de candidatos de `clientes` y los datos de una persona,
 * devuelve el mejor cliente coincidente o null si ninguno coincide con seguridad.
 */
export function findBestClientMatch(candidates, target, { excludeClientId = null, matchByPhone = false } = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0 || !target) return null;

  const targetCpf = cleanCpfDigits(target.cpf);
  const targetPasaporte = normalizeDocCode(target.numero_pasaporte);
  const targetCarnet = normalizeDocCode(target.carnet_identidad);
  const targetRnm = normalizeDocCode(target.rnm);
  const targetEmail = (target.email || '').trim().toLowerCase();
  const targetPhone = target.telefono || '';
  const targetName = target.nombre || '';

  const filtered = candidates.filter(c => c && (excludeClientId == null || String(c.id) !== String(excludeClientId)));

  // 1. Match por CPF exacto (11 dígitos)
  if (targetCpf) {
    const cpfHit = filtered.find(c => cleanCpfDigits(c.cpf) === targetCpf);
    if (cpfHit) return cpfHit;
  }

  // 2. Match por Pasaporte, Carnet de Identidad o RNM
  for (const c of filtered) {
    const cp = c.campos_personalizados || {};
    if (targetPasaporte && normalizeDocCode(cp.numero_pasaporte || c.numero_pasaporte) === targetPasaporte) return c;
    if (targetCarnet && normalizeDocCode(cp.carnet_identidad || c.carnet_identidad) === targetCarnet) return c;
    if (targetRnm && normalizeDocCode(cp.rnm || c.rnm) === targetRnm) return c;
  }

  // 3. Match por Email exacto
  if (targetEmail) {
    const emailHit = filtered.find(c => (c.email || '').trim().toLowerCase() === targetEmail);
    if (emailHit) return emailHit;
  }

  // 4. Match por Teléfono (solo cuando no se está resolviendo un familiar que comparte WhatsApp)
  if (matchByPhone && targetPhone) {
    const phoneHit = filtered.find(c => {
      if (!arePhonesEquivalent(c.telefono, targetPhone)) return false;
      if (!targetName || isPlaceholderName(targetName) || isPlaceholderName(c.nombre)) return true;
      return comparePersonNames(c.nombre, targetName, { allowSingleTokenPartial: true }).same;
    });
    if (phoneHit) return phoneHit;
  }

  // 5. Match por Nombre normalizado / fuzzy (sin placeholders)
  if (targetName && !isPlaceholderName(targetName)) {
    let bestMatch = null;
    let bestScore = 0;

    for (const c of filtered) {
      if (isPlaceholderName(c.nombre)) continue;

      // Si ambos tienen CPF válido distinto, jamás fusionar por nombre
      const candCpf = cleanCpfDigits(c.cpf);
      if (targetCpf && candCpf && targetCpf !== candCpf) continue;

      const cmp = comparePersonNames(c.nombre, targetName, { allowSingleTokenPartial: false });
      if (cmp.same && cmp.score > bestScore) {
        bestScore = cmp.score;
        bestMatch = c;
      }
    }

    if (bestMatch) return bestMatch;
  }

  return null;
}
