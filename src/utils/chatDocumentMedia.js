const AUDIO_OR_VIDEO_EXT = /\.(ogg|mp3|mp4|opus|webm|mov|m4a)$/i;
const DOCUMENT_EXT = /\.(pdf|jpe?g|png|webp|gif)$/i;

export function isChatDocumentMedia(mediaType, mediaName, mediaUrl = '') {
  const type = String(mediaType || '').toLowerCase().split(';')[0].trim();
  const label = `${mediaName || ''} ${String(mediaUrl || '').split('?')[0]}`.trim();
  if (type.startsWith('audio/') || type.startsWith('video/')) return false;
  if (AUDIO_OR_VIDEO_EXT.test(label) && !type.startsWith('image/') && type !== 'application/pdf') return false;
  if (type.startsWith('image/') || type === 'application/pdf') return true;
  return DOCUMENT_EXT.test(label);
}

export function resolveChatDocumentMime(mediaType, mediaName, mediaUrl = '') {
  const type = String(mediaType || '').toLowerCase().split(';')[0].trim();
  if (type.startsWith('image/') || type === 'application/pdf') return type === 'image/jpg' ? 'image/jpeg' : type;
  const label = `${mediaName || ''} ${String(mediaUrl || '').split('?')[0]}`.trim().toLowerCase();
  if (label.includes('.pdf')) return 'application/pdf';
  if (label.includes('.png')) return 'image/png';
  if (label.includes('.webp')) return 'image/webp';
  if (label.includes('.gif')) return 'image/gif';
  if (label.includes('.jpg') || label.includes('.jpeg')) return 'image/jpeg';
  return type || 'application/octet-stream';
}
