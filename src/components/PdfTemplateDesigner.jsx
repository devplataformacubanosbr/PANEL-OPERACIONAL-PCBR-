import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Loader2,
  MousePointer2,
  Save,
  Search,
  Sparkles,
  Trash2,
  Type,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  clampFieldRect,
  createPlacedField,
  DEFAULT_CHECKBOX_SIZE,
  DEFAULT_TEXT_HEIGHT,
  DEFAULT_TEXT_WIDTH,
  MIN_FIELD_HEIGHT,
  MIN_FIELD_WIDTH,
  normalizeMappings,
} from '../utils/templateFieldLayout';
import { isPdfBuffer, wrapImageBytesAsPdf, buildPdfjsSourceOptions } from '../utils/pdfSignatureUtils';

const TOOLS = [
  { id: 'select', label: 'Seleccionar', icon: MousePointer2, hint: 'Mover y redimensionar campos' },
  { id: 'text', label: 'Campo de texto', icon: Type, hint: 'Clic o arrastrá para colocar un dato' },
  { id: 'checkbox', label: 'Casilla', icon: CheckSquare, hint: 'Clic para colocar una casilla' },
  { id: 'static', label: 'Texto fijo', icon: Type, hint: 'Texto que no cambia por cliente' },
];

function fieldDisplayLabel(field, availableFields) {
  if (field.type === 'static' || field.isCustomText) {
    return field.customValue || field.fieldLabel || 'Texto fijo';
  }
  const match = availableFields.find((f) => f.id === (field.kommoFieldId || field.fieldId));
  return match?.label || field.fieldLabel || 'Sin dato';
}

function previewValue(field, client, getClientFieldValue) {
  if (field.type === 'static' || field.isCustomText) return field.customValue || '';
  const id = field.kommoFieldId || field.fieldId;
  if (!id) return '';
  return getClientFieldValue(client, id) || '';
}

export default function PdfTemplateDesigner({ template, client, onClose, onSaved }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState(null);
  const [availableFields, setAvailableFields] = useState([]);
  const [fields, setFields] = useState(() => normalizeMappings(template.field_mappings || []));
  const [selectedId, setSelectedId] = useState(null);
  const [tool, setTool] = useState('text');
  const [pageIndex, setPageIndex] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const [zoom, setZoom] = useState(1.15);
  const [showClientPreview, setShowClientPreview] = useState(Boolean(client));
  const [searchTerm, setSearchTerm] = useState('');
  const [dragRect, setDragRect] = useState(null);

  const canvasRef = useRef(null);
  const overlayRef = useRef(null);
  const pdfDocRef = useRef(null);
  const interactionRef = useRef(null);
  const dragRectRef = useRef(null);
  const getClientFieldValueRef = useRef(null);

  const selectedField = fields.find((f) => f.id === selectedId) || null;
  const pageFields = fields.filter((f) => (f.page || 0) === pageIndex);

  const relativePoint = useCallback((e) => {
    const el = overlayRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / (rect.width || 1))),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / (rect.height || 1))),
    };
  }, []);

  const updateField = useCallback((id, updates) => {
    setFields((prev) => prev.map((f) => (f.id === id ? { ...f, ...updates } : f)));
  }, []);

  const renderPage = useCallback(async (pdf, idx, scale) => {
    const page = await pdf.getPage(idx + 1);
    const viewport = page.getViewport({ scale });
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, canvas, viewport }).promise;
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const [{ getExtendedClientFields, loadTemplateBytes, getPdfFormFieldLayouts, getClientFieldValue }, { pdfjsLib }] = await Promise.all([
          import('../services/templateService'),
          import('../utils/pdfjs'),
        ]);
        getClientFieldValueRef.current = getClientFieldValue;
        const clientFields = await getExtendedClientFields();
        if (cancelled) return;
        setAvailableFields(clientFields);

        let bytes = await loadTemplateBytes(template.url_archivo);
        if (!isPdfBuffer(bytes)) {
          bytes = await wrapImageBytesAsPdf(bytes);
        }
        const loadingTask = pdfjsLib.getDocument(
          buildPdfjsSourceOptions(pdfjsLib, { data: new Uint8Array(bytes.slice(0)) }),
        );
        const pdf = await loadingTask.promise;
        if (cancelled) return;
        pdfDocRef.current = pdf;
        setPageCount(pdf.numPages);

        let nextFields = normalizeMappings(template.field_mappings || []);
        const hasVisual = nextFields.some((m) => m.x !== undefined && m.y !== undefined);
        if (!hasVisual) {
          const layouts = await getPdfFormFieldLayouts(template.url_archivo);
          if (layouts.length > 0) {
            nextFields = normalizeMappings(layouts.map((layout) => {
              const existing = (template.field_mappings || []).find((m) => m.pdfFieldName === layout.pdfFieldName);
              return {
                ...layout,
                ...(existing || {}),
                ...layout,
                fieldLabel: existing?.fieldLabel || layout.displayName || layout.pdfFieldName,
                fieldId: existing?.fieldId || existing?.kommoFieldId || null,
                kommoFieldId: existing?.kommoFieldId || existing?.fieldId || null,
                id: existing?.id,
              };
            }));
          }
        }
        if (!cancelled) setFields(nextFields);
      } catch (err) {
        console.error('[PdfTemplateDesigner] load error:', err);
        if (!cancelled) setError(err.message || 'No se pudo abrir el PDF.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [template]);

  useEffect(() => {
    const pdf = pdfDocRef.current;
    if (!pdf || loading) return;
    renderPage(pdf, pageIndex, zoom).catch((err) => {
      console.error('[PdfTemplateDesigner] render error:', err);
      toast.error('No se pudo dibujar la página del PDF.');
    });
  }, [pageIndex, zoom, loading, renderPage]);

  const placeFieldAt = useCallback((rect) => {
    const type = tool === 'checkbox' ? 'checkbox' : tool === 'static' ? 'static' : 'text';
    const next = createPlacedField({
      type,
      page: pageIndex,
      ...clampFieldRect(rect),
    });
    setFields((prev) => [...prev, next]);
    setSelectedId(next.id);
  }, [pageIndex, tool]);

  const handleOverlayPointerDown = (e) => {
    if (e.button !== 0) return;
    if (e.target !== overlayRef.current && !e.target.dataset?.overlay) return;
    const { x, y } = relativePoint(e);
    if (tool === 'select') {
      setSelectedId(null);
      return;
    }
    e.preventDefault();
    overlayRef.current?.setPointerCapture?.(e.pointerId);
    const initial = { startX: x, startY: y, x, y, width: 0, height: 0 };
    interactionRef.current = { mode: 'place', startX: x, startY: y };
    dragRectRef.current = initial;
    setDragRect(initial);
  };

  const startMove = (e, field) => {
    e.stopPropagation();
    e.preventDefault();
    setSelectedId(field.id);
    setTool('select');
    const { x, y } = relativePoint(e);
    overlayRef.current?.setPointerCapture?.(e.pointerId);
    interactionRef.current = {
      mode: 'move',
      id: field.id,
      offsetX: x - field.x,
      offsetY: y - field.y,
    };
  };

  const startResize = (e, field, corner) => {
    e.stopPropagation();
    e.preventDefault();
    setSelectedId(field.id);
    const { x, y } = relativePoint(e);
    overlayRef.current?.setPointerCapture?.(e.pointerId);
    interactionRef.current = {
      mode: 'resize',
      id: field.id,
      corner,
      startX: x,
      startY: y,
      orig: { x: field.x, y: field.y, width: field.width, height: field.height },
    };
  };

  const handleOverlayPointerMove = (e) => {
    const current = interactionRef.current;
    if (!current) return;
    const { x, y } = relativePoint(e);

    if (current.mode === 'place') {
      const nextRect = {
        startX: current.startX,
        startY: current.startY,
        x: Math.min(current.startX, x),
        y: Math.min(current.startY, y),
        width: Math.abs(x - current.startX),
        height: Math.abs(y - current.startY),
      };
      dragRectRef.current = nextRect;
      setDragRect(nextRect);
    } else if (current.mode === 'move') {
      setFields((prev) => prev.map((f) => {
        if (f.id !== current.id) return f;
        return { ...f, ...clampFieldRect({ ...f, x: x - current.offsetX, y: y - current.offsetY }) };
      }));
    } else if (current.mode === 'resize') {
      const orig = current.orig;
      let next = { ...orig };
      if (current.corner.includes('e')) next.width = orig.width + (x - current.startX);
      if (current.corner.includes('s')) next.height = orig.height + (y - current.startY);
      if (current.corner.includes('w')) {
        next.x = orig.x + (x - current.startX);
        next.width = orig.width - (x - current.startX);
      }
      if (current.corner.includes('n')) {
        next.y = orig.y + (y - current.startY);
        next.height = orig.height - (y - current.startY);
      }
      if (next.width < MIN_FIELD_WIDTH) next.width = MIN_FIELD_WIDTH;
      if (next.height < MIN_FIELD_HEIGHT) next.height = MIN_FIELD_HEIGHT;
      setFields((prev) => prev.map((f) => (f.id === current.id ? { ...f, ...clampFieldRect(next) } : f)));
    }
  };

  const finishInteraction = () => {
    const current = interactionRef.current;
    const liveDrag = dragRectRef.current;
    interactionRef.current = null;
    dragRectRef.current = null;
    setDragRect(null);
    if (!current || current.mode !== 'place' || !liveDrag) return;

    let { x, y, width, height, startX, startY } = liveDrag;
    if (width < MIN_FIELD_WIDTH && height < MIN_FIELD_HEIGHT) {
      if (tool === 'checkbox') {
        width = DEFAULT_CHECKBOX_SIZE;
        height = DEFAULT_CHECKBOX_SIZE;
      } else {
        width = DEFAULT_TEXT_WIDTH;
        height = DEFAULT_TEXT_HEIGHT;
      }
      x = Math.min(1 - width, Math.max(0, startX));
      y = Math.min(1 - height, Math.max(0, startY));
    }
    placeFieldAt({ x, y, width, height });
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setSelectedId(null);
        setTool('select');
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.preventDefault();
        setFields((prev) => prev.filter((f) => f.id !== selectedId));
        setSelectedId(null);
      }
      if (selectedId && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.preventDefault();
        const step = e.shiftKey ? 0.01 : 0.002;
        setFields((prev) => prev.map((f) => {
          if (f.id !== selectedId) return f;
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          return { ...f, ...clampFieldRect({ ...f, x: f.x + dx, y: f.y + dy }) };
        }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const { saveTemplateMapping } = await import('../services/templateService');
      const payload = normalizeMappings(fields).map((f) => ({
        ...f,
        fieldId: f.kommoFieldId || f.fieldId || null,
        kommoFieldId: f.kommoFieldId || f.fieldId || null,
      }));
      const result = await saveTemplateMapping(template.id, payload);
      if (result.error) {
        toast.error('Error guardando: ' + result.error);
      } else {
        toast.success('Plantilla guardada');
        if (onSaved) onSaved();
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDetectWithAI = async () => {
    setAnalyzing(true);
    try {
      const canvas = canvasRef.current;
      if (!canvas) throw new Error('La página todavía no está lista.');
      const { analyzeTemplateWithAI } = await import('../services/templateService');
      const detected = await analyzeTemplateWithAI(canvas.toDataURL('image/jpeg', 0.85));
      if (!detected.length) {
        toast('La IA no encontró campos en esta página.');
        return;
      }
      const placed = normalizeMappings(detected.map((d) => ({
        ...d,
        page: pageIndex,
        type: 'text',
        fieldId: d.fieldId,
        kommoFieldId: d.fieldId,
        fieldLabel: d.fieldLabel,
      })));
      setFields((prev) => [...prev, ...placed]);
      toast.success(`Se agregaron ${placed.length} campos detectados`);
    } catch (err) {
      toast.error(err.message || 'No se pudo analizar la página.');
    } finally {
      setAnalyzing(false);
    }
  };

  const assignDataField = (fieldId, dataId) => {
    const match = availableFields.find((f) => f.id === dataId);
    updateField(fieldId, {
      isCustomText: false,
      kommoFieldId: dataId,
      fieldId: dataId,
      fieldLabel: match?.label || dataId,
    });
  };

  const updateMappingChoice = (field, value) => {
    if (!value) {
      updateField(field.id, { kommoFieldId: null, fieldId: null, isCustomText: false, customValue: '' });
      return;
    }
    if (value === 'custom_text') {
      updateField(field.id, { isCustomText: true, customValue: field.customValue || '', kommoFieldId: null, fieldId: null, type: field.type === 'checkbox' ? 'checkbox' : 'static' });
      return;
    }
    assignDataField(field.id, value);
    if (field.type === 'static') updateField(field.id, { type: 'text', isCustomText: false });
  };

  const visibleMappings = fields.filter((field) => {
    if (!searchTerm.trim()) return true;
    const term = searchTerm.toLowerCase();
    const label = fieldDisplayLabel(field, availableFields).toLowerCase();
    return (
      label.includes(term)
      || String(field.pdfFieldName || '').toLowerCase().includes(term)
      || String(field.fieldLabel || '').toLowerCase().includes(term)
      || String(field.kommoFieldId || field.fieldId || '').toLowerCase().includes(term)
      || String(field.customValue || '').toLowerCase().includes(term)
    );
  });

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 9999,
      background: 'rgba(0,0,0,0.72)', backdropFilter: 'blur(8px)',
      display: 'flex', alignItems: 'stretch', justifyContent: 'center', padding: '0.75rem',
    }}>
      <div style={{
        background: 'var(--color-bg-base)', width: '100%', maxWidth: '1600px',
        borderRadius: 'var(--radius-lg)', display: 'flex', flexDirection: 'column',
        boxShadow: '0 25px 50px -12px rgba(0,0,0,0.5)', overflow: 'hidden',
      }}>
        <div style={{
          padding: '0.85rem 1.25rem', borderBottom: '1px solid var(--color-border)',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          background: 'var(--color-bg-elevated)', flexShrink: 0, gap: '1rem',
        }}>
          <div>
            <h2 style={{ fontSize: '1.05rem', fontWeight: 700, margin: 0, color: 'var(--color-text-primary)' }}>
              Enlazar campos y editar PDF
            </h2>
            <p style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)', margin: '0.2rem 0 0' }}>
              {template.nombre} · Mapeá cada campo a un dato del cliente y, si hace falta, colocá o mové los campos sobre el PDF.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary" onClick={handleDetectWithAI} disabled={analyzing || loading} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem' }}>
              {analyzing ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
              Detectar con IA
            </button>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.78rem', color: 'var(--color-text-secondary)' }}>
              <input type="checkbox" checked={showClientPreview} onChange={(e) => setShowClientPreview(e.target.checked)} />
              Ver datos del cliente
            </label>
            <button type="button" className="btn btn-ghost" onClick={onClose}>Cancelar</button>
            <button type="button" className="btn btn-primary" onClick={handleSave} disabled={saving || loading} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              Guardar Cambios
            </button>
          </div>
        </div>

        {loading ? (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-muted)' }}>
            <Loader2 size={40} className="animate-spin" color="var(--color-primary)" />
            <p style={{ marginTop: 12 }}>Abriendo PDF...</p>
          </div>
        ) : error ? (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 24, textAlign: 'center' }}>
            <p style={{ color: 'var(--color-danger)', fontWeight: 600 }}>{error}</p>
            <button type="button" className="btn btn-secondary" onClick={onClose} style={{ marginTop: 12 }}>Cerrar</button>
          </div>
        ) : (
          <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
            <aside style={{
              width: '42%', minWidth: 340, borderRight: '1px solid var(--color-border)', background: 'var(--color-bg-secondary)',
              display: 'flex', flexDirection: 'column', minHeight: 0, flexShrink: 0,
            }}>
              <div style={{ padding: '1rem 1.1rem', borderBottom: '1px solid var(--color-border)' }}>
                <div style={{ fontSize: '0.9rem', fontWeight: 700 }}>Mapeando {fields.length} campos</div>
                <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: 4, lineHeight: 1.45 }}>
                  Igual que antes: cada campo del PDF se enlaza a un dato del cliente. Los cambios se ven en el PDF de la derecha.
                </div>
                <div style={{ marginTop: 12, position: 'relative' }}>
                  <Search size={16} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--color-text-muted)' }} />
                  <input
                    className="form-input"
                    placeholder="Buscar campo por nombre PDF o valor mapeado..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    style={{ paddingLeft: 32 }}
                  />
                </div>
              </div>

              <div style={{ flex: 1, overflowY: 'auto', padding: '0.75rem' }}>
                {analyzing && fields.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--color-text-muted)' }}>
                    <Loader2 size={28} className="animate-spin" style={{ margin: '0 auto 0.75rem' }} />
                    Detectando campos...
                  </div>
                ) : visibleMappings.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '2rem 1rem', color: 'var(--color-text-muted)', fontSize: '0.85rem', lineHeight: 1.5 }}>
                    Todavía no hay campos. Usá las herramientas del PDF para colocar nombre, CPF y el resto de los datos, o detectalos con IA.
                  </div>
                ) : (
                  <div style={{ background: 'var(--color-bg-base)', borderRadius: 12, border: '1px solid var(--color-border)', overflow: 'hidden' }}>
                    <div style={{
                      display: 'flex', padding: '0.75rem 1rem', borderBottom: '1px solid var(--color-border)',
                      background: 'var(--color-bg-elevated)', fontSize: '0.72rem', fontWeight: 700,
                      color: 'var(--color-text-muted)', textTransform: 'uppercase',
                    }}>
                      <div style={{ flex: 1 }}>PDF</div>
                      <div style={{ flex: 1.4, paddingLeft: '0.75rem' }}>Dato</div>
                    </div>
                    {visibleMappings.map((field, idx) => {
                      const isMapped = Boolean(field.kommoFieldId || field.fieldId || field.customValue);
                      const isCustom = field.isCustomText || field.type === 'static';
                      return (
                        <div
                          key={field.id}
                          onClick={() => {
                            setSelectedId(field.id);
                            setPageIndex(field.page || 0);
                            setTool('select');
                          }}
                          style={{
                            display: 'flex', alignItems: 'flex-start', padding: '0.85rem 1rem',
                            borderBottom: idx === visibleMappings.length - 1 ? 'none' : '1px solid var(--color-border)',
                            background: field.id === selectedId ? 'rgba(59,130,246,0.08)' : (isMapped ? 'transparent' : 'rgba(239,68,68,0.03)'),
                            cursor: 'pointer',
                          }}
                        >
                          <div style={{ flex: 1, overflow: 'hidden', paddingRight: '0.75rem' }}>
                            <p style={{ margin: 0, fontSize: '0.82rem', fontWeight: 600, color: 'var(--color-text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {field.fieldLabel || fieldDisplayLabel(field, availableFields) || field.pdfFieldName}
                            </p>
                            <p style={{ margin: '0.2rem 0 0', fontSize: '0.65rem', color: 'var(--color-text-muted)' }}>
                              Pág. {(field.page || 0) + 1} · {field.type === 'checkbox' ? 'Casilla' : isCustom ? 'Texto fijo' : 'Texto'}
                            </p>
                          </div>
                          <div style={{ flex: 1.4, display: 'flex', flexDirection: 'column', gap: 6 }} onClick={(e) => e.stopPropagation()}>
                            <select
                              className="form-input"
                              value={isCustom ? 'custom_text' : (field.kommoFieldId || field.fieldId || '')}
                              onChange={(e) => updateMappingChoice(field, e.target.value)}
                              style={{ padding: '0.45rem 0.6rem', fontSize: '0.78rem', borderColor: isMapped ? 'var(--color-primary)' : 'var(--color-border)' }}
                            >
                              <option value="">-- Sin mapear --</option>
                              <optgroup label="Datos del Cliente">
                                {availableFields.map((cf) => (
                                  <option key={cf.id} value={cf.id}>{cf.label}</option>
                                ))}
                              </optgroup>
                              <optgroup label="Personalizado">
                                <option value="custom_text">Texto Fijo / Manual...</option>
                              </optgroup>
                            </select>
                            {isCustom && (
                              <input
                                className="form-input"
                                placeholder="Escribe un valor fijo..."
                                value={field.customValue || ''}
                                onChange={(e) => updateField(field.id, { customValue: e.target.value, isCustomText: true, fieldLabel: e.target.value })}
                                style={{ padding: '0.45rem 0.6rem', fontSize: '0.78rem' }}
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {selectedField && selectedField.type !== 'checkbox' && (
                  <div style={{ marginTop: 12, padding: '0.85rem', border: '1px solid var(--color-border)', borderRadius: 10, background: 'var(--color-bg-base)' }}>
                    <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 8 }}>Ajuste del campo seleccionado</div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                      <span style={{ fontSize: '0.75rem' }}>Letra</span>
                      <input
                        className="form-input"
                        type="number"
                        min={6}
                        max={36}
                        value={selectedField.fontSize || 11}
                        onChange={(e) => updateField(selectedField.id, { fontSize: Number(e.target.value) || 11 })}
                        style={{ width: 70 }}
                      />
                      {[
                        { id: 'left', icon: AlignLeft },
                        { id: 'center', icon: AlignCenter },
                        { id: 'right', icon: AlignRight },
                      ].map((opt) => {
                        const Icon = opt.icon;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => updateField(selectedField.id, { align: opt.id })}
                            style={{ padding: 6, borderColor: selectedField.align === opt.id ? 'var(--color-primary)' : undefined }}
                          >
                            <Icon size={14} />
                          </button>
                        );
                      })}
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.78rem' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(selectedField.multiline)}
                        onChange={(e) => updateField(selectedField.id, { multiline: e.target.checked })}
                      />
                      Varias líneas
                    </label>
                  </div>
                )}
              </div>
            </aside>

            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <div style={{
                display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
                padding: '0.6rem 0.85rem', borderBottom: '1px solid var(--color-border)', background: 'var(--color-bg-elevated)',
              }}>
                {TOOLS.map((item) => {
                  const Icon = item.icon;
                  const active = tool === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      title={item.hint}
                      onClick={() => setTool(item.id)}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 6, padding: '0.4rem 0.65rem',
                        borderRadius: 8, border: `1px solid ${active ? 'var(--color-primary)' : 'var(--color-border)'}`,
                        background: active ? 'rgba(59,130,246,0.12)' : 'var(--color-bg-base)',
                        color: 'var(--color-text-primary)', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 600,
                      }}
                    >
                      <Icon size={14} />
                      {item.label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  disabled={!selectedField}
                  onClick={() => {
                    if (!selectedField) return;
                    setFields((prev) => prev.filter((f) => f.id !== selectedField.id));
                    setSelectedId(null);
                  }}
                  className="btn btn-secondary"
                  style={{ padding: '0.4rem 0.65rem', fontSize: '0.75rem', color: selectedField ? 'var(--color-danger)' : undefined }}
                >
                  <Trash2 size={14} /> Borrar
                </button>
                <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setZoom((z) => Math.max(0.6, z - 0.15))} style={{ padding: 6 }} title="Alejar"><ZoomOut size={14} /></button>
                  <button type="button" className="btn btn-secondary" onClick={() => setZoom((z) => Math.min(2.4, z + 0.15))} style={{ padding: 6 }} title="Acercar"><ZoomIn size={14} /></button>
                  <button type="button" className="btn btn-secondary" disabled={pageIndex <= 0} onClick={() => setPageIndex((p) => Math.max(0, p - 1))} style={{ padding: 6 }}><ChevronLeft size={14} /></button>
                  <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>{pageIndex + 1} / {pageCount}</span>
                  <button type="button" className="btn btn-secondary" disabled={pageIndex >= pageCount - 1} onClick={() => setPageIndex((p) => Math.min(pageCount - 1, p + 1))} style={{ padding: 6 }}><ChevronRight size={14} /></button>
                </div>
              </div>

              <div style={{ flex: 1, overflow: 'auto', background: '#4b5563', padding: '1.25rem', display: 'flex', justifyContent: 'center' }}>
                <div style={{ position: 'relative', display: 'inline-block', boxShadow: '0 10px 30px rgba(0,0,0,0.35)' }}>
                  <canvas ref={canvasRef} style={{ display: 'block', background: '#fff' }} />
                  <div
                    ref={overlayRef}
                    data-overlay="true"
                    onPointerDown={handleOverlayPointerDown}
                    onPointerMove={handleOverlayPointerMove}
                    onPointerUp={finishInteraction}
                    onPointerCancel={finishInteraction}
                    style={{
                      position: 'absolute', inset: 0,
                      cursor: tool === 'select' ? 'default' : 'crosshair',
                      touchAction: 'none',
                    }}
                  >
                    {pageFields.map((field) => {
                      const selected = field.id === selectedId;
                      const value = showClientPreview && getClientFieldValueRef.current
                        ? previewValue(field, client, getClientFieldValueRef.current)
                        : '';
                      const label = value || fieldDisplayLabel(field, availableFields);
                      return (
                        <div
                          key={field.id}
                          onPointerDown={(e) => startMove(e, field)}
                          style={{
                            position: 'absolute',
                            left: `${field.x * 100}%`,
                            top: `${field.y * 100}%`,
                            width: `${field.width * 100}%`,
                            height: `${field.height * 100}%`,
                            border: selected ? '2px solid #2563eb' : '1.5px solid rgba(37,99,235,0.75)',
                            background: field.type === 'checkbox' ? 'rgba(37,99,235,0.12)' : 'rgba(59,130,246,0.16)',
                            boxSizing: 'border-box',
                            cursor: 'move',
                            overflow: 'hidden',
                            display: 'flex',
                            alignItems: field.type === 'checkbox' ? 'center' : 'flex-start',
                            justifyContent: field.align === 'center' || field.type === 'checkbox' ? 'center' : field.align === 'right' ? 'flex-end' : 'flex-start',
                            padding: field.type === 'checkbox' ? 0 : '1px 3px',
                            color: '#1e3a8a',
                            fontSize: Math.max(9, (field.fontSize || 11) * (zoom * 0.92)),
                            fontWeight: 600,
                            lineHeight: 1.15,
                            userSelect: 'none',
                          }}
                        >
                          {field.type === 'checkbox' ? (value ? '☑' : '☐') : label}
                          {selected && ['nw', 'ne', 'sw', 'se'].map((corner) => (
                            <span
                              key={corner}
                              onPointerDown={(e) => startResize(e, field, corner)}
                              style={{
                                position: 'absolute',
                                width: 9, height: 9, background: '#fff', border: '1.5px solid #2563eb', borderRadius: 2,
                                cursor: `${corner}-resize`,
                                top: corner.includes('n') ? -5 : 'auto',
                                bottom: corner.includes('s') ? -5 : 'auto',
                                left: corner.includes('w') ? -5 : 'auto',
                                right: corner.includes('e') ? -5 : 'auto',
                              }}
                            />
                          ))}
                        </div>
                      );
                    })}
                    {dragRect && (
                      <div
                        data-overlay="true"
                        style={{
                          position: 'absolute',
                          left: `${dragRect.x * 100}%`,
                          top: `${dragRect.y * 100}%`,
                          width: `${dragRect.width * 100}%`,
                          height: `${dragRect.height * 100}%`,
                          border: '1.5px dashed #2563eb',
                          background: 'rgba(37,99,235,0.12)',
                          pointerEvents: 'none',
                        }}
                      />
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
