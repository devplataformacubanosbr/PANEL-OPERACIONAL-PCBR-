import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClassifiedDocumentName,
  canonicalizeDocumentType,
  describeDocumentForAssistant,
  isOcrDumpField,
  keepUsefulExtractedFields,
  resolveDocumentType,
  resolveStoredDocumentType,
  restrictExtractedDataByDocumentType,
} from '../src/utils/documentExtractionPolicy.js';

describe('documentExtractionPolicy', () => {
  it('clasifica un comprobante de pago aparte de la residencia', () => {
    assert.equal(canonicalizeDocumentType('COMPROBANTE PIX'), 'COMPROBANTE_PAGO');
    assert.equal(canonicalizeDocumentType('comprovante de pagamento'), 'COMPROBANTE_PAGO');
    assert.equal(canonicalizeDocumentType('COMPROBANTE DE RESIDENCIA'), 'COMPROBANTE_RESIDENCIA');
    assert.equal(canonicalizeDocumentType('RECIBO SISCONARE'), 'PROTOCOLO_REFUGIO');
  });

  it('usa el nombre del archivo cuando el tipo guardado es genérico', () => {
    assert.equal(resolveDocumentType('COMPROBANTE', 'pix-plataforma.pdf'), 'COMPROBANTE_PAGO');
    assert.equal(resolveDocumentType('FOTO', 'Pasaporte-color-nitido.pdf'), 'PASAPORTE');
    assert.equal(resolveStoredDocumentType({
      tipo_documento: 'COMPROBANTE',
      nombre_archivo: 'Residencia-400dpi-color.pdf',
    }), 'COMPROBANTE DE RESIDENCIA');
    assert.equal(resolveStoredDocumentType({
      tipo_documento: 'DOCUMENTO DE WHATSAPP',
      nombre_archivo: 'b50803ef-ee95-4485-aa41-736809a312fa_file.jpeg',
    }), 'DOCUMENTO DE WHATSAPP');
  });

  it('no deja pasar el CPF de un comprobante de pago incompleto', () => {
    const out = restrictExtractedDataByDocumentType({
      TIPO_DOCUMENTO: 'COMPROBANTE DE PAGO',
      CPF: '390.533.447-05',
      NOMBRE_COMPLETO: 'Ana Silva',
      DOCUMENTO_BORROSO: false,
    });
    assert.equal(out.TIPO_DOCUMENTO, 'COMPROBANTE_PAGO');
    assert.equal(out.CPF, null);
    assert.equal(out.NOMBRE_COMPLETO, null);
    assert.equal(out.DOCUMENTO_BORROSO, false);
  });

  it('bloquea el CPF si el archivo se llama como un pago aunque la IA diga otra cosa genérica', () => {
    const out = restrictExtractedDataByDocumentType({
      TIPO_DOCUMENTO: 'CPF',
      CPF: '390.533.447-05',
      NOMBRE_COMPLETO: 'Ana Silva',
    }, 'comprovante-pix-pendente.jpg');
    assert.equal(out.TIPO_DOCUMENTO, 'COMPROBANTE_PAGO');
    assert.equal(out.CPF, null);
    assert.equal(out.NOMBRE_COMPLETO, null);

    const generic = restrictExtractedDataByDocumentType({
      TIPO_DOCUMENTO: 'COMPROBANTE',
      CPF: '390.533.447-05',
      NOMBRE_COMPLETO: 'Ana Silva',
    }, 'comprovante-pix-pendente.jpg');
    assert.equal(generic.TIPO_DOCUMENTO, 'COMPROBANTE_PAGO');
    assert.equal(generic.CPF, null);
    assert.equal(generic.NOMBRE_COMPLETO, null);
  });

  it('conserva el CPF cuando el documento es la tarjeta de CPF', () => {
    const out = restrictExtractedDataByDocumentType({
      TIPO_DOCUMENTO: 'CPF',
      CPF: '390.533.447-05',
      NOMBRE_COMPLETO: 'Ana Silva',
    });
    assert.equal(out.CPF, '390.533.447-05');
    assert.equal(out.NOMBRE_COMPLETO, 'Ana Silva');
  });

  it('quita el CPF si el archivo es una cuenta de luz', () => {
    const out = restrictExtractedDataByDocumentType({
      TIPO_DOCUMENTO: 'COMPROBANTE_RESIDENCIA',
      CPF: '390.533.447-05',
      NOMBRE_COMPLETO: 'Ana Silva',
    });
    assert.equal(out.CPF, null);
    assert.equal(out.NOMBRE_COMPLETO, 'Ana Silva');
  });

  it('nombra el comprobante de pago sin usar datos de identidad', () => {
    assert.equal(
      buildClassifiedDocumentName({ TIPO_DOCUMENTO: 'COMPROBANTE_PAGO', CPF: '390.533.447-05' }, 'pago-pendiente.pdf'),
      'COMPROBANTE DE PAGO - PAGO-PENDIENTE'
    );
    const described = describeDocumentForAssistant({
      tipo_documento: 'FOTO',
      nombre_archivo: 'recibo-pix.jpeg',
      estado: 'pendiente',
    });
    assert.equal(described.tipo_documento, 'COMPROBANTE DE PAGO');
    assert.equal(described.es_comprobante_de_pago, true);
    assert.equal(described.aporta_cpf, false);
  });

  it('deja solo los datos útiles de cada documento', () => {
    const passport = keepUsefulExtractedFields({
      TIPO_DOCUMENTO: 'PASAPORTE',
      NOMBRES: 'Ana',
      APELLIDOS: 'Silva',
      NUMERO_DOCUMENTO: 'A1234567',
      MRZ_LINEA_1: 'P<CUBSILVA<<ANA',
      COLOR_DE_OJOS: 'PARDOS',
      FIRMA_BBOX: { found: true, x: 10, y: 20, width: 30, height: 10 },
    });
    assert.equal(passport.NOMBRE_COMPLETO, 'Ana Silva');
    assert.equal(passport.NUMERO_DOCUMENTO, 'A1234567');
    assert.equal(passport.MRZ_LINEA_1, undefined);
    assert.equal(passport.COLOR_DE_OJOS, undefined);
    assert.equal(passport.NOMBRES, undefined);
    assert.equal(passport.FIRMA_BBOX.found, true);

    const residence = keepUsefulExtractedFields({
      TIPO_DOCUMENTO: 'COMPROBANTE_RESIDENCIA',
      NOMBRE_COMPLETO: 'Ana Silva',
      CPF: '390.533.447-05',
      DIRECCION: { endereco: 'Rua A', numero: '10', cidade: 'Florianopolis', cep: '88000-000' },
      OCUPACION: 'AUTONOMO',
    });
    assert.equal(residence.CPF, undefined);
    assert.equal(residence.OCUPACION, undefined);
    assert.equal(residence.DIRECCION.cidade, 'Florianopolis');

    const payment = keepUsefulExtractedFields({
      TIPO_DOCUMENTO: 'COMPROBANTE_PAGO',
      CPF: '390.533.447-05',
      NOMBRE_COMPLETO: 'Ana Silva',
    });
    assert.equal(payment.CPF, undefined);
    assert.equal(payment.NOMBRE_COMPLETO, undefined);
    assert.equal(payment.TIPO_DOCUMENTO, 'COMPROBANTE_PAGO');
  });

  it('reconoce los campos basura que la extracción antigua creó sola', () => {
    assert.equal(isOcrDumpField({ identificador: 'receptor_cpf', nombre_campo: 'Receptor Cpf (COMPROBANTE_PAGO)' }), true);
    assert.equal(isOcrDumpField({ identificador: 'firma_bbox', nombre_campo: 'Firma Bbox (CERTIDAO_NASCIMENTO)' }), true);
    assert.equal(isOcrDumpField({ identificador: 'codigo_caso', nombre_campo: 'Codigo Caso (CERTIFICADO DE NACIMIENTO)' }), true);
    assert.equal(isOcrDumpField({ identificador: 'pin', nombre_campo: 'Pin' }), true);
    assert.equal(isOcrDumpField({ identificador: 'color_de_ojos', nombre_campo: 'Color de ojos' }), false);
    assert.equal(isOcrDumpField({ identificador: 'direccion', nombre_campo: 'Dirección Completa', category_name: 'Informaciones Personales' }), false);
    assert.equal(isOcrDumpField({ identificador: 'numero_pasaporte', nombre_campo: 'Pasaporte' }), false);
    assert.equal(isOcrDumpField({ identificador: 'rnm', nombre_campo: 'RNM' }), false);
    assert.equal(isOcrDumpField({ identificador: 'de_visto', nombre_campo: '# DE VISTO' }), false);
  });
});
