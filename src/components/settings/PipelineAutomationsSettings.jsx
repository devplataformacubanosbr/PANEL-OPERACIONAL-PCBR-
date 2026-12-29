import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getPipelines,
  getPipelineStages,
  getStageAutomations,
  createAutomation,
  updateAutomation,
  deleteAutomation,
} from '../../services/pipelineService';
import { getOperarios, getEtiquetas } from '../../services/tramitesService';
import { getAiWorkflows } from '../../services/workflowService';

const ACTION_LABELS = {
  mensaje: 'Enviar mensaje',
  mover_etapa: 'Mover a otra etapa',
  webhook: 'Disparar webhook',
  operario: 'Asignar operario',
  etiqueta: 'Agregar etiqueta',
  ia: 'Ejecutar bot IA',
};

const emptyForm = {
  tipo_accion: 'mensaje',
  mensaje_texto: '',
  etapa_destino_id: '',
  webhook_url: '',
  operario_nombre: '',
  etiqueta_id: '',
  ia_workflow_id: '',
  servicio: '',
};

export default function PipelineAutomationsSettings() {
  const [pipelines, setPipelines] = useState([]);
  const [pipelineId, setPipelineId] = useState('');
  const [stages, setStages] = useState([]);
  const [stageId, setStageId] = useState('');
  const [automations, setAutomations] = useState([]);
  const [operarios, setOperarios] = useState([]);
  const [etiquetas, setEtiquetas] = useState([]);
  const [workflows, setWorkflows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(emptyForm);

  useEffect(() => {
    Promise.all([getPipelines(), getOperarios(), getEtiquetas(), getAiWorkflows().catch(() => [])])
      .then(([pipes, ops, tags, bots]) => {
        setPipelines(pipes);
        setOperarios(ops);
        setEtiquetas(tags);
        setWorkflows(bots || []);
        if (pipes[0]) setPipelineId(pipes[0].id);
      })
      .catch((err) => {
        console.error('[PipelineAutomationsSettings] Error cargando catálogos:', err);
        toast.error('No se pudieron cargar las automatizaciones');
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!pipelineId) return;
    getPipelineStages(pipelineId)
      .then((rows) => {
        setStages(rows);
        setStageId(rows[0]?.id || '');
      })
      .catch(() => toast.error('No se pudieron cargar las etapas'));
  }, [pipelineId]);

  const reloadAutomations = async (id = stageId) => {
    if (!id) {
      setAutomations([]);
      return;
    }
    const rows = await getStageAutomations(id);
    setAutomations(rows);
  };

  useEffect(() => {
    reloadAutomations(stageId).catch(() => toast.error('No se pudieron cargar las reglas de la etapa'));
  }, [stageId]);

  const currentStage = useMemo(() => stages.find((s) => s.id === stageId), [stages, stageId]);

  const handleCreate = async () => {
    if (!pipelineId || !stageId) return;
    setSaving(true);
    try {
      await createAutomation({
        pipeline_id: pipelineId,
        stage_id: stageId,
        tipo_accion: form.tipo_accion,
        mensaje_texto: form.mensaje_texto || null,
        etapa_destino_id: form.etapa_destino_id || null,
        webhook_url: form.webhook_url || null,
        operario_nombre: form.operario_nombre || null,
        etiqueta_id: form.etiqueta_id || null,
        ia_workflow_id: form.ia_workflow_id || null,
        condiciones: form.servicio.trim() ? { servicios: [form.servicio.trim().toUpperCase()] } : {},
      });
      setForm(emptyForm);
      await reloadAutomations();
      toast.success('Automatización creada');
    } catch (err) {
      console.error('[PipelineAutomationsSettings] Error creando:', err);
      toast.error(err.message || 'No se pudo crear la automatización');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (row) => {
    try {
      await updateAutomation(row.id, { activo: !row.activo });
      await reloadAutomations();
    } catch (err) {
      toast.error(err.message || 'No se pudo actualizar la regla');
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('¿Eliminar esta automatización?')) return;
    try {
      await deleteAutomation(id);
      await reloadAutomations();
    } catch (err) {
      toast.error(err.message || 'No se pudo eliminar la regla');
    }
  };

  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--color-text-secondary)' }}>
        <Loader2 className="animate-spin" size={16} /> Cargando automatizaciones...
      </div>
    );
  }

  return (
    <div>
      <h2 style={{ margin: '0 0 0.35rem', fontSize: '1.25rem' }}>Automatizaciones de pipeline</h2>
      <p style={{ margin: '0 0 1.25rem', color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>
        Cuando un trámite entra a una etapa, se ejecutan estas reglas: mensaje, movimiento, asignación o bot.
      </p>

      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1.25rem' }}>
        <select className="form-input" value={pipelineId} onChange={(e) => setPipelineId(e.target.value)}>
          {pipelines.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
        </select>
        <select className="form-input" value={stageId} onChange={(e) => setStageId(e.target.value)}>
          {stages.map((s) => <option key={s.id} value={s.id}>{s.nombre}{s.codigo ? ` (${s.codigo})` : ''}</option>)}
        </select>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginBottom: '1.5rem' }}>
        {automations.length === 0 && (
          <div style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
            {currentStage ? `No hay reglas para ${currentStage.nombre}.` : 'Elegí una etapa.'}
          </div>
        )}
        {automations.map((row) => (
          <div key={row.id} className="glass-panel" style={{ padding: '0.85rem 1rem', display: 'flex', justifyContent: 'space-between', gap: '0.75rem', alignItems: 'center' }}>
            <div>
              <div style={{ fontWeight: 600 }}>{ACTION_LABELS[row.tipo_accion] || row.tipo_accion}</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
                {row.mensaje_texto || row.webhook_url || row.operario_nombre || (row.condiciones?.servicios || []).join(', ') || 'Sin detalle'}
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.4rem' }}>
              <button className={`btn ${row.activo ? 'btn-primary' : 'btn-secondary'}`} onClick={() => toggleActive(row)} style={{ fontSize: '0.75rem' }}>
                {row.activo ? 'Activa' : 'Pausada'}
              </button>
              <button className="btn btn-ghost" onClick={() => handleDelete(row.id)} style={{ color: 'var(--color-danger)' }}>
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="glass-panel" style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        <strong>Nueva regla para {currentStage?.nombre || 'la etapa'}</strong>
        <select className="form-input" value={form.tipo_accion} onChange={(e) => setForm((prev) => ({ ...prev, tipo_accion: e.target.value }))}>
          {Object.entries(ACTION_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        {form.tipo_accion === 'mensaje' && (
          <textarea className="form-input" rows={3} placeholder="Hola {nombre}, ..." value={form.mensaje_texto} onChange={(e) => setForm((prev) => ({ ...prev, mensaje_texto: e.target.value }))} />
        )}
        {form.tipo_accion === 'mover_etapa' && (
          <select className="form-input" value={form.etapa_destino_id} onChange={(e) => setForm((prev) => ({ ...prev, etapa_destino_id: e.target.value }))}>
            <option value="">Etapa destino</option>
            {stages.filter((s) => s.id !== stageId).map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
        )}
        {form.tipo_accion === 'webhook' && (
          <input className="form-input" placeholder="https://..." value={form.webhook_url} onChange={(e) => setForm((prev) => ({ ...prev, webhook_url: e.target.value }))} />
        )}
        {form.tipo_accion === 'operario' && (
          <select className="form-input" value={form.operario_nombre} onChange={(e) => setForm((prev) => ({ ...prev, operario_nombre: e.target.value }))}>
            <option value="">Operario</option>
            {operarios.map((op) => <option key={op.id} value={op.nombre}>{op.nombre}</option>)}
          </select>
        )}
        {form.tipo_accion === 'etiqueta' && (
          <select className="form-input" value={form.etiqueta_id} onChange={(e) => setForm((prev) => ({ ...prev, etiqueta_id: e.target.value }))}>
            <option value="">Etiqueta</option>
            {etiquetas.map((tag) => <option key={tag.id} value={tag.id}>{tag.nombre}</option>)}
          </select>
        )}
        {form.tipo_accion === 'ia' && (
          <select className="form-input" value={form.ia_workflow_id} onChange={(e) => setForm((prev) => ({ ...prev, ia_workflow_id: e.target.value }))}>
            <option value="">Bot IA</option>
            {workflows.map((wf) => <option key={wf.id} value={wf.id}>{wf.nombre}</option>)}
          </select>
        )}
        <input className="form-input" placeholder="Filtrar por servicio (opcional)" value={form.servicio} onChange={(e) => setForm((prev) => ({ ...prev, servicio: e.target.value }))} />
        <button className="btn btn-primary" onClick={handleCreate} disabled={saving} style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
          {saving ? <Loader2 className="animate-spin" size={16} /> : <Plus size={16} />}
          Agregar regla
        </button>
      </div>
    </div>
  );
}
