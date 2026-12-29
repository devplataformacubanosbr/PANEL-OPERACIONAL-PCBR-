import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampFieldRect,
  createPlacedField,
  isCheckboxChecked,
  mappingOverrideKey,
  normalizeMapping,
  shrinkFontSizeToFit,
  wrapTextLines,
} from '../src/utils/templateFieldLayout.js';

describe('templateFieldLayout', () => {
  it('normalizes legacy AI mappings without page or size', () => {
    const field = normalizeMapping({ fieldId: 'nombre', x: 0.2, y: 0.3 }, 0);
    assert.equal(field.page, 0);
    assert.equal(field.type, 'text');
    assert.equal(field.fieldId, 'nombre');
    assert.ok(field.width > 0);
    assert.ok(field.height > 0);
    assert.ok(field.id);
  });

  it('keeps checkbox type and default square size', () => {
    const field = createPlacedField({ type: 'checkbox', page: 1, x: 0.4, y: 0.5 });
    assert.equal(field.type, 'checkbox');
    assert.equal(field.page, 1);
    assert.equal(field.width, field.height);
  });

  it('treats empty and negative checkbox values as unchecked', () => {
    assert.equal(isCheckboxChecked(''), false);
    assert.equal(isCheckboxChecked('não'), false);
    assert.equal(isCheckboxChecked('Sí'), true);
    assert.equal(isCheckboxChecked('X'), true);
  });

  it('wraps long text into the field width', () => {
    const lines = wrapTextLines('Nombre completo del cliente', 10, (s) => s.length);
    assert.ok(lines.length > 1);
    assert.equal(lines.join(' ').includes('Nombre'), true);
  });

  it('shrinks font size until the text fits', () => {
    const size = shrinkFontSizeToFit('ABCDEFGHIJ', 20, 12, (text, fontSize) => text.length * fontSize);
    assert.ok(size < 12);
  });

  it('clamps a field so it stays inside the page', () => {
    const rect = clampFieldRect({ x: 0.95, y: 0.97, width: 0.2, height: 0.1 });
    assert.ok(rect.x + rect.width <= 1);
    assert.ok(rect.y + rect.height <= 1);
  });

  it('prefers mapping.id as override key so repeated data fields stay independent', () => {
    assert.equal(mappingOverrideKey({ id: 'fld_1', fieldId: 'nombre' }, 0), 'fld_1');
    assert.equal(mappingOverrideKey({ pdfFieldName: 'Nome', fieldId: 'nombre' }, 2), 'Nome');
  });
});
