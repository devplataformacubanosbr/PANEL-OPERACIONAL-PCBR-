import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle, Loader2 } from 'lucide-react';
import { getPublicFormulario, submitPublicFormulario } from '../services/formBuilderService';
import { toIsoDateValue, toSlashDateValue } from '../utils/formAnswerMapping';
import { resolveColorSelectValue } from '../utils/clientFieldParts';
import { useOrganization } from '../context/OrganizationContext';

export default function PublicClientForm({ token }) {
  const { organizationName } = useOrganization();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [form, setForm] = useState(null);
  const [values, setValues] = useState({});

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const data = await getPublicFormulario(token);
        if (cancelled) return;
        if (!data?.success) {
          setError(data?.error || 'No se pudo abrir el formulario');
          setForm(null);
          return;
        }
        setForm(data);
        const initial = {};
        (data.campos || []).forEach((campo) => {
          const raw = data.valores?.[campo.id] || '';
          if (campo.tipo === 'date') {
            initial[campo.id] = toIsoDateValue(raw);
            return;
          }
          if (campo.tipo === 'select') {
            const options = (campo.opciones || []).map((opt) => (
              typeof opt === 'string' ? { value: opt, label: opt } : opt
            ));
            if (campo.destino === 'sexo') {
              const upper = String(raw).trim().toUpperCase();
              if (upper.startsWith('MASC')) initial[campo.id] = options.find((o) => /masculino/i.test(o.value))?.value || raw;
              else if (upper.startsWith('FEM')) initial[campo.id] = options.find((o) => /femin/i.test(o.value))?.value || raw;
              else initial[campo.id] = raw;
              return;
            }
            if (String(campo.destino || '').startsWith('color_de_')) {
              initial[campo.id] = resolveColorSelectValue(raw, options) || raw;
              return;
            }
          }
          initial[campo.id] = raw;
        });
        setValues(initial);
        if (String(data.estado || '').toLowerCase() === 'completado') {
          setDone(true);
        }
      } catch (err) {
        if (!cancelled) setError(err.message || 'No se pudo abrir el formulario');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [token]);

  const campos = useMemo(() => (Array.isArray(form?.campos) ? form.campos : []), [form]);

  const handleChange = (id, value) => {
    setValues((prev) => ({ ...prev, [id]: value }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const payload = {};
      campos.forEach((campo) => {
        const raw = values[campo.id] || '';
        payload[campo.id] = campo.tipo === 'date' ? toSlashDateValue(raw) : raw;
      });
      const data = await submitPublicFormulario(token, payload);
      if (!data?.success) {
        setError(data?.error || 'No se pudo enviar el formulario');
        return;
      }
      setDone(true);
    } catch (err) {
      setError(err.message || 'No se pudo enviar el formulario');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', background: 'var(--color-bg-canvas)', color: 'var(--color-text-primary)', padding: '2rem 1rem' }}>
      <div style={{ maxWidth: 720, margin: '0 auto' }}>
        <div style={{ marginBottom: '1.5rem' }}>
          <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: '0.35rem' }}>
            {organizationName || 'Formulario'}
          </div>
          <h1 style={{ margin: 0, fontSize: '1.6rem' }}>{form?.titulo || 'Formulario'}</h1>
          {form?.descripcion && (
            <p style={{ margin: '0.5rem 0 0', color: 'var(--color-text-secondary)' }}>{form.descripcion}</p>
          )}
        </div>

        <div className="glass-panel" style={{ padding: '1.5rem' }}>
          {loading ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', color: 'var(--color-text-muted)' }}>
              <Loader2 size={18} className="animate-spin" /> Cargando formulario...
            </div>
          ) : error && !form ? (
            <div style={{ color: 'var(--color-danger)' }}>{error}</div>
          ) : done ? (
            <div style={{ textAlign: 'center', padding: '1.5rem 0' }}>
              <CheckCircle size={36} color="var(--color-success)" />
              <h2 style={{ margin: '0.8rem 0 0.4rem' }}>Formulario enviado</h2>
              <p style={{ margin: 0, color: 'var(--color-text-secondary)' }}>
                Gracias. Ya recibimos tus datos y se usarán para completar tus documentos.
              </p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {form?.cliente_nombre && (
                <div style={{ fontSize: '0.9rem', color: 'var(--color-text-secondary)' }}>
                  Cliente: <strong>{form.cliente_nombre}</strong>
                </div>
              )}
              {campos.map((campo) => (
                <label key={campo.id} style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>
                    {campo.label}{campo.requerido ? ' *' : ''}
                  </span>
                  {campo.tipo === 'textarea' ? (
                    <textarea
                      className="form-input"
                      rows={3}
                      required={Boolean(campo.requerido)}
                      value={values[campo.id] || ''}
                      onChange={(e) => handleChange(campo.id, e.target.value)}
                    />
                  ) : campo.tipo === 'select' ? (
                    <select
                      className="form-input"
                      required={Boolean(campo.requerido)}
                      value={values[campo.id] || ''}
                      onChange={(e) => handleChange(campo.id, e.target.value)}
                    >
                      <option value="">Selecciona...</option>
                      {(campo.opciones || []).map((opt) => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      className="form-input"
                      type={campo.tipo === 'date' || campo.tipo === 'email' || campo.tipo === 'tel' || campo.tipo === 'number' ? campo.tipo : 'text'}
                      required={Boolean(campo.requerido)}
                      value={values[campo.id] || ''}
                      onChange={(e) => handleChange(campo.id, e.target.value)}
                    />
                  )}
                </label>
              ))}
              {error && <div style={{ color: 'var(--color-danger)', fontSize: '0.9rem' }}>{error}</div>}
              <button className="btn btn-primary" type="submit" disabled={saving}>
                {saving ? 'Enviando...' : 'Enviar formulario'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
