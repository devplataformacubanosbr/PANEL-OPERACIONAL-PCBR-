import { arePhonesEquivalent, cleanCpfDigits, comparePersonNames, isPlaceholderName } from './personMatcher.js';

const namesCompatible = (nameA, nameB) => {
  if (isPlaceholderName(nameA) || isPlaceholderName(nameB)) return true;
  return comparePersonNames(nameA, nameB, { allowSingleTokenPartial: true }).same;
};

const sameCpf = (a, b) => {
  const cpfA = cleanCpfDigits(a?.cpf);
  const cpfB = cleanCpfDigits(b?.cpf);
  return Boolean(cpfA && cpfB && cpfA === cpfB);
};

/**
 * Duplicado real:
 * - mismo CPF, o
 * - mismo teléfono y mismo nombre, o
 * - mismo teléfono y mismo CPF.
 * El teléfono solo, con nombres distintos, no es duplicado.
 */
export const isDuplicateClientPair = (a, b) => {
  if (!a || !b || String(a.id) === String(b.id)) return false;
  if (sameCpf(a, b)) return true;
  if (!arePhonesEquivalent(a.telefono, b.telefono)) return false;
  return namesCompatible(a.nombre, b.nombre);
};

/**
 * Mismo teléfono y nombres distintos: puede ser un familiar, no una ficha para fusionar.
 */
export const isSharedPhoneFamilyPair = (a, b) => {
  if (!a || !b || String(a.id) === String(b.id)) return false;
  if (!arePhonesEquivalent(a.telefono, b.telefono)) return false;
  if (isDuplicateClientPair(a, b)) return false;
  if (isPlaceholderName(a.nombre) || isPlaceholderName(b.nombre)) return false;
  return !namesCompatible(a.nombre, b.nombre);
};
