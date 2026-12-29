import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePersonName,
  isPlaceholderName,
  arePhonesEquivalent,
  comparePersonNames,
  detectPersonMismatchSmart,
  findBestClientMatch,
} from '../src/utils/personMatcher.js';

describe('personMatcher — deduplication & mismatch protection', () => {
  it('normalizes accents, punctuation and whitespace', () => {
    assert.equal(normalizePersonName('  GARCÍA, José   Ángel  '), 'garcia jose angel');
  });

  it('detects placeholder/phone names so documents do not split into duplicate clients', () => {
    assert.equal(isPlaceholderName('Sin Nombre'), true);
    assert.equal(isPlaceholderName('+55 11 98765-4321'), true);
    assert.equal(isPlaceholderName('Cliente 42'), true);
    assert.equal(isPlaceholderName('Juan Perez'), false);
  });

  it('matches equivalent phone numbers across +55 / 55 / DDD formats', () => {
    assert.equal(arePhonesEquivalent('+55 11 98765-4321', '5511987654321'), true);
    assert.equal(arePhonesEquivalent('11987654321', '+5511987654321'), true);
    assert.equal(arePhonesEquivalent('+55 11 98765-4321', '+55 21 99999-1111'), false);
  });

  it('treats partial/accented/inverted names of the same person as a match', () => {
    assert.equal(comparePersonNames('JUAN PEREZ', 'JUAN CARLOS PEREZ GARCÍA').same, true);
    assert.equal(comparePersonNames('PEREZ GARCIA, JUAN CARLOS', 'JUAN CARLOS PEREZ GARCIA').same, true);
    assert.equal(comparePersonNames('J. PEREZ', 'JUAN CARLOS PEREZ').same, true);
    assert.equal(comparePersonNames('YUSLEIDY RODRIGUEZ', 'YUSLEIDIS RODRIGUES').same, true);
    assert.equal(comparePersonNames('OSMANY GONZALEZ', 'OSMANI GONZALES').same, true);
    assert.equal(comparePersonNames('Yanelis', 'YANELIS LOPEZ', { allowSingleTokenPartial: true }).same, true);
  });

  it('distinguishes genuine family members (spouses, siblings) sharing surnames', () => {
    assert.equal(comparePersonNames('MARIO PEREZ GARCIA', 'MARIA PEREZ GARCIA').same, false);
    assert.equal(comparePersonNames('JULIO LOPEZ', 'JULIA LOPEZ').same, false);
    assert.equal(comparePersonNames('LUIS MARTINEZ', 'LUISA MARTINEZ').same, false);
    assert.equal(comparePersonNames('JUAN CARLOS PEREZ', 'PEDRO CARLOS PEREZ').same, false);
  });

  it('never flags mismatch on non-identity docs, matching CPF/passport/CI, or placeholder names', () => {
    const client = {
      id: 1,
      nombre: 'Yanelis',
      cpf: '123.456.789-01',
      campos_personalizados: { numero_pasaporte: 'L302474' },
    };

    // Comprobante de residencia de un locador -> nunca crea otro cliente
    assert.equal(detectPersonMismatchSmart(client, {
      TIPO_DOCUMENTO: 'COMPROBANTE_RESIDENCIA',
      NOMBRE_COMPLETO: 'JOAO SILVA',
    }), false);

    // Mismo CPF aunque el nombre cambie
    assert.equal(detectPersonMismatchSmart(client, {
      TIPO_DOCUMENTO: 'CPF',
      NOMBRE_COMPLETO: 'YANELIS RODRIGUEZ LOPEZ',
      CPF: '12345678901',
    }), false);

    // Mismo pasaporte
    assert.equal(detectPersonMismatchSmart(client, {
      TIPO_DOCUMENTO: 'PASAPORTE',
      NOMBRE_COMPLETO: 'YANELIS RODRIGUEZ LOPEZ',
      NUMERO_DOCUMENTO: 'L302474',
    }), false);

    // Contacto placeholder
    assert.equal(detectPersonMismatchSmart({ id: 2, nombre: '+55 11 99999-8888' }, {
      TIPO_DOCUMENTO: 'PASAPORTE',
      NOMBRE_COMPLETO: 'CARLOS MENDEZ',
    }), false);

    // Familiar real con otro CPF y otro nombre
    assert.equal(detectPersonMismatchSmart(client, {
      TIPO_DOCUMENTO: 'PASAPORTE',
      NOMBRE_COMPLETO: 'PEDRO RODRIGUEZ LOPEZ',
      CPF: '99988877766',
    }), true);
  });

  it('finds existing client by CPF, passport, or fuzzy/accented name before creating duplicates', () => {
    const candidates = [
      { id: 10, nombre: 'MARÍA ELENA GARCÍA LÓPEZ', cpf: '111.222.333-44', campos_personalizados: { numero_pasaporte: 'AB123456' } },
      { id: 11, nombre: 'PEDRO GARCIA', cpf: '', campos_personalizados: {} },
    ];

    assert.equal(findBestClientMatch(candidates, { nombre: 'MARIA GARCIA LOPEZ' })?.id, 10);
    assert.equal(findBestClientMatch(candidates, { nombre: 'OTRO NOMBRE', cpf: '11122233344' })?.id, 10);
    assert.equal(findBestClientMatch(candidates, { nombre: 'OTRO NOMBRE', numero_pasaporte: 'ab123456' })?.id, 10);
    assert.equal(findBestClientMatch(candidates, { nombre: 'CARLOS GARCIA' }), null);
  });

  it('reuses the same phone only when the name belongs to the same person', () => {
    const candidates = [
      { id: 20, nombre: 'ANA PEREZ', telefono: '+55 11 98888-7777', cpf: '' },
      { id: 21, nombre: 'LUIS PEREZ', telefono: '11988887777', cpf: '' },
    ];
    assert.equal(findBestClientMatch(candidates, { nombre: 'ANA PEREZ LOPEZ', telefono: '5511988887777' }, { matchByPhone: true })?.id, 20);
    assert.equal(findBestClientMatch(candidates, { nombre: 'CARLA SUAREZ', telefono: '11988887777' }, { matchByPhone: true }), null);
  });
});
