import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCpfOrFilter,
  buildPhoneIlikeFilter,
  CLIENT_IDENTITY_SELECT,
  identityDocOrFilter,
  quotePostgrestValue,
} from '../src/utils/postgrestFilters.js';

describe('postgrestFilters', () => {
  it('quotes formatted CPF so PostgREST does not treat dots as syntax', () => {
    const filter = buildCpfOrFilter('123.456.789-00');
    assert.equal(filter, 'cpf.eq.12345678900,cpf.eq."123.456.789-00"');
  });

  it('builds phone patterns that also match hyphenated stored numbers', () => {
    const filter = buildPhoneIlikeFilter('+55 11 98888-7777');
    assert.match(filter, /telefono\.ilike\."%88887777%"/);
    assert.match(filter, /telefono\.ilike\."%8888-7777%"/);
  });

  it('escapes quotes inside PostgREST values', () => {
    assert.equal(quotePostgrestValue('a"b'), '"a\\"b"');
  });

  it('does not ask PostgREST for passport columns that are not on clientes', () => {
    assert.equal(CLIENT_IDENTITY_SELECT.includes('numero_pasaporte'), false);
    assert.equal(CLIENT_IDENTITY_SELECT.includes('carnet_identidad'), false);
    const filter = identityDocOrFilter({ numero_pasaporte: 'R646451', rnm: 'F551625-T' });
    assert.match(filter, /campos_personalizados->>numero_pasaporte/);
    assert.equal(/(^|,)numero_pasaporte\.ilike/.test(filter), false);
  });
});
