import React, { useState, useRef, useCallback, useEffect } from 'react';
import ReactCrop, { centerCrop, makeAspectCrop } from 'react-image-crop';
import 'react-image-crop/dist/ReactCrop.css';
import { X, Check, RefreshCw, Crop, PenTool, Upload, Trash2, ChevronLeft, ChevronRight } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../supabaseClient';
import { getDocuments, getSignedUrl, uploadDocument } from '../services/storageService';

function centerAspectCrop(mediaWidth, mediaHeight, aspect) {
  return centerCrop(
    makeAspectCrop(
      {
        unit: '%',
        width: 90,
      },
      aspect,
      mediaWidth,
      mediaHeight,
    ),
    mediaWidth,
    mediaHeight,
  );
}

/**
 * Descarga una imagen (dataURL o HTTP URL) evitando el bloqueo de caché CORS de Chromium
 * cuando la misma URL se mostró antes en un <img> sin crossOrigin.
 */
async function loadSafeImageAndPngBytes(src) {
  let objectUrlToRevoke = null;
  try {
    let safeSrc = src;
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      const resp = await fetch(src, { mode: 'cors', cache: 'no-cache' });
      if (!resp.ok) {
        throw new Error(`No se pudo descargar la imagen de la firma (HTTP ${resp.status})`);
      }
      const blob = await resp.blob();
      objectUrlToRevoke = URL.createObjectURL(blob);
      safeSrc = objectUrlToRevoke;
    }

    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      if (!safeSrc.startsWith('data:') && !safeSrc.startsWith('blob:')) {
        el.crossOrigin = 'anonymous';
      }
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No se pudo decodificar la imagen de la firma'));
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
 * Convierte el fondo blanco/papel claro de una firma subida en transparente.
 */
async function removeWhiteBackgroundFromDataUrl(dataUrl) {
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
    // Si es casi blanco / gris muy claro sin saturación, hacerlo transparente
    if (brightness > 225 && maxDiff < 25) {
      d[i + 3] = 0;
    } else if (brightness > 195 && maxDiff < 22) {
      d[i + 3] = Math.round(((225 - brightness) / 30) * d[i + 3]);
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/png');
}

const DEFAULT_SIG_WIDTH = 0.28;
const DEFAULT_SIG_HEIGHT = 0.10;
const MIN_DRAG = 0.02;

export default function ImageCropperModal({
  isOpen,
  imageUrl,
  storagePath = null,
  preferredBucket = 'documentos_operacionales',
  initialDocName,
  clientId,
  isPdf = false,
  onClose,
  onCropComplete,
}) {
  const [activeTab, setActiveTab] = useState('crop'); // 'crop' | 'firma'

  const [crop, setCrop] = useState();
  const [completedCrop, setCompletedCrop] = useState(null);
  const imgRef = useRef(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [customName, setCustomName] = useState('');

  // ── Firma ──────────────────────────────────────────────────────────────────
  const [signatures, setSignatures] = useState([]);
  const [loadingSignatures, setLoadingSignatures] = useState(false);
  const [selectedSignature, setSelectedSignature] = useState(null);
  const [placedFirmas, setPlacedFirmas] = useState([]);
  const [activePlacedId, setActivePlacedId] = useState(null);
  const [dragRect, setDragRect] = useState(null);

  // Interacción sobre el contenedor exacto de la página/imagen
  const interactionRef = useRef(null); // { mode: 'place' | 'move' | 'resize', ... }
  const pageOverlayRef = useRef(null);
  const firmaImgRef = useRef(null);
  const uploadSigInputRef = useRef(null);

  // Pad para dibujar firma en vivo
  const [isDrawPadOpen, setIsDrawPadOpen] = useState(false);
  const [saveNewSigToClient, setSaveNewSigToClient] = useState(true);
  const drawCanvasRef = useRef(null);
  const isDrawingStrokeRef = useRef(false);
  const hasDrawnStrokeRef = useRef(false);

  // ── PDF: soporte para múltiples páginas sin bucles de useEffect ────────────
  const [pdfPageDataUrl, setPdfPageDataUrl] = useState(null);
  const [pdfErrorMsg, setPdfErrorMsg] = useState(null);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [activePage, setActivePage] = useState(0); // 0-indexed
  const [totalPages, setTotalPages] = useState(1);
  const pdfPageImagesRef = useRef({});
  const pdfBytesRef = useRef(null);

  // Reiniciar estado únicamente cuando se abre el modal
  useEffect(() => {
    if (isOpen) {
      setCustomName(initialDocName || 'Documento');
      setActiveTab(isPdf ? 'firma' : 'crop');
      setPlacedFirmas([]);
      setActivePlacedId(null);
      setSelectedSignature(null);
      setDragRect(null);
      setPdfPageDataUrl(null);
      setPdfErrorMsg(null);
      setActivePage(0);
      setTotalPages(1);
      setIsDrawPadOpen(false);
      pdfPageImagesRef.current = {};
      pdfBytesRef.current = null;
    }
  }, [isOpen, initialDocName, isPdf]);

  // Renderizar una página específica del PDF usando caché en useRef (identidad estable)
  const loadPdfPage = useCallback(async (pageIdx, explicitBuffer = null) => {
    const buffer = explicitBuffer || pdfBytesRef.current;
    if (!buffer) return;

    if (pdfPageImagesRef.current[pageIdx]) {
      setPdfPageDataUrl(pdfPageImagesRef.current[pageIdx]);
      setPdfErrorMsg(null);
      return;
    }

    setLoadingPdf(true);
    setPdfErrorMsg(null);
    try {
      const { pdfjsLib } = await import('../utils/pdfjs');
      const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(buffer.slice(0)),
      });
      const pdf = await loadingTask.promise;
      setTotalPages(pdf.numPages);

      const targetPageNum = Math.min(Math.max(1, pageIdx + 1), pdf.numPages);
      const page = await pdf.getPage(targetPageNum);
      const viewport = page.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, canvas, viewport }).promise;

      const dataUrl = canvas.toDataURL('image/png');
      pdfPageImagesRef.current[pageIdx] = dataUrl;
      setPdfPageDataUrl(dataUrl);
    } catch (err) {
      console.error('Error rasterizando página del PDF:', err);
      setPdfErrorMsg(err?.message || 'Error al procesar las páginas del PDF.');
    } finally {
      setLoadingPdf(false);
    }
  }, []);

  // Descargar los bytes del PDF una sola vez al abrir (con fallback a Storage si la URL caducó)
  const fetchPdfBytes = useCallback(async () => {
    let arrayBuffer = null;

    // 1. Intentar desde imageUrl si está presente
    if (imageUrl) {
      try {
        const res = await fetch(imageUrl);
        if (res.ok) {
          const buf = await res.arrayBuffer();
          const header = new Uint8Array(buf.slice(0, 5));
          const magic = String.fromCharCode(...header);
          if (magic.startsWith('%PDF')) {
            arrayBuffer = buf;
          }
        }
      } catch (fetchErr) {
        console.warn('[ImageCropperModal] Falló fetch directo de imageUrl, probando Storage:', fetchErr);
      }
    }

    // 2. Fallback: regenerar URL firmada o descargar directo desde Supabase Storage
    if (!arrayBuffer && storagePath && !storagePath.startsWith('http')) {
      const bucketsToTry = preferredBucket === 'whatsapp_media'
        ? ['whatsapp_media', 'documentos_operacionales']
        : ['documentos_operacionales', 'whatsapp_media'];

      for (const bkt of bucketsToTry) {
        const { data: blobData, error: dlErr } = await supabase.storage.from(bkt).download(storagePath);
        if (!dlErr && blobData) {
          arrayBuffer = await blobData.arrayBuffer();
          break;
        }
      }

      if (!arrayBuffer) {
        const freshUrl = await getSignedUrl(storagePath, 3600, preferredBucket);
        if (freshUrl) {
          const res = await fetch(freshUrl);
          if (!res.ok) throw new Error(`HTTP ${res.status} al descargar PDF`);
          arrayBuffer = await res.arrayBuffer();
        }
      }
    }

    if (!arrayBuffer) {
      throw new Error('No se pudo descargar el archivo PDF desde el almacenamiento.');
    }

    return arrayBuffer;
  }, [imageUrl, storagePath, preferredBucket]);

  useEffect(() => {
    if (!isOpen || !isPdf || (!imageUrl && !storagePath)) return;
    let cancelled = false;

    (async () => {
      try {
        setLoadingPdf(true);
        setPdfErrorMsg(null);
        const arrayBuffer = await fetchPdfBytes();
        if (cancelled) return;
        pdfBytesRef.current = arrayBuffer;
        await loadPdfPage(0, arrayBuffer);
      } catch (err) {
        console.error('Error cargando PDF:', err);
        if (!cancelled) {
          setPdfErrorMsg(err?.message || 'No se pudo abrir el PDF.');
          setLoadingPdf(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen, isPdf, imageUrl, storagePath, fetchPdfBytes, loadPdfPage]);

  const handlePageChange = async (newPageIdx) => {
    if (newPageIdx < 0 || newPageIdx >= totalPages) return;
    setActivePage(newPageIdx);
    setActivePlacedId(null);
    await loadPdfPage(newPageIdx);
  };

  // Cargar firmas del cliente + fallback a campos_personalizados + familiares relacionados
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    const loadAllSignatures = async () => {
      if (!clientId) {
        setSignatures([]);
        return;
      }
      setLoadingSignatures(true);
      try {
        const collected = [];
        const seenPaths = new Set();

        const addFirmaDoc = async (docItem, labelPrefix = '') => {
          if (!docItem?.url_archivo || seenPaths.has(docItem.url_archivo)) return;
          seenPaths.add(docItem.url_archivo);
          try {
            const signedUrl = await getSignedUrl(docItem.url_archivo);
            if (signedUrl) {
              collected.push({
                ...docItem,
                label: labelPrefix || docItem.nombre_archivo || 'Firma',
                raw_path: docItem.url_archivo,
                url_archivo: signedUrl,
              });
            }
          } catch (err) {
            console.warn('Error resolviendo URL de firma:', docItem.nombre_archivo, err);
          }
        };

        // 1. Documentos FIRMA_DIGITAL del cliente titular
        const docs = await getDocuments(clientId);
        const titularFirmas = docs.filter(d => d.tipo_documento === 'FIRMA_DIGITAL');
        for (const f of titularFirmas) {
          await addFirmaDoc(f, 'Titular');
        }

        // 2. Fallback: firma_digital_url en campos_personalizados del cliente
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

        // 3. Firmas de familiares relacionados (útil cuando padres firman por menores)
        const { data: rels } = await supabase
          .from('relaciones_clientes')
          .select('cliente_id_1, cliente_id_2, tipo_relacion')
          .or(`cliente_id_1.eq.${clientId},cliente_id_2.eq.${clientId}`);

        if (rels && rels.length > 0) {
          const relatedIds = [...new Set(
            rels.map(r => (String(r.cliente_id_1) === String(clientId) ? r.cliente_id_2 : r.cliente_id_1)).filter(Boolean)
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

        if (!cancelled) {
          setSignatures(collected);
          if (collected.length > 0) {
            setSelectedSignature(prev => prev || collected[0]);
          }
        }
      } catch (err) {
        console.error('Error cargando firmas:', err);
      } finally {
        if (!cancelled) setLoadingSignatures(false);
      }
    };

    loadAllSignatures();
    return () => {
      cancelled = true;
    };
  }, [isOpen, clientId]);

  // Subir una imagen de firma desde el equipo
  const handleUploadSignatureFile = async (e) => {
    const file = e.target.files?.[0];
    if (e.target) e.target.value = '';
    if (!file) return;

    const toastId = toast.loading('Preparando firma...');
    try {
      const rawDataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('No se pudo leer el archivo'));
        reader.readAsDataURL(file);
      });

      const cleanPngDataUrl = await removeWhiteBackgroundFromDataUrl(rawDataUrl);

      let finalUrl = cleanPngDataUrl;
      if (saveNewSigToClient && clientId) {
        try {
          const res = await fetch(cleanPngDataUrl);
          const blob = await res.blob();
          const sigFile = new File([blob], `firma_${Date.now()}.png`, { type: 'image/png' });
          const upRes = await uploadDocument(sigFile, clientId, `Firma Digital - ${file.name}`, 'FIRMA_DIGITAL');
          if (!upRes.error && upRes.data?.url_archivo) {
            const signed = await getSignedUrl(upRes.data.url_archivo);
            if (signed) finalUrl = signed;
          }
        } catch (saveErr) {
          console.warn('No se pudo persistir la firma en documentos del cliente, se usará en memoria:', saveErr);
        }
      }

      const newSig = {
        id: `local_${Date.now()}`,
        label: 'Firma subida',
        nombre_archivo: file.name,
        url_archivo: cleanPngDataUrl,
        persisted_url: finalUrl,
      };
      setSignatures(prev => [newSig, ...prev]);
      setSelectedSignature(newSig);
      toast.success('Firma lista: hacé clic o arrastrá sobre el documento para colocarla.', { id: toastId });
    } catch (err) {
      console.error(err);
      toast.error('No se pudo procesar la imagen de firma: ' + err.message, { id: toastId });
    }
  };

  // Pad de dibujo de firma con mouse o pantalla táctil
  const getDrawCoords = (e, canvas) => {
    const rect = canvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const startDrawStroke = (e) => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    e.preventDefault();
    const ctx = canvas.getContext('2d');
    const { x, y } = getDrawCoords(e, canvas);
    ctx.strokeStyle = '#0a1f44';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    isDrawingStrokeRef.current = true;
    hasDrawnStrokeRef.current = true;
  };

  const moveDrawStroke = (e) => {
    if (!isDrawingStrokeRef.current) return;
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    e.preventDefault();
    const ctx = canvas.getContext('2d');
    const { x, y } = getDrawCoords(e, canvas);
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const endDrawStroke = () => {
    isDrawingStrokeRef.current = false;
  };

  const clearDrawCanvas = () => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    hasDrawnStrokeRef.current = false;
  };

  const confirmDrawnSignature = async () => {
    const canvas = drawCanvasRef.current;
    if (!canvas || !hasDrawnStrokeRef.current) {
      toast.error('Dibujá primero una firma en el recuadro.');
      return;
    }

    const dataUrl = canvas.toDataURL('image/png');
    if (saveNewSigToClient && clientId) {
      try {
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        const sigFile = new File([blob], `firma_dibujada_${Date.now()}.png`, { type: 'image/png' });
        await uploadDocument(sigFile, clientId, 'Firma Digital Dibujada', 'FIRMA_DIGITAL');
      } catch (err) {
        console.warn('No se pudo guardar la firma dibujada en documentos:', err);
      }
    }

    const newSig = {
      id: `drawn_${Date.now()}`,
      label: 'Firma dibujada',
      nombre_archivo: 'Firma dibujada',
      url_archivo: dataUrl,
    };
    setSignatures(prev => [newSig, ...prev]);
    setSelectedSignature(newSig);
    setIsDrawPadOpen(false);
    hasDrawnStrokeRef.current = false;
    toast.success('Firma seleccionada: hacé clic o arrastrá sobre el PDF para colocarla.');
  };

  const onImageLoad = useCallback((e) => {
    const { width, height } = e.currentTarget;
    setCrop(centerAspectCrop(width, height, 1));
  }, []);

  const handleSave = async () => {
    if (!completedCrop || !imgRef.current) {
      onClose();
      return;
    }

    setIsProcessing(true);
    try {
      const image = imgRef.current;
      const canvas = document.createElement('canvas');
      const scaleX = image.naturalWidth / image.width;
      const scaleY = image.naturalHeight / image.height;
      const ctx = canvas.getContext('2d');
      const pixelRatio = window.devicePixelRatio || 1;

      canvas.width = Math.floor(completedCrop.width * scaleX * pixelRatio);
      canvas.height = Math.floor(completedCrop.height * scaleY * pixelRatio);

      ctx.scale(pixelRatio, pixelRatio);
      ctx.imageSmoothingQuality = 'high';

      const cropX = completedCrop.x * scaleX;
      const cropY = completedCrop.y * scaleY;

      ctx.drawImage(
        image,
        cropX,
        cropY,
        completedCrop.width * scaleX,
        completedCrop.height * scaleY,
        0,
        0,
        completedCrop.width * scaleX,
        completedCrop.height * scaleY,
      );

      canvas.toBlob((blob) => {
        if (!blob) {
          toast.error('No se pudo generar el recorte.');
          setIsProcessing(false);
          return;
        }
        const file = new File([blob], 'recortado.jpg', { type: 'image/jpeg' });
        onCropComplete(file, customName);
        setIsProcessing(false);
      }, 'image/jpeg', 0.95);
    } catch (err) {
      console.error('Error recortando imagen:', err);
      toast.error('Error al recortar la imagen: ' + err.message);
      setIsProcessing(false);
    }
  };

  // Coordenadas normalizadas [0..1] relativas EXACTAMENTE a la hoja/imagen renderizada
  const relativeFirmaPoint = (e) => {
    const container = pageOverlayRef.current;
    if (!container) return { x: 0.5, y: 0.5 };
    const rect = container.getBoundingClientRect();
    const rawX = (e.clientX - rect.left) / (rect.width || 1);
    const rawY = (e.clientY - rect.top) / (rect.height || 1);
    return {
      x: Math.min(1, Math.max(0, rawX)),
      y: Math.min(1, Math.max(0, rawY)),
    };
  };

  const handleOverlayMouseDown = (e) => {
    if (e.button !== 0) return;
    if (!selectedSignature) {
      setActivePlacedId(null);
      return;
    }
    e.preventDefault();
    const { x, y } = relativeFirmaPoint(e);
    interactionRef.current = { mode: 'place', startX: x, startY: y };
    setDragRect({ startX: x, startY: y, x, y, width: 0, height: 0 });
  };

  const startMovePlacedFirma = (e, firma) => {
    e.stopPropagation();
    e.preventDefault();
    setActivePlacedId(firma.id);
    const { x, y } = relativeFirmaPoint(e);
    interactionRef.current = {
      mode: 'move',
      id: firma.id,
      offsetX: x - firma.x,
      offsetY: y - firma.y,
    };
  };

  const startResizePlacedFirma = (e, firma) => {
    e.stopPropagation();
    e.preventDefault();
    setActivePlacedId(firma.id);
    const { x, y } = relativeFirmaPoint(e);
    interactionRef.current = {
      mode: 'resize',
      id: firma.id,
      startX: x,
      startY: y,
      origW: firma.width,
      origH: firma.height,
      origX: firma.x,
      origY: firma.y,
    };
  };

  const removePlacedFirma = (e, id) => {
    e.stopPropagation();
    e.preventDefault();
    setPlacedFirmas(prev => prev.filter(f => f.id !== id));
    if (activePlacedId === id) setActivePlacedId(null);
  };

  const handleOverlayMouseMove = (e) => {
    const current = interactionRef.current;
    if (!current) return;

    const { x, y } = relativeFirmaPoint(e);

    if (current.mode === 'place') {
      setDragRect(prev => {
        if (!prev) return prev;
        return {
          ...prev,
          x: Math.min(prev.startX, x),
          y: Math.min(prev.startY, y),
          width: Math.abs(x - prev.startX),
          height: Math.abs(y - prev.startY),
        };
      });
    } else if (current.mode === 'move') {
      setPlacedFirmas(prev => prev.map(f => {
        if (f.id !== current.id) return f;
        const nextX = Math.min(1 - f.width, Math.max(0, x - current.offsetX));
        const nextY = Math.min(1 - f.height, Math.max(0, y - current.offsetY));
        return { ...f, x: nextX, y: nextY };
      }));
    } else if (current.mode === 'resize') {
      setPlacedFirmas(prev => prev.map(f => {
        if (f.id !== current.id) return f;
        const nextW = Math.min(1 - current.origX, Math.max(0.05, current.origW + (x - current.startX)));
        const nextH = Math.min(1 - current.origY, Math.max(0.03, current.origH + (y - current.startY)));
        return { ...f, width: nextW, height: nextH };
      }));
    }
  };

  const finishOverlayInteraction = () => {
    const current = interactionRef.current;
    interactionRef.current = null;

    if (!current) return;

    if (current.mode === 'place' && dragRect && selectedSignature) {
      let { x, y, width, height, startX, startY } = dragRect;
      if (width < MIN_DRAG && height < MIN_DRAG) {
        width = DEFAULT_SIG_WIDTH;
        height = DEFAULT_SIG_HEIGHT;
        x = Math.min(1 - width, Math.max(0, startX - width / 2));
        y = Math.min(1 - height, Math.max(0, startY - height / 2));
      }

      const newId = Date.now() + Math.random();
      setPlacedFirmas(prev => [
        ...prev,
        {
          id: newId,
          url: selectedSignature.url_archivo,
          x,
          y,
          width,
          height,
          page: activePage,
        },
      ]);
      setActivePlacedId(newId);
      // Deseleccionar plantilla activa tras estampar para permitir arrastrar/ajustar la firma recién puesta
      setSelectedSignature(null);
    }

    setDragRect(null);
  };

  const handleSaveFirmaPdf = async () => {
    if (!pdfBytesRef.current || placedFirmas.length === 0) {
      toast.error('Colocá al menos una firma sobre el PDF antes de guardar.');
      return;
    }

    setIsProcessing(true);
    try {
      const { PDFDocument } = await import('pdf-lib');

      // Pre-cargar y normalizar a PNG todas las imágenes de firmas usadas (sin fallo CORS de caché)
      const uniqueUrls = [...new Set(placedFirmas.map(f => f.url))];
      const loadedMap = new Map();
      for (const u of uniqueUrls) {
        loadedMap.set(u, await loadSafeImageAndPngBytes(u));
      }

      let outBytes = null;

      // Vía 1 (preferida): estampar PNG vectorial transparente directo sobre el PDF original
      try {
        const pdfDoc = await PDFDocument.load(pdfBytesRef.current.slice(0), {
          ignoreEncryption: true,
        });
        const pages = pdfDoc.getPages();

        // Si alguna página firmada tiene rotación distinta de 0, usar vía 2 (rasterizado visual exacto)
        const hasRotatedTarget = placedFirmas.some(f => {
          const p = pages[f.page || 0];
          const angle = p ? (p.getRotation()?.angle || 0) % 360 : 0;
          return angle !== 0;
        });

        if (!hasRotatedTarget) {
          const embeddedCache = new Map();
          for (const [u, info] of loadedMap.entries()) {
            embeddedCache.set(u, await pdfDoc.embedPng(info.pngBytes));
          }

          for (const firma of placedFirmas) {
            const targetPage = pages[firma.page || 0];
            if (!targetPage) continue;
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

            const drawW = firma.width * boxW;
            const drawH = firma.height * boxH;
            const drawX = boxX + firma.x * boxW;
            const drawY = boxY + boxH - firma.y * boxH - drawH;

            const embeddedPng = embeddedCache.get(firma.url);
            // Mantener proporción original de la firma centrada dentro del rectángulo elegido
            const imgAspect = embeddedPng.width / (embeddedPng.height || 1);
            const boxAspect = drawW / (drawH || 1);
            let finalW = drawW;
            let finalH = drawH;
            let finalX = drawX;
            let finalY = drawY;
            if (imgAspect > boxAspect) {
              finalH = drawW / imgAspect;
              finalY = drawY + (drawH - finalH) / 2;
            } else {
              finalW = drawH * imgAspect;
              finalX = drawX + (drawW - finalW) / 2;
            }

            targetPage.drawImage(embeddedPng, {
              x: finalX,
              y: finalY,
              width: finalW,
              height: finalH,
            });
          }

          outBytes = await pdfDoc.save();
        }
      } catch (directErr) {
        console.warn('[ImageCropperModal] Estampado directo en PDF protegido no disponible, usando rasterizado seguro:', directErr);
      }

      // Vía 2 (fallback universal para PDFs con encriptación estricta, XFA o páginas rotadas)
      if (!outBytes) {
        const { pdfjsLib } = await import('../utils/pdfjs');
        const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(pdfBytesRef.current.slice(0)) });
        const srcPdf = await loadingTask.promise;
        const outDoc = await PDFDocument.create();

        let originalDocForCopy = null;
        try {
          originalDocForCopy = await PDFDocument.load(pdfBytesRef.current.slice(0), { ignoreEncryption: true });
        } catch {
          originalDocForCopy = null;
        }

        for (let i = 1; i <= srcPdf.numPages; i++) {
          const pageIdx = i - 1;
          const firmasForPage = placedFirmas.filter(f => (f.page || 0) === pageIdx);

          if (firmasForPage.length === 0 && originalDocForCopy) {
            try {
              const [copiedPage] = await outDoc.copyPages(originalDocForCopy, [pageIdx]);
              outDoc.addPage(copiedPage);
              continue;
            } catch {
              // Si falla copiar página encriptada, la rasterizamos debajo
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

          for (const firma of firmasForPage) {
            const { img: sigImg } = loadedMap.get(firma.url);
            const boxX = firma.x * canvas.width;
            const boxY = firma.y * canvas.height;
            const boxW = firma.width * canvas.width;
            const boxH = firma.height * canvas.height;

            const imgAspect = (sigImg.naturalWidth || sigImg.width) / ((sigImg.naturalHeight || sigImg.height) || 1);
            const boxAspect = boxW / (boxH || 1);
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
            ctx.drawImage(sigImg, finalX, finalY, finalW, finalH);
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

      const blob = new Blob([outBytes], { type: 'application/pdf' });
      const file = new File([blob], 'firmado_documento.pdf', { type: 'application/pdf' });
      await onCropComplete(file, customName);
    } catch (err) {
      console.error('Error firmando PDF:', err);
      toast.error('Error al firmar el PDF: ' + (err?.message || 'intentá de nuevo.'));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSaveFirma = async () => {
    if (isPdf) return handleSaveFirmaPdf();

    if (!firmaImgRef.current || placedFirmas.length === 0) {
      toast.error('Colocá al menos una firma sobre la imagen antes de guardar.');
      return;
    }

    setIsProcessing(true);
    try {
      const baseSrc = imageUrl;
      const { img: baseImg } = await loadSafeImageAndPngBytes(baseSrc);
      const canvas = document.createElement('canvas');
      canvas.width = baseImg.naturalWidth || baseImg.width;
      canvas.height = baseImg.naturalHeight || baseImg.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(baseImg, 0, 0, canvas.width, canvas.height);

      for (const firma of placedFirmas) {
        const { img: sigImg } = await loadSafeImageAndPngBytes(firma.url);
        const boxX = firma.x * canvas.width;
        const boxY = firma.y * canvas.height;
        const boxW = firma.width * canvas.width;
        const boxH = firma.height * canvas.height;

        const imgAspect = (sigImg.naturalWidth || sigImg.width) / ((sigImg.naturalHeight || sigImg.height) || 1);
        const boxAspect = boxW / (boxH || 1);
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
        ctx.drawImage(sigImg, finalX, finalY, finalW, finalH);
      }

      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95));
      if (!blob) throw new Error('No se pudo generar la imagen firmada.');
      const file = new File([blob], 'firmado_image.jpg', { type: 'image/jpeg' });
      await onCropComplete(file, customName);
    } catch (err) {
      console.error('Error firmando imagen:', err);
      toast.error('Error al firmar la imagen: ' + (err?.message || 'intentá de nuevo.'));
    } finally {
      setIsProcessing(false);
    }
  };

  if (!isOpen) return null;

  const tabButtonStyle = (tab) => ({
    display: 'flex', alignItems: 'center', gap: '0.4rem',
    padding: '0.4rem 0.85rem', borderRadius: '6px', fontSize: '0.85rem', fontWeight: 600,
    border: '1px solid var(--color-border, #444)', cursor: 'pointer',
    background: activeTab === tab ? 'var(--color-primary, #2563eb)' : 'transparent',
    color: activeTab === tab ? '#fff' : 'var(--color-text-secondary, #ccc)',
  });

  const currentPageFirmas = placedFirmas.filter(f => !isPdf || (f.page || 0) === activePage);

  return (
    <div style={{
      position: 'fixed',
      top: 0, left: 0, right: 0, bottom: 0,
      backgroundColor: 'rgba(0,0,0,0.75)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 10050,
      padding: '1rem',
    }}>
      <div style={{
        backgroundColor: 'var(--color-bg-canvas, #1e1e1e)',
        borderRadius: 'var(--radius-lg, 10px)',
        padding: '1.25rem 1.5rem',
        maxWidth: '920px',
        width: '100%',
        maxHeight: '94vh',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.85rem',
        boxShadow: '0 16px 40px rgba(0,0,0,0.6)',
        border: '1px solid var(--color-border, #333)',
      }}>
        {/* Cabecera */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, color: 'var(--color-text-primary, #fff)', fontSize: '1.15rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <PenTool size={18} color="var(--color-primary, #3b82f6)" />
            {isPdf ? 'Firmar PDF' : 'Editar Imagen'}
          </h3>
          <button onClick={onClose} style={{ background: 'transparent', border: 'none', color: 'var(--color-text-muted, #999)', cursor: 'pointer' }}>
            <X size={22} />
          </button>
        </div>

        {!isPdf && (
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button onClick={() => setActiveTab('crop')} style={tabButtonStyle('crop')}>
              <Crop size={14} /> Recortar
            </button>
            <button onClick={() => setActiveTab('firma')} style={tabButtonStyle('firma')}>
              <PenTool size={14} /> Firmar
            </button>
          </div>
        )}

        {activeTab === 'crop' ? (
          <div style={{
            flex: 1,
            overflow: 'auto',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            backgroundColor: '#000',
            borderRadius: '6px',
            minHeight: '300px',
          }}>
            <ReactCrop
              crop={crop}
              onChange={(c) => setCrop(c)}
              onComplete={(c) => setCompletedCrop(c)}
            >
              <img
                ref={imgRef}
                src={imageUrl}
                onLoad={onImageLoad}
                style={{ maxHeight: '58vh', maxWidth: '100%', objectFit: 'contain' }}
                crossOrigin="anonymous"
                alt="Recortar"
              />
            </ReactCrop>
          </div>
        ) : (
          <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: '0.65rem', minHeight: '320px' }}>
            {/* Barra de selección / creación de firmas y paginación */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', overflowX: 'auto', padding: '0.4rem', background: 'rgba(255,255,255,0.04)', borderRadius: '8px', flex: 1, minWidth: '240px' }}>
                {loadingSignatures ? (
                  <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted, #999)', padding: '0.4rem 0.6rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <RefreshCw size={14} className="animate-spin" /> Cargando firmas...
                  </span>
                ) : signatures.length === 0 ? (
                  <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted, #aaa)', padding: '0.35rem 0.5rem' }}>
                    Sin firmas guardadas: subí una imagen o dibujala aquí →
                  </span>
                ) : (
                  signatures.map(sig => {
                    const isSelected = selectedSignature?.id === sig.id;
                    return (
                      <div
                        key={sig.id}
                        onClick={() => setSelectedSignature(isSelected ? null : sig)}
                        title={sig.label || sig.nombre_archivo || 'Seleccionar firma'}
                        style={{
                          flexShrink: 0,
                          cursor: 'pointer',
                          padding: '0.3rem 0.45rem',
                          borderRadius: '6px',
                          border: `2px solid ${isSelected ? 'var(--color-primary, #3b82f6)' : 'rgba(255,255,255,0.15)'}`,
                          boxShadow: isSelected ? '0 0 0 2px rgba(59,130,246,0.35)' : 'none',
                          background: 'repeating-conic-gradient(#e5e5e5 0% 25%, #fff 0% 50%) 50% / 14px 14px',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                        }}
                      >
                        <img
                          src={sig.url_archivo}
                          alt={sig.label || 'Firma'}
                          crossOrigin="anonymous"
                          style={{ height: '40px', maxWidth: '115px', objectFit: 'contain' }}
                        />
                        {sig.label && (
                          <span style={{ fontSize: '0.62rem', color: '#1e293b', fontWeight: 700, maxWidth: '115px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', background: 'rgba(255,255,255,0.85)', padding: '0 4px', borderRadius: '3px', marginTop: '2px' }}>
                            {sig.label}
                          </span>
                        )}
                      </div>
                    );
                  })
                )}

                {/* Acciones para subir o dibujar firma en el momento */}
                <input
                  ref={uploadSigInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleUploadSignatureFile}
                  style={{ display: 'none' }}
                />
                <button
                  type="button"
                  onClick={() => uploadSigInputRef.current?.click()}
                  style={{
                    flexShrink: 0, display: 'flex', alignItems: 'center', gap: '0.35rem',
                    padding: '0.45rem 0.7rem', borderRadius: '6px', fontSize: '0.78rem', fontWeight: 600,
                    background: 'rgba(59, 130, 246, 0.14)', color: '#60a5fa',
                    border: '1px dashed rgba(96, 165, 250, 0.45)', cursor: 'pointer',
                  }}
                  title="Subir imagen de firma (quita el fondo blanco automáticamente)"
                >
                  <Upload size={14} /> Subir firma
                </button>
                <button
                  type="button"
                  onClick={() => setIsDrawPadOpen(v => !v)}
                  style={{
                    flexShrink: 0, display: 'flex', alignItems: 'center', gap: '0.35rem',
                    padding: '0.45rem 0.7rem', borderRadius: '6px', fontSize: '0.78rem', fontWeight: 600,
                    background: isDrawPadOpen ? 'var(--color-primary, #2563eb)' : 'rgba(255, 255, 255, 0.07)',
                    color: '#fff', border: '1px solid rgba(255, 255, 255, 0.18)', cursor: 'pointer',
                  }}
                  title="Dibujar firma con el mouse o pantalla táctil"
                >
                  <PenTool size={14} /> Dibujar
                </button>
              </div>

              {isPdf && totalPages > 1 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', background: 'rgba(255,255,255,0.08)', padding: '0.35rem 0.6rem', borderRadius: '6px', flexShrink: 0 }}>
                  <button
                    type="button"
                    onClick={() => handlePageChange(activePage - 1)}
                    disabled={activePage <= 0 || loadingPdf}
                    style={{ color: '#fff', background: 'transparent', border: '1px solid #555', borderRadius: '4px', padding: '0.2rem 0.4rem', cursor: activePage <= 0 ? 'not-allowed' : 'pointer', opacity: activePage <= 0 ? 0.4 : 1, display: 'flex', alignItems: 'center' }}
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <span style={{ fontSize: '0.8rem', color: '#fff', fontWeight: 600, minWidth: '78px', textAlign: 'center' }}>
                    Pág. {activePage + 1} / {totalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => handlePageChange(activePage + 1)}
                    disabled={activePage >= totalPages - 1 || loadingPdf}
                    style={{ color: '#fff', background: 'transparent', border: '1px solid #555', borderRadius: '4px', padding: '0.2rem 0.4rem', cursor: activePage >= totalPages - 1 ? 'not-allowed' : 'pointer', opacity: activePage >= totalPages - 1 ? 0.4 : 1, display: 'flex', alignItems: 'center' }}
                  >
                    <ChevronRight size={15} />
                  </button>
                </div>
              )}
            </div>

            {/* Panel desplegable para dibujar firma */}
            {isDrawPadOpen && (
              <div style={{ background: 'rgba(15, 23, 42, 0.9)', border: '1px solid rgba(96, 165, 250, 0.35)', borderRadius: '8px', padding: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <span style={{ fontSize: '0.8rem', color: '#e2e8f0', fontWeight: 600 }}>Dibujá la firma dentro del recuadro blanco:</span>
                  {clientId && (
                    <label style={{ fontSize: '0.75rem', color: '#cbd5e1', display: 'flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                      <input type="checkbox" checked={saveNewSigToClient} onChange={e => setSaveNewSigToClient(e.target.checked)} />
                      Guardar también en la ficha del cliente
                    </label>
                  )}
                </div>
                <canvas
                  ref={drawCanvasRef}
                  width={560}
                  height={150}
                  onMouseDown={startDrawStroke}
                  onMouseMove={moveDrawStroke}
                  onMouseUp={endDrawStroke}
                  onMouseLeave={endDrawStroke}
                  onTouchStart={startDrawStroke}
                  onTouchMove={moveDrawStroke}
                  onTouchEnd={endDrawStroke}
                  style={{ width: '100%', maxWidth: '560px', height: '130px', background: '#ffffff', borderRadius: '6px', cursor: 'crosshair', touchAction: 'none', alignSelf: 'center' }}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                  <button type="button" onClick={clearDrawCanvas} style={{ padding: '0.3rem 0.7rem', fontSize: '0.78rem', background: 'transparent', color: '#cbd5e1', border: '1px solid #475569', borderRadius: '5px', cursor: 'pointer' }}>
                    Limpiar
                  </button>
                  <button type="button" onClick={() => setIsDrawPadOpen(false)} style={{ padding: '0.3rem 0.7rem', fontSize: '0.78rem', background: 'transparent', color: '#cbd5e1', border: '1px solid #475569', borderRadius: '5px', cursor: 'pointer' }}>
                    Cerrar
                  </button>
                  <button type="button" onClick={confirmDrawnSignature} style={{ padding: '0.3rem 0.85rem', fontSize: '0.78rem', fontWeight: 600, background: 'var(--color-primary, #2563eb)', color: '#fff', border: 'none', borderRadius: '5px', cursor: 'pointer' }}>
                    Usar esta firma
                  </button>
                </div>
              </div>
            )}

            {/* Instrucción contextual */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.76rem', color: 'var(--color-text-muted, #aaa)' }}>
              <span>
                {selectedSignature
                  ? `Hacé clic o arrastrá sobre la hoja${isPdf ? ` (Pág. ${activePage + 1})` : ''} para estampar la firma seleccionada.`
                  : placedFirmas.length > 0
                    ? 'Arrastrá la firma colocada para moverla, tirá de la esquina azul para cambiar su tamaño, o elegí otra firma arriba para añadir más.'
                    : 'Seleccioná una firma arriba (o subí/dibujá una) y hacé clic sobre el documento.'}
              </span>
              {placedFirmas.length > 0 && (
                <button
                  type="button"
                  onClick={() => { setPlacedFirmas([]); setActivePlacedId(null); }}
                  style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
                >
                  <Trash2 size={13} /> Quitar todas ({placedFirmas.length})
                </button>
              )}
            </div>

            {/* Área del documento */}
            <div style={{
              flex: 1,
              overflow: 'auto',
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'flex-start',
              backgroundColor: '#111827',
              borderRadius: '6px',
              padding: '0.75rem',
              minHeight: '260px',
            }}>
              {isPdf && loadingPdf ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '260px', gap: '0.6rem', color: 'var(--color-text-muted, #999)' }}>
                  <RefreshCw size={24} className="animate-spin" />
                  <span style={{ fontSize: '0.85rem' }}>Preparando página {activePage + 1} del PDF...</span>
                </div>
              ) : isPdf && (pdfErrorMsg || !pdfPageDataUrl) ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '260px', gap: '0.75rem', color: '#fca5a5', fontSize: '0.85rem', textAlign: 'center', padding: '1.5rem' }}>
                  <span>{pdfErrorMsg || 'No se pudo preparar el PDF para firmar.'}</span>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        setLoadingPdf(true);
                        setPdfErrorMsg(null);
                        const buf = await fetchPdfBytes();
                        pdfBytesRef.current = buf;
                        await loadPdfPage(activePage, buf);
                      } catch (e) {
                        setPdfErrorMsg(e?.message || 'Falló la recarga del PDF.');
                        setLoadingPdf(false);
                      }
                    }}
                    style={{ padding: '0.4rem 0.9rem', borderRadius: '6px', border: '1px solid #ef4444', background: 'rgba(239,68,68,0.15)', color: '#fff', cursor: 'pointer' }}
                  >
                    Reintentar carga
                  </button>
                </div>
              ) : (
                /* Contenedor ajustado EXACTAMENTE al tamaño del <img> de la página */
                <div
                  ref={pageOverlayRef}
                  style={{
                    position: 'relative',
                    display: 'inline-block',
                    lineHeight: 0,
                    boxShadow: '0 6px 20px rgba(0,0,0,0.45)',
                    cursor: selectedSignature ? 'crosshair' : 'default',
                    userSelect: 'none',
                  }}
                  onMouseDown={handleOverlayMouseDown}
                  onMouseMove={handleOverlayMouseMove}
                  onMouseUp={finishOverlayInteraction}
                  onMouseLeave={finishOverlayInteraction}
                >
                  <img
                    ref={firmaImgRef}
                    src={isPdf ? pdfPageDataUrl : imageUrl}
                    alt="Documento"
                    crossOrigin="anonymous"
                    draggable={false}
                    style={{ maxHeight: '52vh', maxWidth: '100%', width: 'auto', height: 'auto', display: 'block' }}
                  />

                  {currentPageFirmas.map(firma => {
                    const isFocused = activePlacedId === firma.id;
                    return (
                      <div
                        key={firma.id}
                        onMouseDown={(e) => startMovePlacedFirma(e, firma)}
                        style={{
                          position: 'absolute',
                          left: `${firma.x * 100}%`,
                          top: `${firma.y * 100}%`,
                          width: `${firma.width * 100}%`,
                          height: `${firma.height * 100}%`,
                          border: isFocused ? '1.5px dashed #2563eb' : '1px dashed rgba(37,99,235,0.45)',
                          background: isFocused ? 'rgba(37,99,235,0.06)' : 'transparent',
                          cursor: 'move',
                          boxSizing: 'border-box',
                        }}
                      >
                        <img
                          src={firma.url}
                          alt="Firma colocada"
                          crossOrigin="anonymous"
                          draggable={false}
                          style={{
                            width: '100%',
                            height: '100%',
                            objectFit: 'contain',
                            pointerEvents: 'none',
                            display: 'block',
                          }}
                        />
                        {/* Botón eliminar firma */}
                        <button
                          type="button"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => removePlacedFirma(e, firma.id)}
                          title="Quitar esta firma"
                          style={{
                            position: 'absolute',
                            top: '-10px',
                            right: '-10px',
                            width: '20px',
                            height: '20px',
                            borderRadius: '50%',
                            background: '#ef4444',
                            color: '#fff',
                            border: 'none',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                            boxShadow: '0 2px 5px rgba(0,0,0,0.4)',
                            padding: 0,
                          }}
                        >
                          <X size={12} />
                        </button>
                        {/* Tirador para redimensionar */}
                        <div
                          onMouseDown={(e) => startResizePlacedFirma(e, firma)}
                          title="Arrastrar para cambiar tamaño"
                          style={{
                            position: 'absolute',
                            right: '-6px',
                            bottom: '-6px',
                            width: '13px',
                            height: '13px',
                            borderRadius: '3px',
                            background: '#2563eb',
                            border: '2px solid #ffffff',
                            cursor: 'nwse-resize',
                            boxShadow: '0 1px 4px rgba(0,0,0,0.4)',
                          }}
                        />
                      </div>
                    );
                  })}

                  {dragRect && (
                    <div style={{
                      position: 'absolute',
                      left: `${dragRect.x * 100}%`,
                      top: `${dragRect.y * 100}%`,
                      width: `${dragRect.width * 100}%`,
                      height: `${dragRect.height * 100}%`,
                      border: '2px dashed var(--color-primary, #2563eb)',
                      background: 'rgba(37,99,235,0.14)',
                      pointerEvents: 'none',
                    }} />
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Nombre del archivo y botones inferiores */}
        <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap', paddingTop: '0.25rem' }}>
          <div style={{ flex: 1, minWidth: '220px', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
            <label style={{ color: 'var(--color-text-secondary, #ccc)', fontSize: '0.8rem' }}>Nombre del Documento</label>
            <input
              type="text"
              className="form-input"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="Ej: Formulario firmado..."
              style={{ width: '100%', background: 'rgba(255,255,255,0.08)', color: '#fff', border: '1px solid var(--color-border, #444)', padding: '0.45rem 0.65rem', borderRadius: '6px' }}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
            <button
              type="button"
              onClick={onClose}
              className="btn"
              style={{
                background: 'transparent',
                border: '1px solid var(--color-border, #444)',
                color: 'var(--color-text-primary, #fff)',
                padding: '0.5rem 1rem',
                borderRadius: '6px',
                cursor: 'pointer',
              }}
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={activeTab === 'crop' ? handleSave : handleSaveFirma}
              disabled={isProcessing || (activeTab === 'firma' && placedFirmas.length === 0)}
              className="btn btn-primary"
              style={{
                background: 'var(--color-primary, #2563eb)',
                border: 'none',
                color: '#fff',
                padding: '0.5rem 1.1rem',
                borderRadius: '6px',
                cursor: isProcessing ? 'wait' : (activeTab === 'firma' && placedFirmas.length === 0 ? 'not-allowed' : 'pointer'),
                opacity: (activeTab === 'firma' && placedFirmas.length === 0) ? 0.5 : 1,
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                fontWeight: 600,
              }}
            >
              {isProcessing ? <RefreshCw size={17} className="animate-spin" /> : <Check size={17} />}
              {isProcessing ? 'Guardando...' : 'Guardar y Continuar'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
