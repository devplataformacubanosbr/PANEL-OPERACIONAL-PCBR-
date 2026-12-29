/**
 * Helpers de layout para plantillas PDF planas (campos colocados a mano).
 * Coordenadas relativas 0–1, origen arriba-izquierda (como en pantalla).
 */

export const DEFAULT_TEXT_WIDTH = 0.28;
export const DEFAULT_TEXT_HEIGHT = 0.028;
export const DEFAULT_CHECKBOX_SIZE = 0.022;
export const DEFAULT_FONT_SIZE = 11;
export const MIN_FIELD_WIDTH = 0.012;
export const MIN_FIELD_HEIGHT = 0.01;

export function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

export function createFieldId() {
  return `fld_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function mappingOverrideKey(mapping, index = 0) {
  if (!mapping) return `field_${index}`;
  return mapping.id || mapping.pdfFieldName || mapping.fieldId || `field_${index}`;
}

export function isCheckboxChecked(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return false;
  return !['0', 'false', 'no', 'nao', 'não', 'off', 'unchecked'].includes(raw);
}

export function hexToRgb01(hex) {
  const raw = String(hex || '#1a1a1a').replace('#', '').trim();
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  const n = Number.parseInt(full, 16);
  if (!Number.isFinite(n)) return { r: 0.1, g: 0.1, b: 0.1 };
  return {
    r: ((n >> 16) & 255) / 255,
    g: ((n >> 8) & 255) / 255,
    b: (n & 255) / 255,
  };
}

export function wrapTextLines(text, maxWidth, measure) {
  const paragraphs = String(text ?? '').split(/\n/);
  const lines = [];
  const widthOf = typeof measure === 'function' ? measure : (s) => String(s).length;

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i += 1) {
      const next = `${current} ${words[i]}`;
      if (widthOf(next) <= maxWidth) {
        current = next;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines;
}

export function shrinkFontSizeToFit(text, maxWidth, startSize, measureAtSize, minSize = 6) {
  let size = Number(startSize) || DEFAULT_FONT_SIZE;
  const widthOf = typeof measureAtSize === 'function' ? measureAtSize : () => 0;
  while (size > minSize && widthOf(String(text ?? ''), size) > maxWidth) {
    size -= 0.5;
  }
  return Math.max(minSize, size);
}

function defaultSizeForType(type) {
  if (type === 'checkbox') {
    return { width: DEFAULT_CHECKBOX_SIZE, height: DEFAULT_CHECKBOX_SIZE };
  }
  return { width: DEFAULT_TEXT_WIDTH, height: DEFAULT_TEXT_HEIGHT };
}

export function normalizeMapping(mapping = {}, index = 0) {
  const type = mapping.type === 'checkbox' || mapping.type === 'static' ? mapping.type : 'text';
  const defaults = defaultSizeForType(type);
  const width = clamp01(mapping.width ?? defaults.width) || defaults.width;
  const height = clamp01(mapping.height ?? defaults.height) || defaults.height;
  const x = clamp01(mapping.x ?? 0.1);
  const y = clamp01(mapping.y ?? 0.1);
  const page = Number.isInteger(mapping.page) ? Math.max(0, mapping.page) : 0;
  const isCustomText = Boolean(mapping.isCustomText) || type === 'static';

  return {
    ...mapping,
    id: mapping.id || createFieldId(),
    type,
    page,
    x: Math.min(x, 1 - MIN_FIELD_WIDTH),
    y: Math.min(y, 1 - MIN_FIELD_HEIGHT),
    width: Math.min(width, 1 - Math.min(x, 1 - MIN_FIELD_WIDTH)),
    height: Math.min(height, 1 - Math.min(y, 1 - MIN_FIELD_HEIGHT)),
    fontSize: Number(mapping.fontSize) > 0 ? Number(mapping.fontSize) : DEFAULT_FONT_SIZE,
    fontFamily: mapping.fontFamily || 'Helvetica',
    align: mapping.align === 'center' || mapping.align === 'right' ? mapping.align : 'left',
    color: mapping.color || '#1a1a1a',
    multiline: Boolean(mapping.multiline),
    isCustomText,
    customValue: mapping.customValue ?? (type === 'static' ? (mapping.fieldLabel || '') : mapping.customValue),
    fieldId: mapping.fieldId || mapping.kommoFieldId || null,
    kommoFieldId: mapping.kommoFieldId || mapping.fieldId || null,
    fieldLabel: mapping.fieldLabel || mapping.pdfFieldName || `Campo ${index + 1}`,
  };
}

export function normalizeMappings(mappings) {
  if (!Array.isArray(mappings)) return [];
  return mappings.map((m, i) => normalizeMapping(m, i));
}

export function createPlacedField({ type = 'text', page = 0, x, y, width, height, fieldId = null, fieldLabel = '' } = {}) {
  const defaults = defaultSizeForType(type);
  return normalizeMapping({
    id: createFieldId(),
    type,
    page,
    x,
    y,
    width: width ?? defaults.width,
    height: height ?? defaults.height,
    fieldId,
    kommoFieldId: fieldId,
    fieldLabel: fieldLabel || (type === 'checkbox' ? 'Casilla' : type === 'static' ? 'Texto fijo' : 'Campo de texto'),
    isCustomText: type === 'static',
    customValue: type === 'static' ? (fieldLabel || '') : '',
    fontSize: DEFAULT_FONT_SIZE,
    align: type === 'checkbox' ? 'center' : 'left',
  });
}

export function clampFieldRect(rect) {
  const width = Math.max(MIN_FIELD_WIDTH, Math.min(1, Number(rect.width) || MIN_FIELD_WIDTH));
  const height = Math.max(MIN_FIELD_HEIGHT, Math.min(1, Number(rect.height) || MIN_FIELD_HEIGHT));
  const x = Math.min(1 - width, Math.max(0, Number(rect.x) || 0));
  const y = Math.min(1 - height, Math.max(0, Number(rect.y) || 0));
  return { x, y, width, height };
}
