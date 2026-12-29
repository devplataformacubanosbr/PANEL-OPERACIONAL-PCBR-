import { supabase } from '../supabaseClient';
import { getDocuments, getSignedUrl } from '../services/storageService';

/**
 * Construye las opciones estándar para pdfjsLib.getDocument incluyendo CMaps y fuentes.
 */
export function buildPdfjsSourceOptions(pdfjsLib, source) {
  return {
    ...source,
    cMapUrl: `https://unpkg.com/pdfjs-dist@${pdfjsLib.version}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `https://unpkg.com/pdfjs-dist@${pdfjsLib.version}/standard_fonts/`,
  };
}

/**
 * Verifica si un ArrayBuffer contiene la cabecera %PDF en los primeros 1024 bytes.
 */
export function isPdfBuffer(buffer) {
  if (!buffer || buffer.byteLength < 5) return false;
  const slice = new Uint8Array(buffer.slice(0, Math.min(1024, buffer.byteLength)));
  const header = String.fromCharCode(...slice);
  return header.includes('%PDF');
}

/**
 * Descarga un archivo desde Supabase Storage probando ambos buckets conocidos.
 */
export async function downloadStorageBytes(storagePath, preferredBucket = 'documentos_operacionales') {
  if (!storagePath || storagePath.startsWith('http')) return null;
  const bucketsToTry = preferredBucket === 'whatsapp_media'
    ? ['whatsapp_media', 'documentos_operacionales']
    : ['documentos_operacionales', 'whatsapp_media'];

  for (const bkt of bucketsToTry) {
    const { data, error } = await supabase.storage.from(bkt).download(storagePath);
    if (!error && data) {
      return await data.arrayBuffer();
    }
  }
  return null;
}

/**
 * Calcula las dimensiones contenidas (object-fit: contain) manteniendo la relación de aspecto.
 */
export function computeContainedRect(imgW, imgH, boxX, boxY, boxW, boxH) {
  const safeImgW = imgW || 1;
  const safeImgH = imgH || 1;
  const imgAspect = safeImgW / safeImgH;
  const boxAspect = (boxW || 1) / (boxH || 1);

  let finalW = boxW;
  let finalH = boxH;
  let finalX = boxX;
  let finalY = boxY;

  if (imgAspect > boxAspect) {
    finalH = boxW / imgAspect;
    finalY = boxY + (boxH - finalH) / 2;
  } else {
    finalW = boxH * imgAspect;
    finalX = boxX + (boxW - finalW) / 2;
  }

  return { x: finalX, y: finalY, width: finalW, height: finalH };
}

/**
 * Convierte el fondo blanco/papel claro de una imagen de firma en transparente.
 */
export async function removeWhiteBackgroundFromDataUrl(dataUrl) {
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('No se pudo leer la imagen subida'));
    el.src = dataUrl;
  });

  const canvas = document.createElement('canvas');
  const maxDim = 900;
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (w > maxDim || h > maxDim) {
    const ratio = Math.min(maxDim / w, maxDim / h);
    w = Math.round(w * ratio);
    h = Math.round(h * ratio);
  }
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const brightness = (r + g + b) / 3;
    const maxDiff = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b));
    if (brightness > 225 && maxDiff < 25) {
      d[i + 3] = 0;
    } else if (brightness > 195 && maxDiff < 22) {
      d[i + 3] = Math.round(((225 - brightness) / 30) * d[i + 3]);
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/png');
}

/**
 * Descarga una imagen (dataURL, blobURL, ruta Storage o HTTP URL) evitando el bloqueo
 * de caché CORS de Chromium y normalizándola a PNG limpio mediante canvas.
 */
export async function loadSafeImageAndPngBytes(src, { rawPath = null, preferredBucket = 'documentos_operacionales' } = {}) {
  let objectUrlToRevoke = null;
  try {
    let safeSrc = src;

    const resolveViaStorage = async (pathToDownload) => {
      const storageBuf = await downloadStorageBytes(pathToDownload, preferredBucket);
      if (!storageBuf) return null;
      const blob = new Blob([storageBuf]);
      objectUrlToRevoke = URL.createObjectURL(blob);
      return objectUrlToRevoke;
    };

    if (!src) {
      if (rawPath) {
        safeSrc = await resolveViaStorage(rawPath);
      }
      if (!safeSrc) throw new Error('Ruta de imagen vacía.');
    } else if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      if (!src.startsWith('http')) {
        safeSrc = await resolveViaStorage(src);
      } else {
        let fetched = false;
        try {
          const resp = await fetch(src, { mode: 'cors', cache: 'no-cache' });
          if (resp.ok) {
            const blob = await resp.blob();
            objectUrlToRevoke = URL.createObjectURL(blob);
            safeSrc = objectUrlToRevoke;
            fetched = true;
          }
        } catch {
          // Intentar fallback a Supabase Storage si rawPath está disponible
        }

        if (!fetched && rawPath) {
          safeSrc = await resolveViaStorage(rawPath);
        }

        if (!fetched && !safeSrc?.startsWith('blob:')) {
          // Último intento directo para mostrar el código HTTP real si falla
          const resp = await fetch(src, { mode: 'cors', cache: 'no-cache' });
          if (!resp.ok) {
            throw new Error(`No se pudo descargar la imagen (HTTP ${resp.status})`);
          }
          const blob = await resp.blob();
          objectUrlToRevoke = URL.createObjectURL(blob);
          safeSrc = objectUrlToRevoke;
        }
      }
    }

    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      if (!safeSrc.startsWith('data:') && !safeSrc.startsWith('blob:')) {
        el.crossOrigin = 'anonymous';
      }
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No se pudo decodificar la imagen'));
      el.src = safeSrc;
    });

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width || 400;
    canvas.height = img.naturalHeight || img.height || 160;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const pngDataUrl = canvas.toDataURL('image/png');
    const pngBytes = Uint8Array.from(atob(pngDataUrl.split(',')[1]), c => c.charCodeAt(0));
    return { img, pngBytes, pngDataUrl };
  } finally {
    if (objectUrlToRevoke) {
      URL.revokeObjectURL(objectUrlToRevoke);
    }
  }
}

/**
 * Carga todas las firmas disponibles de un cliente:
 * 1) Documentos tipo FIRMA_DIGITAL del titular
 * 2) Fallback en clientes.campos_personalizados.firma_digital_url
 * 3) Firmas de familiares relacionados (relaciones_clientes)
 */
export async function loadClientSignatures(clientId) {
  if (!clientId) return [];

  const collected = [];
  const seenPaths = new Set();

  const addFirmaDoc = async (docItem, labelPrefix = '') => {
    if (!docItem?.url_archivo || seenPaths.has(docItem.url_archivo)) return;
    seenPaths.add(docItem.url_archivo);
    const isUuid = typeof docItem.id === 'string' && docItem.id.includes('-');
    const preferredBucket = isUuid ? 'whatsapp_media' : 'documentos_operacionales';
    try {
      const signedUrl = await getSignedUrl(docItem.url_archivo, 3600, preferredBucket);
      if (signedUrl) {
        collected.push({
          ...docItem,
          label: labelPrefix || docItem.nombre_archivo || 'Firma',
          raw_path: docItem.url_archivo,
          preferredBucket,
          url_archivo: signedUrl,
        });
      }
    } catch (err) {
      console.warn('[pdfSignatureUtils] Error resolviendo URL de firma:', docItem.nombre_archivo, err);
    }
  };

  const docs = await getDocuments(clientId);
  const titularFirmas = docs.filter(d => d.tipo_documento === 'FIRMA_DIGITAL');
  for (const f of titularFirmas) {
    await addFirmaDoc(f, 'Titular');
  }

  const { data: clientRow } = await supabase
    .from('clientes')
    .select('id, nombre, campos_personalizados')
    .eq('id', clientId)
    .maybeSingle();

  const cpFirmaPath = clientRow?.campos_personalizados?.firma_digital_url;
  if (cpFirmaPath && !seenPaths.has(cpFirmaPath)) {
    await addFirmaDoc(
      { id: `cp_${clientId}`, url_archivo: cpFirmaPath, nombre_archivo: `Firma - ${clientRow?.nombre || 'Titular'}` },
      clientRow?.nombre || 'Titular'
    );
  }

  const { data: rels } = await supabase
    .from('relaciones_clientes')
    .select('cliente_id, cliente_relacionado_id, tipo_relacion')
    .or(`cliente_id.eq.${clientId},cliente_relacionado_id.eq.${clientId}`);

  if (rels && rels.length > 0) {
    const relatedIds = [...new Set(
      rels.map(r => (String(r.cliente_id) === String(clientId) ? r.cliente_relacionado_id : r.cliente_id)).filter(Boolean)
    )].slice(0, 6);

    for (const relId of relatedIds) {
      try {
        const [relDocs, { data: relClient }] = await Promise.all([
          getDocuments(relId),
          supabase.from('clientes').select('id, nombre').eq('id', relId).maybeSingle(),
        ]);
        const relFirmas = relDocs.filter(d => d.tipo_documento === 'FIRMA_DIGITAL');
        for (const rf of relFirmas) {
          await addFirmaDoc(rf, relClient?.nombre ? `Familiar: ${relClient.nombre}` : 'Familiar');
        }
      } catch {
        // Ignorar fallos de familiares individuales
      }
    }
  }

  return collected;
}

/**
 * Envuelve una imagen (PNG/JPEG/WebP) en un PDF de 1 página para poder
 * estampar campos de texto y firmas de forma uniforme.
 */
export async function wrapImageBytesAsPdf(imageBytes) {
  const { PDFDocument } = await import('pdf-lib');
  const blob = new Blob([imageBytes]);
  const objUrl = URL.createObjectURL(blob);
  try {
    const { pngBytes, img } = await loadSafeImageAndPngBytes(objUrl);
    const pdfDoc = await PDFDocument.create();
    const embedded = await pdfDoc.embedPng(pngBytes);
    const w = img.naturalWidth || img.width || embedded.width || 595;
    const h = img.naturalHeight || img.height || embedded.height || 842;
    const page = pdfDoc.addPage([w, h]);
    page.drawImage(embedded, { x: 0, y: 0, width: w, height: h });
    return await pdfDoc.save();
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

/**
 * Estampa una lista de firmas [{ url, raw_path, preferredBucket, x, y, width, height, page }]
 * sobre los bytes de un PDF.
 * - Vía 1 (preferida): estampado vectorial PNG transparente respetando CropBox y aspect ratio.
 * - Vía 2 (fallback universal): rasterizado vía pdf.js para PDFs encriptados, XFA o con páginas rotadas.
 */
export async function stampSignaturesOnPdfBytes(pdfBytes, signatures) {
  if (!signatures || signatures.length === 0) {
    return pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
  }

  const rawBuffer = pdfBytes instanceof Uint8Array
    ? pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength)
    : pdfBytes.slice(0);

  const { PDFDocument } = await import('pdf-lib');

  // Pre-cargar todas las imágenes de firmas como PNG limpio (sin fallos CORS/formato)
  const loadedMap = new Map();
  for (const sig of signatures) {
    if (!sig?.url && !sig?.raw_path) continue;
    const key = sig.url || sig.raw_path;
    if (!loadedMap.has(key)) {
      loadedMap.set(
        key,
        await loadSafeImageAndPngBytes(sig.url, {
          rawPath: sig.raw_path,
          preferredBucket: sig.preferredBucket || 'documentos_operacionales',
        })
      );
    }
  }

  if (loadedMap.size === 0) {
    return new Uint8Array(rawBuffer);
  }

  let outBytes = null;

  // Vía 1: Estampado vectorial directo si el PDF no está encriptado ni tiene páginas rotadas
  try {
    const pdfDoc = await PDFDocument.load(rawBuffer.slice(0), { ignoreEncryption: true });
    if (!pdfDoc.isEncrypted) {
      const pages = pdfDoc.getPages();
      const hasRotatedTarget = signatures.some(sig => {
        const p = pages[sig.page || 0];
        const angle = p ? ((p.getRotation()?.angle || 0) % 360) : 0;
        return angle !== 0;
      });

      if (!hasRotatedTarget) {
        const embeddedCache = new Map();
        for (const [key, info] of loadedMap.entries()) {
          embeddedCache.set(key, await pdfDoc.embedPng(info.pngBytes));
        }

        for (const sig of signatures) {
          const key = sig.url || sig.raw_path;
          const embeddedPng = embeddedCache.get(key);
          const targetPage = pages[sig.page || 0];
          if (!embeddedPng || !targetPage) continue;

          const box = targetPage.getCropBox?.() || targetPage.getMediaBox?.() || {
            x: 0,
            y: 0,
            width: targetPage.getSize().width,
            height: targetPage.getSize().height,
          };
          const boxX = box.x || 0;
          const boxY = box.y || 0;
          const boxW = box.width;
          const boxH = box.height;

          const drawW = sig.width * boxW;
          const drawH = sig.height * boxH;
          const drawX = boxX + sig.x * boxW;
          const drawY = boxY + boxH - sig.y * boxH - drawH;

          const rect = computeContainedRect(
            embeddedPng.width,
            embeddedPng.height,
            drawX,
            drawY,
            drawW,
            drawH
          );

          targetPage.drawImage(embeddedPng, rect);
        }

        outBytes = await pdfDoc.save();
      }
    }
  } catch (directErr) {
    console.warn('[pdfSignatureUtils] Estampado directo no disponible, usando rasterizado seguro:', directErr);
  }

  // Vía 2: Fallback universal con pdf.js (PDFs encriptados, XFA o páginas rotadas)
  if (!outBytes) {
    const { pdfjsLib } = await import('./pdfjs');
    const loadingTask = pdfjsLib.getDocument(
      buildPdfjsSourceOptions(pdfjsLib, { data: new Uint8Array(rawBuffer.slice(0)) })
    );
    const srcPdf = await loadingTask.promise;
    const outDoc = await PDFDocument.create();

    let originalDocForCopy = null;
    try {
      const candidate = await PDFDocument.load(rawBuffer.slice(0), { ignoreEncryption: true });
      if (!candidate.isEncrypted) {
        originalDocForCopy = candidate;
      }
    } catch {
      originalDocForCopy = null;
    }

    for (let i = 1; i <= srcPdf.numPages; i++) {
      const pageIdx = i - 1;
      const firmasForPage = signatures.filter(f => (f.page || 0) === pageIdx);

      if (firmasForPage.length === 0 && originalDocForCopy) {
        try {
          const [copiedPage] = await outDoc.copyPages(originalDocForCopy, [pageIdx]);
          outDoc.addPage(copiedPage);
          continue;
        } catch {
          // Si falla copiar página individual, la rasterizamos debajo
        }
      }

      const page = await srcPdf.getPage(i);
      const viewport = page.getViewport({ scale: 2.2 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, canvas, viewport }).promise;

      for (const sig of firmasForPage) {
        const key = sig.url || sig.raw_path;
        const info = loadedMap.get(key);
        if (!info) continue;
        const { img: sigImg } = info;
        const rect = computeContainedRect(
          sigImg.naturalWidth || sigImg.width,
          sigImg.naturalHeight || sigImg.height,
          sig.x * canvas.width,
          sig.y * canvas.height,
          sig.width * canvas.width,
          sig.height * canvas.height
        );
        ctx.drawImage(sigImg, rect.x, rect.y, rect.width, rect.height);
      }

      const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.93);
      const jpegBytes = Uint8Array.from(atob(jpegDataUrl.split(',')[1]), c => c.charCodeAt(0));
      const embeddedImage = await outDoc.embedJpg(jpegBytes);
      const pageSize = page.getViewport({ scale: 1 });
      const outPage = outDoc.addPage([pageSize.width, pageSize.height]);
      outPage.drawImage(embeddedImage, { x: 0, y: 0, width: pageSize.width, height: pageSize.height });
    }

    outBytes = await outDoc.save();
  }

  return outBytes;
}
