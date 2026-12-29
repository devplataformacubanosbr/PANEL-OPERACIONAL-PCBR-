import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedUploadMime, resolveFileMime } from '../src/utils/storageFileMime.js';

describe('storageFileMime', () => {
  it('infiere JPEG cuando el navegador no manda MIME', () => {
    const file = { name: 'pasaporte.JPG', type: '' };
    assert.equal(resolveFileMime(file), 'image/jpeg');
    assert.equal(isAllowedUploadMime(resolveFileMime(file)), true);
  });

  it('acepta PDF y rechaza HEIC', () => {
    assert.equal(isAllowedUploadMime(resolveFileMime({ name: 'cpf.pdf', type: 'application/pdf' })), true);
    assert.equal(isAllowedUploadMime(resolveFileMime({ name: 'foto.heic', type: 'image/heic' })), false);
  });
});
