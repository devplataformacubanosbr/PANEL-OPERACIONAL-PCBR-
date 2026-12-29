import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Save, Trash2, Wand2, ArrowUp, ArrowDown } from 'lucide-react';
import toast from 'react-hot-toast';
import { LoadingSpinner } from '../LoadingSpinner';
import { getAllCatalogoTramites } from '../../services/tramitesService';
import { getTemplates } from '../../services/templateService';
import { supabase } from '../../supabaseClient';
import {
  deleteFormDefinicion,
  listFormDefiniciones,
  saveFormDefinicion,
} from '../../services/formBuilderService';
import {
  buildQuestionsFromMappings,
  inferQuestionFromFieldId,
  slugifyQuestionId,
} from '../../utils/formAnswerMapping';
import { AVAILABLE_CLIENT_FIELDS } from '../../services/templateService';

const EMPTY_FORM = {
  id: null,
  nombre: '',
  descripcion: '',
  tramite_id: '',
  plantilla_ids: [],
  campos: [],
  activo: true,
};

const TIPOS = [
  { value: 'text', label: 'Texto' },
  { value: 'textarea', label: 'Texto largo' },
  { value: 'date', label: 'Fecha' },
  { value: 'select', label: 'Lista' },
  { value: 'email', label: 'Email' },
  { value: 'tel', label: 'Teléfono' },
  { value: 'number', label: 'Número' },
];

export default function FormBuilderSettings() {
  const [forms, setForms] = useState([]);
  const [tramites, setTramites] = useState([]);
  const [plantillas, setPlantillas] = useState([]);
  const [customFields, setCustomFields] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState(EMPTY_FORM);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [defs, cats, tmpls, camposRes] = await Promise.all([
        listFormDefiniciones(),
        getAllCatalogoTramites(),
        getTemplates(),
        supabase.from('config_campos_clientes').select('identificador, nombre_campo').eq('activo', true),
      ]);
      setForms(defs);
      setTramites((cats || []).filter((t) => !t.fastop_tipo));
      setPlantillas(tmpls.data || []);
      setCustomFields(camposRes.data || []);
    } catch (err) {
      console.error(err);
      toast.error('No se pudieron cargar los formularios');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const destinoOptions = useMemo(() => {
    const seen = new Set();
    const options = [];
    const push = (id, label) => {
      if (!id || seen.has(id) || id.includes(':')) return;
      seen.add(id);
      options.push({ id, label });
    };
    AVAILABLE_CLIENT_FIELDS.forEach((field) => push(field.id, field.label));
    customFields.forEach((field) => push(field.identificador, field.nombre_campo));
    const tramite = tramites.find((t) => String(t.id) === String(draft.tramite_id));
    (tramite?.campos_config || []).forEach((campo) => {
      push(`custom:${campo.id}`, `[Trámite] ${campo.label || campo.id}`);
    });
    return options;
  }, [customFields, tramites, draft.tramite_id]);

  const startNew = () => setDraft({ ...EMPTY_FORM, campos: [] });

  const editForm = (form) => {
    setDraft({
      id: form.id,
      nombre: form.nombre || '',
      descripcion: form.descripcion || '',
      tramite_id: form.tramite_id || '',
      plantilla_ids: form.plantilla_ids || [],
      campos: Array.isArray(form.campos) ? form.campos : [],
      activo: form.activo !== false,
    });
  };

  const updateCampo = (index, patch) => {
    setDraft((prev) => ({
      ...prev,
      campos: prev.campos.map((campo, i) => (i === index ? { ...campo, ...patch } : campo)),
    }));
  };

  const moveCampo = (index, dir) => {
    setDraft((prev) => {
      const next = [...prev.campos];
      const target = index + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return { ...prev, campos: next };
    });
  };

  const addCampo = () => {
    setDraft((prev) => ({
      ...prev,
      campos: [
        ...prev.campos,
        {
          id: `campo_${prev.campos.length + 1}`,
          label: 'Nueva pregunta',
          tipo: 'text',
          requerido: false,
          destino: '',
        },
      ],
    }));
  };

  const generateFromTemplates = () => {
    const selected = plantillas.filter((p) => draft.plantilla_ids.includes(p.id));
    if (selected.length === 0) {
      toast.error('Selecciona al menos una plantilla');
      return;
    }
    const mappings = selected.flatMap((p) => p.field_mappings || []);
    const generated = buildQuestionsFromMappings(mappings);
    const tramite = tramites.find((t) => String(t.id) === String(draft.tramite_id));
    (tramite?.campos_config || []).forEach((campo) => {
      const question = inferQuestionFromFieldId(`custom:${campo.id}`, { label: campo.label, requerido: true });
      if (question && !generated.some((q) => q.destino === question.destino)) {
        generated.push(question);
      }
    });
    if (generated.length === 0) {
      toast.error('Esas plantillas no tienen campos mapeados');
      return;
    }
    setDraft((prev) => ({ ...prev, campos: generated }));
    toast.success(`Se generaron ${generated.length} preguntas`);
  };

  const handleSave = async () => {
    if (!draft.nombre.trim()) {
      toast.error('El nombre del formulario es obligatorio');
      return;
    }
    if (!draft.campos.length) {
      toast.error('Agrega al menos una pregunta');
      return;
    }
    setSaving(true);
    try {
      const saved = await saveFormDefinicion({
        ...draft,
        tramite_id: draft.tramite_id ? Number(draft.tramite_id) : null,
        campos: draft.campos.map((campo, index) => ({
          ...campo,
          id: campo.id || slugifyQuestionId(campo.label, `campo_${index + 1}`),
          opciones: campo.tipo === 'select'
            ? String(campo.opcionesText ?? (campo.opciones || []).join(', '))
              .split(',')
              .map((opt) => opt.trim())
              .filter(Boolean)
            : campo.opciones,
        })),
      });
      toast.success('Formulario guardado');
      await loadAll();
      editForm(saved);
    } catch (err) {
      console.error(err);
      toast.error(err.message || 'No se pudo guardar');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!draft.id) return;
    if (!window.confirm('¿Eliminar este formulario?')) return;
    try {
      await deleteFormDefinicion(draft.id);
      toast.success('Formulario eliminado');
      setDraft(EMPTY_FORM);
      await loadAll();
    } catch (err) {
      toast.error(err.message || 'No se pudo eliminar');
    }
  };

  if (loading) {
    return <div style={{ padding: '2rem' }}><LoadingSpinner /></div>;
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: '1.25rem', minHeight: '70vh' }}>
      <div className="glass-panel" style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
        <button className="btn btn-primary btn-sm" onClick={startNew}>
          <Plus size={14} /> Nuevo formulario
        </button>
        {forms.map((form) => (
          <button
            key={form.id}
            className={`btn btn-sm ${draft.id === form.id ? 'btn-primary' : 'btn-ghost'}`}
            style={{ justifyContent: 'flex-start', textAlign: 'left' }}
            onClick={() => editForm(form)}
          >
            {form.nombre}
          </button>
        ))}
      </div>

      <div className="glass-panel" style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
          <label>
            <div style={{ fontSize: '0.8rem', marginBottom: 4 }}>Nombre</div>
            <input className="form-input" value={draft.nombre} onChange={(e) => setDraft({ ...draft, nombre: e.target.value })} />
          </label>
          <label>
            <div style={{ fontSize: '0.8rem', marginBottom: 4 }}>Trámite</div>
            <select className="form-input" value={draft.tramite_id} onChange={(e) => setDraft({ ...draft, tramite_id: e.target.value })}>
              <option value="">Sin trámite</option>
              {tramites.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
            </select>
          </label>
        </div>
        <label>
          <div style={{ fontSize: '0.8rem', marginBottom: 4 }}>Descripción</div>
          <textarea className="form-input" rows={2} value={draft.descripcion} onChange={(e) => setDraft({ ...draft, descripcion: e.target.value })} />
        </label>

        <div>
          <div style={{ fontSize: '0.8rem', marginBottom: 6 }}>Plantillas que se rellenan con estas respuestas</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            {plantillas.map((plantilla) => {
              const checked = draft.plantilla_ids.includes(plantilla.id);
              return (
                <label key={plantilla.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', border: '1px solid var(--color-border)', borderRadius: 8, padding: '0.35rem 0.55rem' }}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => {
                      setDraft((prev) => ({
                        ...prev,
                        plantilla_ids: checked
                          ? prev.plantilla_ids.filter((id) => id !== plantilla.id)
                          : [...prev.plantilla_ids, plantilla.id],
                      }));
                    }}
                  />
                  {plantilla.nombre}
                </label>
              );
            })}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button className="btn btn-secondary btn-sm" onClick={generateFromTemplates}>
            <Wand2 size={14} /> Generar preguntas desde plantillas
          </button>
          <button className="btn btn-secondary btn-sm" onClick={addCampo}>
            <Plus size={14} /> Agregar pregunta
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {draft.campos.map((campo, index) => (
            <div key={`${campo.id}-${index}`} style={{ border: '1px solid var(--color-border)', borderRadius: 10, padding: '0.8rem', display: 'grid', gap: '0.5rem' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 0.8fr 1.2fr auto', gap: '0.5rem' }}>
                <input className="form-input" value={campo.label} onChange={(e) => updateCampo(index, { label: e.target.value, id: campo.id || slugifyQuestionId(e.target.value) })} />
                <select className="form-input" value={campo.tipo} onChange={(e) => updateCampo(index, { tipo: e.target.value })}>
                  {TIPOS.map((tipo) => <option key={tipo.value} value={tipo.value}>{tipo.label}</option>)}
                </select>
                <select className="form-input" value={campo.destino || ''} onChange={(e) => updateCampo(index, { destino: e.target.value })}>
                  <option value="">No mapear</option>
                  {destinoOptions.map((opt) => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
                </select>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button className="btn btn-ghost btn-sm" onClick={() => moveCampo(index, -1)}><ArrowUp size={14} /></button>
                  <button className="btn btn-ghost btn-sm" onClick={() => moveCampo(index, 1)}><ArrowDown size={14} /></button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setDraft((prev) => ({ ...prev, campos: prev.campos.filter((_, i) => i !== index) }))}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem' }}>
                  <input type="checkbox" checked={Boolean(campo.requerido)} onChange={(e) => updateCampo(index, { requerido: e.target.checked })} />
                  Obligatoria
                </label>
                {campo.tipo === 'select' && (
                  <input
                    className="form-input"
                    placeholder="Opciones separadas por coma"
                    value={campo.opcionesText ?? (campo.opciones || []).join(', ')}
                    onChange={(e) => updateCampo(index, { opcionesText: e.target.value })}
                  />
                )}
              </div>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
            <Save size={14} /> {saving ? 'Guardando...' : 'Guardar formulario'}
          </button>
          {draft.id && (
            <button className="btn btn-ghost" onClick={handleDelete} style={{ color: 'var(--color-danger)' }}>
              <Trash2 size={14} /> Eliminar
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
