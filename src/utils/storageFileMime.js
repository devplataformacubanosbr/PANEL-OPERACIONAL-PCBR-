const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
const EXT_TO_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export function resolveFileMime(file) {
  const rawType = String(file?.type || '').toLowerCase().split(';')[0].trim();
  if (rawType === 'image/jpg') return 'image/jpeg';
  if (ALLOWED_TYPES.includes(rawType)) return rawType;
  const ext = String(file?.name || '').split('.').pop()?.toLowerCase();
  return EXT_TO_MIME[ext] || rawType;
}

export function isAllowedUploadMime(mime) {
  return ALLOWED_TYPES.includes(mime);
}
