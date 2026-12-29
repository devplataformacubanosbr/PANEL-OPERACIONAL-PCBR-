import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  X,
  Download,
  Loader2,
  RefreshCw,
  ChevronDown,
  FileText,
  PenTool,
  Printer,
  ChevronLeft,
  ChevronRight,
  Upload,
  Trash2,
} from 'lucide-react';
import { getFilledPdfBlob, getExtendedClientFields, getClientFieldValue, printDocumentBlob } from '../services/templateService';
import { getSignedUrl, uploadDocument } from '../services/storageService';
import { convertPdfPageToImageBase64 } from '../services/pdfToImage';
import {
  loadClientSignatures,
  removeWhiteBackgroundFromDataUrl,
  stampSignaturesOnPdfBytes,
} from '../utils/pdfSignatureUtils';
import toast from 'react-hot-toast';

const DEFAULT_SIG_WIDTH = 0.25;
const DEFAULT_SIG_HEIGHT = 0.10;
const MIN_DRAG = 0.015;

export default function TemplatePreviewModal({ template, client, onClose, onGenerate }) {
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState(null);

  // editableValues contains the overrides the user has set for specific pdfFieldNames
  const [editableValues, setEditableValues] = useState({});
  const [localMappings, setLocalMappings] = useState([]);
  const [openDropdown, setOpenDropdown] = useState(null);
  const [availableFields, setAvailableFields] = useState([]);

  // Signature states
  const [signatures, setSignatures] = useState([]);
  const [loadingSignatures, setLoadingSignatures] = useState(false);
  const [signatureMode, setSignatureMode] = useState(false);
  const [selectedSignature, setSelectedSignature] = useState(null);
  const [placedSignatures, setPlacedSignatures] = useState([]);
  const [activePlacedId, setActivePlacedId] = useState(null);

  // Draw / upload signature pad inside template preview
  const [isDrawPadOpen, setIsDrawPadOpen] = useState(false);
  const [saveNewSigToClient, setSaveNewSigToClient] = useState(true);
  const drawCanvasRef = useRef(null);
  const isDrawingStrokeRef = useRef(false);
  const hasDrawnStrokeRef = useRef(false);
  const uploadSigInputRef = useRef(null);

  const [activePage, setActivePage] = useState(0); // 0-indexed
  const [totalPages, setTotalPages] = useState(1);
  const [pageImages, setPageImages] = useState({});
  const [isExtractingPdf, setIsExtractingPdf] = useState(false);

  // "Efecto de hoja escaneada"
  const [scanEffect, setScanEffect] = useState(false);

  const pdfContainerRef = useRef(null);
  const pageOverlayRef = useRef(null);
  const basePdfBlobRef = useRef(null);
  const lastPreviewUrlRef = useRef(null);

  const [dragRect, setDragRect] = useState(null);
  const dragRectRef = useRef(null);
  const interactionRef = useRef(null); // { mode: 'place' | 'move' | 'resize', ... }

  const setSafePreviewUrl = useCallback((blob) => {
    const url = URL.createObjectURL(blob);
    if (lastPreviewUrlRef.current) {
      URL.revokeObjectURL(lastPreviewUrlRef.current);
    }
    lastPreviewUrlRef.current = url;
    setPdfPreviewUrl(url);
  }, []);

  useEffect(() => {
    let cancelled = false;
    getExtendedClientFields().then(fields => {
      if (!cancelled) setAvailableFields(fields);
    });

    if (client?.id) {
      setLoadingSignatures(true);
      loadClientSignatures(client.id)
        .then(collected => {
          if (!cancelled) setSignatures(collected);
        })
        .catch(err => console.error('[TemplatePreviewModal] Error cargando firmas:', err))
        .finally(() => {
          if (!cancelled) setLoadingSignatures(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [client?.id]);

  // Pre-load mappings and generate initial preview
  const loadPreview = useCallback(async () => {
    setLoading(true);
    try {
      const loadedMappings = template.field_mappings || [];
      setLocalMappings(loadedMappings);

      const baseBlob = await getFilledPdfBlob(template.url_archivo, loadedMappings, client, editableValues, []);
      basePdfBlobRef.current = baseBlob;

      let displayBlob = baseBlob;
      if (placedSignatures.length > 0) {
        const stampedBytes = await stampSignaturesOnPdfBytes(await baseBlob.arrayBuffer(), placedSignatures);
        displayBlob = new Blob([stampedBytes], { type: 'application/pdf' });
      }
      setSafePreviewUrl(displayBlob);
      setPageImages({});
    } catch (err) {
      console.error('Error loading preview:', err);
      toast.error('Error al generar la vista previa: ' + (err?.message || 'revisá la plantilla.'));
    } finally {
      setLoading(false);
    }
  }, [template, client, editableValues, placedSignatures, setSafePreviewUrl]);

  // Initial load & cleanup of blob URL on unmount
  useEffect(() => {
    loadPreview();
    return () => {
      if (lastPreviewUrlRef.current) {
        URL.revokeObjectURL(lastPreviewUrlRef.current);
        lastPreviewUrlRef.current = null;
      }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const rebuildSignedPreviewFromBase = useCallback(async (sigs = placedSignatures) => {
    if (!basePdfBlobRef.current) return;
    if (!sigs || sigs.length === 0) {
      setSafePreviewUrl(basePdfBlobRef.current);
      return;
    }
    const stampedBytes = await stampSignaturesOnPdfBytes(
      await basePdfBlobRef.current.arrayBuffer(),
      sigs
    );
    setSafePreviewUrl(new Blob([stampedBytes], { type: 'application/pdf' }));
  }, [placedSignatures, setSafePreviewUrl]);

  const handleUpdatePreview = async () => {
    setLoading(true);
    try {
      const baseBlob = await getFilledPdfBlob(template.url_archivo, localMappings, client, editableValues, []);
      basePdfBlobRef.current = baseBlob;

      let displayBlob = baseBlob;
      if (placedSignatures.length > 0) {
        const stampedBytes = await stampSignaturesOnPdfBytes(await baseBlob.arrayBuffer(), placedSignatures);
        displayBlob = new Blob([stampedBytes], { type: 'application/pdf' });
      }
      setSafePreviewUrl(displayBlob);
      setPageImages({});
      setSignatureMode(false);
    } catch (err) {
      console.error('Error updating preview:', err);
      toast.error('Error al actualizar la vista previa: ' + (err?.message || 'intentá de nuevo.'));
    } finally {
      setLoading(false);
    }
  };

  const loadPageImage = useCallback(async (pageIdx) => {
    const sourceBlob = basePdfBlobRef.current;
    if (!sourceBlob) {
      toast.error('Esperá a que termine de cargar el documento.');
      return;
    }
    setIsExtractingPdf(true);
    try {
      const { base64, totalPages: pagesCount } = await convertPdfPageToImageBase64(sourceBlob, pageIdx + 1, 2.2);
      setPageImages(prev => ({ ...prev, [pageIdx]: base64 }));
      setTotalPages(pagesCount);
    } catch (e) {
      console.error(e);
      toast.error('Error al renderizar la página para firmar: ' + (e?.message || ''));
    } finally {
      setIsExtractingPdf(false);
    }
  }, []);

  const toggleSignatureMode = async () => {
    if (!signatureMode) {
      if (!basePdfBlobRef.current) {
        toast.error('La vista previa aún se está generando.');
        return;
      }
      setSignatureMode(true);
      if (signatures.length > 0 && !selectedSignature) {
        setSelectedSignature(signatures[0]);
      }
      if (!pageImages[activePage]) {
        await loadPageImage(activePage);
      }
    } else {
      setSignatureMode(false);
      setSelectedSignature(null);
      setActivePlacedId(null);
      setIsDrawPadOpen(false);
      try {
        await rebuildSignedPreviewFromBase(placedSignatures);
      } catch (err) {
        console.error('Error actualizando vista con firmas:', err);
        toast.error('Error aplicando las firmas a la vista previa: ' + (err?.message || ''));
      }
    }
  };

  const handlePageChange = async (newPageIdx) => {
    if (newPageIdx < 0 || newPageIdx >= totalPages) return;
    setActivePage(newPageIdx);
    setActivePlacedId(null);
    if (!pageImages[newPageIdx]) {
      await loadPageImage(newPageIdx);
    }
  };

  const getClientValue = (clientData, kommoFieldId) => getClientFieldValue(clientData, kommoFieldId);

  const handleGenerateFinal = async () => {
    setGenerating(true);
    try {
      let blob = await getFilledPdfBlob(template.url_archivo, localMappings, client, editableValues, placedSignatures);

      if (scanEffect) {
        const { applyScannedLook } = await import('../services/templateService');
        blob = await applyScannedLook(await blob.arrayBuffer());
      }

      const url = URL.createObjectURL(blob);
      const filename = `${template.nombre.replace(/\.[^/.]+$/, '')}_${client.nombre || 'documento'}.pdf`;

      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      const { uploadGeneratedDocumentToClient } = await import('../services/templateService');
      await uploadGeneratedDocumentToClient(blob, filename, client);

      if (onGenerate) onGenerate();
    } catch (err) {
      console.error(err);
      toast.error('Error generando PDF: ' + err.message);
    } finally {
      setGenerating(false);
    }
  };

  const handlePrintFinal = async () => {
    setGenerating(true);
    try {
      let blob = await getFilledPdfBlob(template.url_archivo, localMappings, client, editableValues, placedSignatures);

      if (scanEffect) {
        const { applyScannedLook } = await import('../services/templateService');
        blob = await applyScannedLook(await blob.arrayBuffer());
      }

      const filename = `${template.nombre.replace(/\.[^/.]+$/, '')}_${client.nombre || 'documento'}`;
      await printDocumentBlob(blob, filename);
    } catch (err) {
      console.error(err);
      toast.error('Error al imprimir PDF: ' + err.message);
    } finally {
      setGenerating(false);
    }
  };

  // Subir firma local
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
      let rawPath = null;
      if (saveNewSigToClient && client?.id) {
        try {
          const res = await fetch(cleanPngDataUrl);
          const blob = await res.blob();
          const sigFile = new File([blob], `firma_${Date.now()}.png`, { type: 'image/png' });
          const upRes = await uploadDocument(sigFile, client.id, `Firma Digital - ${file.name}`, 'FIRMA_DIGITAL');
          if (!upRes.error && upRes.data?.url_archivo) {
            rawPath = upRes.data.url_archivo;
          }
        } catch (saveErr) {
          console.warn('No se pudo persistir la firma en documentos del cliente:', saveErr);
        }
      }

      const newSig = {
        id: `local_${Date.now()}`,
        label: 'Firma subida',
        nombre_archivo: file.name,
        raw_path: rawPath,
        preferredBucket: 'documentos_operacionales',
        url_archivo: cleanPngDataUrl,
      };
      setSignatures(prev => [newSig, ...prev]);
      setSelectedSignature(newSig);
      toast.success('Firma lista: hacé clic o arrastrá sobre el documento.', { id: toastId });
    } catch (err) {
      console.error(err);
      toast.error('No se pudo procesar la firma: ' + err.message, { id: toastId });
    }
  };

  // Pad de dibujo de firma
  const getDrawCoords = (e, canvas) => {
    const rect = canvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: ((clientX - rect.left) / (rect.width || 1)) * canvas.width,
      y: ((clientY - rect.top) / (rect.height || 1)) * canvas.height,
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
    let rawPath = null;
    if (saveNewSigToClient && client?.id) {
      try {
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        const sigFile = new File([blob], `firma_dibujada_${Date.now()}.png`, { type: 'image/png' });
        const upRes = await uploadDocument(sigFile, client.id, 'Firma Digital Dibujada', 'FIRMA_DIGITAL');
        if (!upRes.error && upRes.data?.url_archivo) {
          rawPath = upRes.data.url_archivo;
          await getSignedUrl(rawPath).catch(() => null);
        }
      } catch (err) {
        console.warn('No se pudo guardar la firma dibujada en documentos:', err);
      }
    }

    const newSig = {
      id: `drawn_${Date.now()}`,
      label: 'Firma dibujada',
      nombre_archivo: 'Firma dibujada',
      raw_path: rawPath,
      preferredBucket: 'documentos_operacionales',
      url_archivo: dataUrl,
    };
    setSignatures(prev => [newSig, ...prev]);
    setSelectedSignature(newSig);
    setIsDrawPadOpen(false);
    hasDrawnStrokeRef.current = false;
    toast.success('Firma seleccionada: hacé clic o arrastrá sobre el documento.');
  };

  // Coordenadas normalizadas [0..1] relativas exactamente a la hoja renderizada
  const relativePoint = (e) => {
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

  const handlePdfMouseDown = (e) => {
    if (!signatureMode || e.button !== 0) return;
    if (!selectedSignature) {
      setActivePlacedId(null);
      return;
    }
    e.preventDefault();
    const { x, y } = relativePoint(e);
    const initialRect = { startX: x, startY: y, x, y, width: 0, height: 0 };
    interactionRef.current = { mode: 'place', startX: x, startY: y };
    dragRectRef.current = initialRect;
    setDragRect(initialRect);
  };

  const startMovePlacedSig = (e, sig) => {
    e.stopPropagation();
    e.preventDefault();
    setActivePlacedId(sig.id);
    const { x, y } = relativePoint(e);
    interactionRef.current = {
      mode: 'move',
      id: sig.id,
      offsetX: x - sig.x,
      offsetY: y - sig.y,
    };
  };

  const startResizePlacedSig = (e, sig) => {
    e.stopPropagation();
    e.preventDefault();
    setActivePlacedId(sig.id);
    const { x, y } = relativePoint(e);
    interactionRef.current = {
      mode: 'resize',
      id: sig.id,
      startX: x,
      startY: y,
      origW: sig.width,
      origH: sig.height,
      origX: sig.x,
      origY: sig.y,
    };
  };

  const handlePdfMouseMove = (e) => {
    const current = interactionRef.current;
    if (!current) return;
    const { x, y } = relativePoint(e);

    if (current.mode === 'place') {
      const prev = dragRectRef.current;
      if (prev) {
        const nextRect = {
          ...prev,
          x: Math.min(prev.startX, x),
          y: Math.min(prev.startY, y),
          width: Math.abs(x - prev.startX),
          height: Math.abs(y - prev.startY),
        };
        dragRectRef.current = nextRect;
        setDragRect(nextRect);
      }
    } else if (current.mode === 'move') {
      setPlacedSignatures(prev => prev.map(s => {
        if (s.id !== current.id) return s;
        const nextX = Math.min(1 - s.width, Math.max(0, x - current.offsetX));
        const nextY = Math.min(1 - s.height, Math.max(0, y - current.offsetY));
        return { ...s, x: nextX, y: nextY };
      }));
    } else if (current.mode === 'resize') {
      setPlacedSignatures(prev => prev.map(s => {
        if (s.id !== current.id) return s;
        const nextW = Math.min(1 - current.origX, Math.max(0.05, current.origW + (x - current.startX)));
        const nextH = Math.min(1 - current.origY, Math.max(0.03, current.origH + (y - current.startY)));
        return { ...s, width: nextW, height: nextH };
      }));
    }
  };

  const finishPlacingSignature = () => {
    const current = interactionRef.current;
    const liveDrag = dragRectRef.current;
    interactionRef.current = null;
    dragRectRef.current = null;

    if (!current) return;

    if (current.mode === 'place' && liveDrag && selectedSignature) {
      let { x, y, width, height, startX, startY } = liveDrag;
      if (width < MIN_DRAG && height < MIN_DRAG) {
        width = DEFAULT_SIG_WIDTH;
        height = DEFAULT_SIG_HEIGHT;
        x = Math.min(1 - width, Math.max(0, startX - width / 2));
        y = Math.min(1 - height, Math.max(0, startY - height / 2));
      }

      const newId = Date.now() + Math.random();
      setPlacedSignatures(prev => [...prev, {
        id: newId,
        url: selectedSignature.url_archivo,
        raw_path: selectedSignature.raw_path || null,
        preferredBucket: selectedSignature.preferredBucket || 'documentos_operacionales',
        x, y, width, height,
        page: activePage,
      }]);
      setActivePlacedId(newId);
      setSelectedSignature(null);
    }

    setDragRect(null);
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 9999,
      background: 'var(--color-bg-base)',
      display: 'flex', flexDirection: 'column',
    }}>
      {/* Header */}
      <div style={{
        padding: '1rem 1.5rem', background: 'var(--color-bg-elevated)',
        borderBottom: '1px solid var(--color-border)', flexShrink: 0,
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <button onClick={onClose} className="btn btn-ghost" style={{ padding: '0.5rem' }}>
            <X size={20} />
          </button>
          <div>
            <h2 style={{ fontSize: '1.1rem', fontWeight: 600 }}>Vista Previa de Generación</h2>
            <p style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>{template.nombre}</p>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
          <div style={{ paddingRight: '1rem', borderRight: '1px solid var(--color-border)' }}>
            <button
              onClick={toggleSignatureMode}
              disabled={isExtractingPdf || loading}
              className={`btn ${signatureMode ? 'btn-primary' : 'btn-secondary'}`}
              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: signatureMode ? 'white' : '#0055ff', borderColor: 'rgba(0,85,255,0.2)' }}
            >
              {isExtractingPdf ? <Loader2 size={16} className="animate-spin" /> : <PenTool size={16} />}
              {signatureMode ? 'Aplicar y Ver PDF' : 'Añadir Firma'}
            </button>
          </div>

          {signatureMode && totalPages > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', background: 'var(--color-bg-surface)', padding: '0.25rem 0.6rem', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)' }}>
              <button
                className="btn btn-ghost btn-xs"
                onClick={() => handlePageChange(activePage - 1)}
                disabled={activePage <= 0 || isExtractingPdf}
                title="Página Anterior"
                style={{ padding: '0.25rem' }}
              >
                <ChevronLeft size={16} />
              </button>
              <span style={{ fontSize: '0.8rem', fontWeight: 600, minWidth: '85px', textAlign: 'center' }}>
                Pág. {activePage + 1} / {totalPages}
              </span>
              <button
                className="btn btn-ghost btn-xs"
                onClick={() => handlePageChange(activePage + 1)}
                disabled={activePage >= totalPages - 1 || isExtractingPdf}
                title="Página Siguiente"
                style={{ padding: '0.25rem' }}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}

          <button
            onClick={handleUpdatePreview}
            disabled={loading}
            className="btn btn-secondary"
            style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
          >
            {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
            Actualizar Vista
          </button>

          <label
            title="Rasteriza el PDF final con leve rotación, grano y viñeta para que se vea como una hoja escaneada en vez de un PDF digital."
            style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', color: 'var(--color-text-secondary)', cursor: 'pointer', userSelect: 'none' }}
          >
            <input type="checkbox" checked={scanEffect} onChange={(e) => setScanEffect(e.target.checked)} style={{ width: '1rem', height: '1rem', cursor: 'pointer' }} />
            Efecto escaneado
          </label>

          <button
            onClick={handlePrintFinal}
            disabled={loading || generating}
            className="btn btn-secondary"
            style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
            title="Imprimir PDF final"
          >
            {generating ? <Loader2 size={16} className="animate-spin" /> : <Printer size={16} />}
            Imprimir
          </button>

          <button
            onClick={handleGenerateFinal}
            disabled={loading || generating}
            className="btn btn-primary"
            style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', background: 'var(--color-success)', color: 'white', border: 'none' }}
          >
            {generating ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
            Descargar PDF Final
          </button>
        </div>
      </div>

      <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
        {/* Left: PDF Preview iframe / Signature Canvas */}
        <div
          style={{ flex: 1, position: 'relative', background: '#e5e7eb', overflow: 'auto', display: 'flex', alignItems: 'flex-start', padding: signatureMode ? '1.5rem' : 0 }}
          ref={pdfContainerRef}
        >
          {loading && !pdfPreviewUrl && (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', zIndex: 10 }}>
              <Loader2 size={40} className="animate-spin text-blue-500 mb-4" />
              <span className="text-gray-500 font-medium">Generando previsualización...</span>
            </div>
          )}

          {signatureMode && isExtractingPdf && (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', zIndex: 10 }}>
              <Loader2 size={40} className="animate-spin text-blue-500 mb-4" />
              <span className="text-gray-500 font-medium">Cargando página {activePage + 1}...</span>
            </div>
          )}

          {!signatureMode && pdfPreviewUrl && (
            <iframe
              src={`${pdfPreviewUrl}#toolbar=0&navpanes=0&scrollbar=0`}
              style={{ width: '100%', height: '100%', border: 'none' }}
              title="PDF Preview"
            />
          )}

          {signatureMode && pageImages[activePage] && !isExtractingPdf && (
            <div style={{ margin: '0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem' }}>
              <div style={{ background: 'rgba(255,255,255,0.95)', padding: '0.4rem 0.9rem', borderRadius: '6px', boxShadow: '0 2px 6px rgba(0,0,0,0.1)', fontSize: '0.8rem', fontWeight: 600, color: 'var(--color-primary)' }}>
                {selectedSignature
                  ? `Hacé clic o arrastrá sobre la hoja (Pág. ${activePage + 1}) para colocar la firma`
                  : placedSignatures.length > 0
                    ? 'Podés arrastrar la firma para moverla, tirar de la esquina azul para redimensionar, o elegir otra firma a la derecha.'
                    : `Seleccioná una firma a la derecha (Pág. ${activePage + 1})`}
              </div>

              <div
                ref={pageOverlayRef}
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  lineHeight: 0,
                  cursor: selectedSignature ? 'crosshair' : 'default',
                  boxShadow: '0 6px 20px rgba(0,0,0,0.18)',
                  userSelect: 'none',
                }}
                onMouseDown={handlePdfMouseDown}
                onMouseMove={handlePdfMouseMove}
                onMouseUp={finishPlacingSignature}
                onMouseLeave={finishPlacingSignature}
              >
                <img
                  src={pageImages[activePage]}
                  alt={`PDF Page ${activePage + 1}`}
                  style={{ maxHeight: 'calc(100vh - 190px)', maxWidth: '100%', width: 'auto', height: 'auto', display: 'block' }}
                  draggable={false}
                />

                {/* Overlay placed signatures visually for CURRENT page */}
                {placedSignatures.filter(sig => (sig.page || 0) === activePage).map(sig => {
                  const isFocused = activePlacedId === sig.id;
                  return (
                    <div
                      key={sig.id}
                      onMouseDown={(e) => startMovePlacedSig(e, sig)}
                      style={{
                        position: 'absolute',
                        left: `${sig.x * 100}%`,
                        top: `${sig.y * 100}%`,
                        width: `${sig.width * 100}%`,
                        height: `${sig.height * 100}%`,
                        border: isFocused ? '1.5px dashed #2563eb' : '1px dashed rgba(37,99,235,0.45)',
                        background: isFocused ? 'rgba(37,99,235,0.06)' : 'transparent',
                        cursor: 'move',
                        boxSizing: 'border-box',
                      }}
                    >
                      <img
                        src={sig.url}
                        alt="Firma"
                        crossOrigin="anonymous"
                        draggable={false}
                        style={{
                          width: '100%',
                          height: '100%',
                          objectFit: 'contain',
                          pointerEvents: 'none',
                          display: 'block',
                          filter: 'drop-shadow(0px 1px 2px rgba(0,0,0,0.15))',
                        }}
                      />
                      <button
                        type="button"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setPlacedSignatures(prev => prev.filter(p => p.id !== sig.id));
                          if (activePlacedId === sig.id) setActivePlacedId(null);
                        }}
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
                          boxShadow: '0 2px 5px rgba(0,0,0,0.35)',
                          padding: 0,
                        }}
                      >
                        <X size={12} />
                      </button>
                      <div
                        onMouseDown={(e) => startResizePlacedSig(e, sig)}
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
                          boxShadow: '0 1px 4px rgba(0,0,0,0.35)',
                        }}
                      />
                    </div>
                  );
                })}

                {/* Rectángulo en vivo mientras se arrastra */}
                {dragRect && (
                  <div style={{
                    position: 'absolute',
                    left: `${dragRect.x * 100}%`,
                    top: `${dragRect.y * 100}%`,
                    width: `${dragRect.width * 100}%`,
                    height: `${dragRect.height * 100}%`,
                    border: '2px dashed var(--color-primary)',
                    background: 'rgba(37,99,235,0.12)',
                    pointerEvents: 'none',
                  }} />
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right: Field / Signature panel */}
        <div style={{
          width: '350px', background: 'var(--color-bg-base)',
          borderLeft: '1px solid var(--color-border)', display: 'flex',
          flexDirection: 'column', flexShrink: 0,
        }}>
          {signatureMode ? (
            <div style={{ flex: 1, overflowY: 'auto', padding: '1.25rem' }}>
              <h3 style={{ fontSize: '0.95rem', fontWeight: 600, marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <PenTool size={16} /> Firmas Disponibles
              </h3>

              {/* Subir o dibujar firma en el momento */}
              <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.9rem' }}>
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
                  className="btn btn-secondary"
                  style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', fontSize: '0.78rem', padding: '0.45rem' }}
                >
                  <Upload size={14} /> Subir firma
                </button>
                <button
                  type="button"
                  onClick={() => setIsDrawPadOpen(v => !v)}
                  className={`btn ${isDrawPadOpen ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', fontSize: '0.78rem', padding: '0.45rem' }}
                >
                  <PenTool size={14} /> Dibujar
                </button>
              </div>

              {isDrawPadOpen && (
                <div style={{ background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', borderRadius: '8px', padding: '0.75rem', marginBottom: '1rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <span style={{ fontSize: '0.78rem', fontWeight: 600 }}>Dibujá la firma abajo:</span>
                  <canvas
                    ref={drawCanvasRef}
                    width={460}
                    height={140}
                    onMouseDown={startDrawStroke}
                    onMouseMove={moveDrawStroke}
                    onMouseUp={endDrawStroke}
                    onMouseLeave={endDrawStroke}
                    onTouchStart={startDrawStroke}
                    onTouchMove={moveDrawStroke}
                    onTouchEnd={endDrawStroke}
                    style={{ width: '100%', height: '115px', background: '#ffffff', borderRadius: '6px', cursor: 'crosshair', touchAction: 'none', border: '1px solid var(--color-border)' }}
                  />
                  {client?.id && (
                    <label style={{ fontSize: '0.73rem', color: 'var(--color-text-secondary)', display: 'flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                      <input type="checkbox" checked={saveNewSigToClient} onChange={e => setSaveNewSigToClient(e.target.checked)} />
                      Guardar en la ficha del cliente
                    </label>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.4rem' }}>
                    <button type="button" onClick={clearDrawCanvas} className="btn btn-ghost" style={{ fontSize: '0.75rem', padding: '0.25rem 0.6rem' }}>Limpiar</button>
                    <button type="button" onClick={confirmDrawnSignature} className="btn btn-primary" style={{ fontSize: '0.75rem', padding: '0.25rem 0.7rem' }}>Usar firma</button>
                  </div>
                </div>
              )}

              {loadingSignatures ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  <Loader2 size={14} className="animate-spin" /> Cargando firmas...
                </div>
              ) : signatures.length === 0 ? (
                <p style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  No hay firmas guardadas para este cliente. Subí una imagen o dibujala arriba.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  {signatures.map(sig => {
                    const isSelected = selectedSignature?.id === sig.id;
                    return (
                      <div
                        key={sig.id}
                        onClick={() => setSelectedSignature(isSelected ? null : sig)}
                        style={{
                          border: `2px solid ${isSelected ? 'var(--color-primary)' : 'var(--color-border)'}`,
                          borderRadius: 'var(--radius-md)', padding: '0.5rem', cursor: 'pointer',
                          background: 'repeating-conic-gradient(#f0f0f0 0% 25%, transparent 0% 50%) 50% / 20px 20px',
                          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.25rem',
                        }}
                      >
                        <img
                          src={sig.url_archivo}
                          alt={sig.label || 'Firma'}
                          crossOrigin="anonymous"
                          style={{ width: '100%', maxHeight: '90px', objectFit: 'contain' }}
                        />
                        {sig.label && (
                          <span style={{ fontSize: '0.68rem', fontWeight: 600, background: 'rgba(255,255,255,0.85)', color: '#1e293b', padding: '1px 6px', borderRadius: '4px' }}>
                            {sig.label}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {placedSignatures.length > 0 && (
                <div style={{ marginTop: '1.75rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                    <h3 style={{ fontSize: '0.95rem', fontWeight: 600, margin: 0 }}>Firmas Colocadas</h3>
                    <button
                      type="button"
                      onClick={() => { setPlacedSignatures([]); setActivePlacedId(null); }}
                      style={{ background: 'none', border: 'none', color: 'var(--color-danger)', cursor: 'pointer', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
                    >
                      <Trash2 size={12} /> Quitar todas
                    </button>
                  </div>
                  {placedSignatures.map((ps, i) => (
                    <div key={ps.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.5rem', background: 'var(--color-bg-secondary)', borderRadius: '4px', marginBottom: '0.5rem' }}>
                      <span style={{ fontSize: '0.8rem' }}>Firma {i + 1} (Pág. {(ps.page || 0) + 1})</span>
                      <button
                        onClick={() => setPlacedSignatures(prev => prev.filter(p => p.id !== ps.id))}
                        style={{ color: 'var(--color-danger)', cursor: 'pointer', background: 'none', border: 'none' }}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              <div style={{
                padding: '1rem 1.25rem', borderBottom: '1px solid var(--color-border)',
              }}>
                <h3 style={{ fontSize: '0.95rem', fontWeight: 600, marginBottom: '0.25rem' }}>
                  Datos del Cliente
                </h3>
                <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                  Revisa y modifica los valores antes de generar el PDF final.
                </p>
              </div>

              <div style={{ flex: 1, overflowY: 'auto', padding: '0.75rem' }}>
                {localMappings.map((mapping, idx) => {
                  let defaultValue = '';
                  if (mapping.isCustomText) {
                    defaultValue = mapping.fieldLabel || mapping.customValue || '';
                  } else {
                    defaultValue = getClientValue(client, mapping.kommoFieldId || mapping.fieldId);
                  }

                  const fieldKey = mapping.id || mapping.pdfFieldName || mapping.fieldId || `field_${idx}`;
                  const currentValue = editableValues[fieldKey] !== undefined
                    ? editableValues[fieldKey]
                    : defaultValue;

                  const isEmpty = !String(currentValue || '').trim();

                  return (
                    <div
                      key={idx}
                      style={{
                        padding: '0.65rem 0.75rem', marginBottom: '0.5rem',
                        background: 'var(--color-bg-secondary)',
                        borderRadius: 'var(--radius-md)',
                        border: `1px solid ${isEmpty ? 'rgba(239,68,68,0.3)' : 'var(--color-border)'}`,
                      }}
                    >
                      <label style={{
                        display: 'flex', alignItems: 'center', gap: '0.5rem',
                        fontSize: '0.75rem', color: 'var(--color-text-muted)',
                        marginBottom: '0.4rem', fontWeight: 600,
                      }}>
                        <FileText size={12} />
                        {mapping.fieldLabel || mapping.fieldId || mapping.pdfFieldName}
                        {isEmpty && (
                          <span style={{ color: 'var(--color-danger)', fontSize: '0.65rem', marginLeft: 'auto' }}>
                            ¡Vacío!
                          </span>
                        )}
                      </label>

                      <div style={{ position: 'relative' }}>
                        <div style={{ display: 'flex', alignItems: 'flex-start' }}>
                          <textarea
                            className="form-input"
                            value={currentValue}
                            onChange={(e) => {
                              setEditableValues(prev => ({
                                ...prev,
                                [fieldKey]: e.target.value,
                              }));
                            }}
                            style={{
                              fontSize: '0.85rem', padding: '0.5rem',
                              background: isEmpty ? 'rgba(239,68,68,0.05)' : 'var(--color-bg-base)',
                              width: '100%',
                              minHeight: '40px',
                              resize: 'vertical',
                            }}
                            placeholder="Escribe un valor..."
                            rows={String(currentValue || '').includes('\n') || String(currentValue || '').length > 40 ? 3 : 1}
                          />

                          {!mapping.isCustomText && (
                            <button
                              onClick={() => setOpenDropdown(openDropdown === idx ? null : idx)}
                              style={{
                                position: 'absolute', right: '4px', top: '8px',
                                background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border)', cursor: 'pointer',
                                padding: '0.2rem', display: 'flex', alignItems: 'center', justifyContent: 'center',
                                color: 'var(--color-text-muted)', borderRadius: '4px',
                              }}
                            >
                              <ChevronDown size={16} />
                            </button>
                          )}
                        </div>

                        {openDropdown === idx && (
                          <div style={{
                            position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 100,
                            background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border)',
                            borderRadius: 'var(--radius-md)', maxHeight: '200px', overflowY: 'auto',
                            boxShadow: '0 4px 12px rgba(0,0,0,0.2)', marginTop: '4px',
                          }}>
                            {availableFields.map(field => {
                              const clientVal = getClientValue(client, field.id);
                              if (!clientVal) return null;
                              return (
                                <div
                                  key={field.id}
                                  onClick={() => {
                                    setEditableValues(prev => ({ ...prev, [fieldKey]: clientVal }));
                                    setOpenDropdown(null);
                                  }}
                                  style={{
                                    padding: '0.6rem', cursor: 'pointer', fontSize: '0.8rem',
                                    borderBottom: '1px solid var(--color-border)',
                                    display: 'flex', flexDirection: 'column', gap: '0.25rem',
                                  }}
                                  onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.05)'}
                                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                                >
                                  <span style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>{field.label}</span>
                                  <span style={{ color: 'var(--color-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {clientVal}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}

                {localMappings.length === 0 && (
                  <div style={{
                    textAlign: 'center', padding: '2rem',
                    color: 'var(--color-text-muted)', fontSize: '0.85rem',
                  }}>
                    Esta plantilla no tiene campos mapeados.
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
