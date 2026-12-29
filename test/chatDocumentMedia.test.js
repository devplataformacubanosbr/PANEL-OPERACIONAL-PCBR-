import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isChatDocumentMedia, resolveChatDocumentMime } from '../src/utils/chatDocumentMedia.js';

describe('chatDocumentMedia', () => {
  it('acepta fotos y PDF del chat', () => {
    assert.equal(isChatDocumentMedia('image/jpeg', 'file.jpeg'), true);
    assert.equal(isChatDocumentMedia('application/pdf', 'cpf.pdf'), true);
    assert.equal(isChatDocumentMedia('', 'pasaporte.PNG'), true);
  });

  it('deja afuera audios y videos', () => {
    assert.equal(isChatDocumentMedia('audio/ogg', 'nota.ogg'), false);
    assert.equal(isChatDocumentMedia('video/mp4', 'clip.mp4'), false);
    assert.equal(isChatDocumentMedia('', 'audio.ogg'), false);
  });

  it('completa el MIME cuando el chat no lo trae', () => {
    assert.equal(resolveChatDocumentMime('', 'carnet.jpeg'), 'image/jpeg');
    assert.equal(resolveChatDocumentMime('image/jpg', 'foto.jpg'), 'image/jpeg');
  });
});
