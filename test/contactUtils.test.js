import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isDuplicateClientPair, isSharedPhoneFamilyPair } from '../src/utils/duplicateClientRules.js';

describe('contactUtils — duplicate vs family by phone', () => {
  it('treats same phone and same name as a duplicate', () => {
    const a = { id: 1, nombre: 'MARIA LOPEZ', telefono: '+55 11 98888-7777', cpf: '' };
    const b = { id: 2, nombre: 'Maria Lopez', telefono: '11988887777', cpf: '' };
    assert.equal(isDuplicateClientPair(a, b), true);
    assert.equal(isSharedPhoneFamilyPair(a, b), false);
  });

  it('treats same phone and same CPF as a duplicate even if the name differs', () => {
    const a = { id: 1, nombre: 'MARIA LOPEZ', telefono: '11988887777', cpf: '123.456.789-09' };
    const b = { id: 2, nombre: 'MARY', telefono: '11988887777', cpf: '12345678909' };
    assert.equal(isDuplicateClientPair(a, b), true);
    assert.equal(isSharedPhoneFamilyPair(a, b), false);
  });

  it('does not treat same phone and different names as a duplicate', () => {
    const a = { id: 1, nombre: 'MARIA LOPEZ', telefono: '11988887777', cpf: '' };
    const b = { id: 2, nombre: 'PEDRO LOPEZ', telefono: '11988887777', cpf: '' };
    assert.equal(isDuplicateClientPair(a, b), false);
    assert.equal(isSharedPhoneFamilyPair(a, b), true);
  });

  it('still treats a placeholder name on the same phone as a duplicate', () => {
    const a = { id: 1, nombre: 'Sin nombre', telefono: '11988887777', cpf: '' };
    const b = { id: 2, nombre: 'MARIA LOPEZ', telefono: '11988887777', cpf: '' };
    assert.equal(isDuplicateClientPair(a, b), true);
    assert.equal(isSharedPhoneFamilyPair(a, b), false);
  });
});
