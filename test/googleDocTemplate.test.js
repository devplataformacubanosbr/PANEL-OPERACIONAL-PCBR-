import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGuessedDocxMappings,
  detectDocxDelimiters,
  guessClientFieldForDocxTag,
  isGoogleDocFile,
  mergeAdjacentDocxRuns,
  parseGoogleDocId,
} from '../src/utils/googleDocTemplate.js';

describe('googleDocTemplate', () => {
  it('reads the doc id from a Google Docs URL', () => {
    assert.equal(
      parseGoogleDocId('https://docs.google.com/document/d/1gwxuC0KN-xSagqFsJCI95maQlh5ivu3rrv1rzJOHJl8/edit?usp=drivesdk'),
      '1gwxuC0KN-xSagqFsJCI95maQlh5ivu3rrv1rzJOHJl8',
    );
  });

  it('reads the doc id from a Drive shortcut JSON', () => {
    assert.equal(
      parseGoogleDocId(JSON.stringify({
        url: 'https://docs.google.com/document/d/1gwxuC0KN-xSagqFsJCI95maQlh5ivu3rrv1rzJOHJl8/edit',
        doc_id: '1gwxuC0KN-xSagqFsJCI95maQlh5ivu3rrv1rzJOHJl8',
      })),
      '1gwxuC0KN-xSagqFsJCI95maQlh5ivu3rrv1rzJOHJl8',
    );
  });

  it('rejects values that could be used for SSRF', () => {
    assert.equal(parseGoogleDocId('https://evil.example/document/d/abc'), null);
    assert.equal(parseGoogleDocId('x#@evil.com'), null);
  });

  it('detects .gdoc uploads even when the browser omits the MIME type', () => {
    assert.equal(isGoogleDocFile({ name: 'Factura Fantasma Vero SC.gdoc', type: '' }), true);
    assert.equal(isGoogleDocFile({ name: 'plantilla.docx', type: '' }), false);
  });

  it('maps Factura Fantasma tags onto client fields', () => {
    assert.equal(guessClientFieldForDocxTag('NOMBRE COMPLETO'), 'nombre');
    assert.equal(guessClientFieldForDocxTag('RUA'), 'direccion:endereco');
    assert.equal(guessClientFieldForDocxTag('BARRIO'), 'direccion:bairro');
    const mappings = buildGuessedDocxMappings(['NOMBRE COMPLETO', 'CPF', 'CEP']);
    assert.deepEqual(mappings.map((item) => item.kommoFieldId), ['nombre', 'cpf', 'direccion:cep']);
  });

  it('uses double-brace delimiters when the Google Doc export has {{tags}}', () => {
    assert.deepEqual(detectDocxDelimiters('Eu, {{nombre_completo}} nascido'), { start: '{{', end: '}}' });
    assert.deepEqual(detectDocxDelimiters('Hola {nombre}'), { start: '{', end: '}' });
  });

  it('joins split Word runs so {{tags}} stay in one text node', () => {
    const xml = '<w:r><w:t>{{NOMBRE</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t> COMPLETO}}</w:t></w:r>';
    assert.equal(
      mergeAdjacentDocxRuns(xml),
      '<w:r><w:t>{{NOMBRE COMPLETO}}</w:t></w:r>',
    );
  });

  it('does not swallow tables or drawings between a text run and a later text box', () => {
    const xml = [
      '<w:r><w:t>Cliente</w:t></w:r>',
      '<w:r><w:rPr><w:noProof/></w:rPr><w:drawing><w:txbxContent>',
      '<w:r><w:rPr><w:b/></w:rPr><w:t>RESUMO</w:t></w:r>',
      '</w:txbxContent></w:drawing></w:r>',
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Telefone</w:t></w:r></w:p></w:tc>',
      '<w:tc><w:p><w:r><w:t>Serviços</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    ].join('');

    const merged = mergeAdjacentDocxRuns(xml);
    assert.equal(merged.includes('<w:tbl>'), true);
    assert.equal(merged.includes('</w:tc>'), true);
    assert.equal(merged.includes('<w:drawing>'), true);
    assert.equal(merged.includes('Telefone'), true);
    assert.equal(merged.includes('Serviços'), true);
    assert.equal(merged.includes('ClienteRESUMO'), false);
  });
});
