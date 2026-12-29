import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { flattenChatMarkdown } from '../src/utils/chatMarkdownFormat.js';

describe('chatMarkdown', () => {
  it('convierte una tabla en una lista', () => {
    const flat = flattenChatMarkdown('| Documento | Estado |\n| --- | --- |\n| pasaporte.pdf | pendiente |');
    assert.equal(flat.includes('|'), false);
    assert.match(flat, /pasaporte\.pdf · pendiente/);
  });

  it('deja el texto normal igual', () => {
    assert.equal(flattenChatMarkdown('Tiene **2** documentos.'), 'Tiene **2** documentos.');
  });
});
