import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hasCoreDocumentData,
  normalizeExtractedDocumentData,
  mergeExtractedDocumentData,
  sanitizeClienteForAi,
} from '../src/utils/aiExtractionNormalize.js';

describe('aiExtractionNormalize', () => {
  it('descarta CPF con dígitos verificadores inválidos', () => {
    const out = normalizeExtractedDocumentData({ CPF: '111.111.111-11', NOMBRE_COMPLETO: 'ana silva' });
    assert.equal(out.CPF, null);
    assert.equal(out.NOMBRE_COMPLETO, 'Ana Silva');
  });

  it('acepta CPF válido y fechas imposibles quedan en null', () => {
    const out = normalizeExtractedDocumentData({
      CPF: '39053344705',
      FECHA_NACIMIENTO: '31/02/1990',
      FECHA_VENCIMIENTO_PASAPORTE: '2028-05-09',
    });
    assert.equal(out.CPF, '390.533.447-05');
    assert.equal(out.FECHA_NACIMIENTO, null);
    assert.equal(out.FECHA_VENCIMIENTO_PASAPORTE, '09/05/2028');
  });

  it('exige carnet cubano de 11 dígitos y normaliza sexo al valor de ficha', () => {
    const bad = normalizeExtractedDocumentData({ CARNET_IDENTIDAD: '123', SEXO: 'F' });
    const good = normalizeExtractedDocumentData({ CARNET_IDENTIDAD: '90010112345', SEXO: 'masculino' });
    assert.equal(bad.CARNET_IDENTIDAD, null);
    assert.equal(bad.SEXO, 'Feminino');
    assert.equal(good.CARNET_IDENTIDAD, '90010112345');
    assert.equal(good.SEXO, 'Masculino');
  });

  it('detecta datos mínimos y completa huecos desde otra página', () => {
    assert.equal(hasCoreDocumentData({ TIPO_DOCUMENTO: 'OTRO' }), false);
    assert.equal(hasCoreDocumentData({ CPF: '390.533.447-05' }), true);
    const merged = mergeExtractedDocumentData(
      { TIPO_DOCUMENTO: 'PASAPORTE', NOMBRE_COMPLETO: null },
      { NOMBRE_COMPLETO: 'Luis Perez', NUMERO_DOCUMENTO: 'A123456' }
    );
    assert.equal(merged.NOMBRE_COMPLETO, 'Luis Perez');
    assert.equal(merged.NUMERO_DOCUMENTO, 'A123456');
  });

  it('quita credenciales del portal antes de mandar la ficha a la IA', () => {
    const safe = sanitizeClienteForAi({ id: 7, nombre: 'Ana', clave_acceso: 'secreto', numero_cliente: 'PCBR-1' });
    assert.equal(safe.clave_acceso, undefined);
    assert.equal(safe.numero_cliente, undefined);
    assert.equal(safe.nombre, 'Ana');
  });

  it('no manda a la IA los restos de OCR guardados en la ficha', () => {
    const safe = sanitizeClienteForAi({
      id: 7,
      nombre: 'Ana',
      campos_personalizados: {
        rnm: 'V123',
        receptor_cpf: '000',
        pin: '1234',
        profesion: 'tecnico',
      },
    });
    assert.equal(safe.campos_personalizados.rnm, 'V123');
    assert.equal(safe.campos_personalizados.profesion, 'tecnico');
    assert.equal(safe.campos_personalizados.receptor_cpf, undefined);
    assert.equal(safe.campos_personalizados.pin, undefined);
  });
});
