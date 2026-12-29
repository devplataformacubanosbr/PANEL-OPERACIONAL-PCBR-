import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildQuestionsFromMappings,
  inferQuestionFromFieldId,
  normalizeMappedFieldId,
  readPublicFormToken,
  toIsoDateValue,
  toSlashDateValue,
} from '../src/utils/formAnswerMapping.js';

describe('formAnswerMapping', () => {
  it('collapses template modifiers into fillable client fields', () => {
    assert.equal(normalizeMappedFieldId('nombres:primero'), 'nombres');
    assert.equal(normalizeMappedFieldId('nombre_padre:primero'), 'nombre_padre');
    assert.equal(normalizeMappedFieldId('fecha_nacimiento:dia'), 'fecha_nacimiento');
    assert.equal(normalizeMappedFieldId('color_de_ojos:pardos'), 'color_de_ojos');
    assert.equal(normalizeMappedFieldId('sexo:femenino'), 'sexo');
    assert.equal(normalizeMappedFieldId('fecha_hoy:anio'), null);
    assert.equal(normalizeMappedFieldId('custom:folio_extra'), 'custom:folio_extra');
  });

  it('builds unique questions from passport-style mappings', () => {
    const questions = buildQuestionsFromMappings([
      { kommoFieldId: 'nombres:primero' },
      { kommoFieldId: 'nombres:segundo' },
      { kommoFieldId: 'color_de_ojos:pardos' },
      { kommoFieldId: 'color_de_ojos:negros' },
      { kommoFieldId: 'fecha_hoy:dia' },
      { isCustomText: true, fieldLabel: 'Firma' },
      { kommoFieldId: 'numero_pasaporte' },
    ]);

    assert.deepEqual(questions.map((q) => q.destino), [
      'nombres',
      'color_de_ojos',
      'numero_pasaporte',
    ]);
    assert.equal(questions[1].tipo, 'select');
    assert.ok(questions[1].opciones.includes('PARDOS'));
  });

  it('infers date and select widgets for known fields', () => {
    assert.equal(inferQuestionFromFieldId('fecha_nacimiento').tipo, 'date');
    assert.equal(inferQuestionFromFieldId('sexo').tipo, 'select');
    assert.equal(inferQuestionFromFieldId('email').tipo, 'email');
  });

  it('converts dates between ISO inputs and stored slash dates', () => {
    assert.equal(toIsoDateValue('29/12/2026'), '2026-12-29');
    assert.equal(toSlashDateValue('2026-12-29'), '29/12/2026');
  });

  it('reads the public form token from query or hash', () => {
    assert.equal(readPublicFormToken({ search: '?formulario=abc123', hash: '' }), 'abc123');
    assert.equal(readPublicFormToken({ search: '', hash: '#formulario/xyz789' }), 'xyz789');
    assert.equal(readPublicFormToken({ search: '', hash: '#clients' }), null);
  });
});

