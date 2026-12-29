import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDateDdMmYyyy,
  namePart,
  parseBirthPlace,
  sexoMatches,
  splitFullNameFallback,
  resolveColorSelectValue,
  traitMatches,
} from '../src/utils/clientFieldParts.js';

describe('clientFieldParts', () => {
  it('splits given names and surnames', () => {
    assert.equal(namePart('ALEJANDRO', 'primero'), 'ALEJANDRO');
    assert.equal(namePart('ALEJANDRO', 'segundo'), '');
    assert.equal(namePart('GONZÁLEZ AMETLLER', 'primero'), 'GONZÁLEZ');
    assert.equal(namePart('GONZÁLEZ AMETLLER', 'segundo'), 'AMETLLER');
    assert.equal(namePart('JOSE MANUEL GONZALEZ PEREZ', 'primero'), 'JOSE');
    assert.equal(namePart('SURAMIA AMETLLER SANZ', 'primero'), 'SURAMIA');
  });

  it('falls back to the last two tokens of a full name as surnames', () => {
    assert.deepEqual(splitFullNameFallback('ALEJANDRO GONZALEZ AMETLLER'), {
      nombres: 'ALEJANDRO',
      apellidos: 'GONZALEZ AMETLLER',
    });
  });

  it('matches sex values used by Cuban forms', () => {
    assert.equal(sexoMatches('MASCULINO', 'masculino'), true);
    assert.equal(sexoMatches('MASCULINO', 'femenino'), false);
    assert.equal(sexoMatches('F', 'femenino'), true);
  });

  it('matches eye, skin and hair traits', () => {
    assert.equal(traitMatches('Pardos', 'pardos'), true);
    assert.equal(traitMatches('NEGRO', 'negro'), true);
    assert.equal(traitMatches('Castaño', 'castano'), true);
    assert.equal(traitMatches('Negra', 'blanca'), false);
    assert.equal(resolveColorSelectValue('NEGRO', [
      { value: 'CLAROS', label: 'Claros', modifier: 'claros' },
      { value: 'NEGROS', label: 'Negros', modifier: 'negros' },
      { value: 'PARDOS', label: 'Pardos', modifier: 'pardos' },
    ]), 'NEGROS');
  });

  it('parses GRANMA, CUB as province and country', () => {
    assert.deepEqual(parseBirthPlace('GRANMA, CUB'), {
      pais: 'CUBA',
      provincia: 'GRANMA',
      municipio: '',
    });
  });

  it('formats ISO dates as DD/MM/YYYY', () => {
    assert.equal(formatDateDdMmYyyy('2026-07-01'), '01/07/2026');
    assert.equal(formatDateDdMmYyyy('1997-11-01'), '01/11/1997');
  });
});
