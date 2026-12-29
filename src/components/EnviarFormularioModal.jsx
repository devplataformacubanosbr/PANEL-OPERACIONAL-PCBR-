import { useEffect, useState } from 'react';
import { Copy, Check, Loader2, Link2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  buildFormLinkMessage,
  createFormEnvio,
  listFormDefiniciones,
  normalizeLeadId,
} from '../services/formBuilderService';

export default function EnviarFormularioModal({ onClose, onOpenClient }) {
  const [idLead, setIdLead] = useState('');
  const [definicionId, setDefinicionId] = useState('');
  const [definiciones, setDefiniciones] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    listFormDefiniciones({ onlyActive: true })
      .then((rows) => {
        setDefiniciones(rows || []);
        if (rows?.[0]?.id) setDefinicionId(rows[0].id);
      })
      .catch((err) => toast.error(err.message || 'No se pudieron cargar los formularios'))
      .finally(() => setLoading(false));
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const leadId = normalizeLeadId(idLead);
    if (!leadId) {
      toast.error('Ingresa el ID de lead de Kommo');
      return;
    }
    if (!definicionId) {
      toast.error('Crea un formulario en Configuración > Formularios');
      return;
    }
    setSaving(true);
    try {
      const envio = await createFormEnvio({ definicionId, idLead: leadId });
      const mensaje = buildFormLinkMessage({
        nombreFormulario: envio.definicion?.nombre || 'formulario',
        url: envio.url,
        clienteNombre: envio.cliente?.nombre,
      });
      setResult({ ...envio, mensaje });
      await navigator.clipboard.writeText(mensaje);
      toast.success('Enlace copiado. Cuando responda, los datos quedan en el trámite de este lead.');
    } catch (err) {
      toast.error(err.message || 'No se pudo crear el enlace');
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (!result?.mensaje) return;
    await navigator.clipboard.writeText(result.mensaje);
    setCopied(true);
    toast.success('Mensaje copiado');
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 10000,
      background: 'rgba(15,23,42,0.55)', backdropFilter: 'blur(6px)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.25rem',
    }}>
      <div style={{
        width: '100%', maxWidth: '560px', background: 'var(--color-bg-base, #fff)',
        borderRadius: '16px', border: '1px solid var(--color-border)',
        boxShadow: '0 25px 50px -12px rgba(0,0,0,0.35)', overflow: 'hidden',
      }}>
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '1rem 1.25rem', borderBottom: '1px solid var(--color-border)',
        }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700 }}>Enviar formulario</h2>
            <p style={{ margin: '0.2rem 0 0', fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>
              ID de lead, enlace y datos atribuidos al trámite cuando responda
            </p>
          </div>
          <button className="btn btn-ghost" onClick={onClose} style={{ padding: '0.4rem' }} aria-label="Cerrar">
            <X size={18} />
          </button>
        </div>

        {!result ? (
          <form onSubmit={handleSubmit} style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.8rem', fontWeight: 600 }}>
              ID de lead
              <input
                className="form-input"
                value={idLead}
                onChange={(e) => setIdLead(e.target.value)}
                placeholder="Ej. 24829096"
                autoFocus
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.8rem', fontWeight: 600 }}>
              Formulario
              <select
                className="form-input"
                value={definicionId}
                onChange={(e) => setDefinicionId(e.target.value)}
                disabled={loading}
              >
                {definiciones.map((definicion) => (
                  <option key={definicion.id} value={definicion.id}>{definicion.nombre}</option>
                ))}
              </select>
            </label>

            <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
              El cliente todavía no tiene que existir en el panel. Cuando complete el formulario, los datos se guardan en la ficha y en el trámite de este lead.
            </p>

            <button className="btn btn-primary" type="submit" disabled={saving || loading} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}>
              {saving ? <Loader2 size={16} className="animate-spin" /> : <Link2 size={16} />}
              Generar enlace
            </button>
          </form>
        ) : (
          <div style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            <div style={{ fontSize: '0.9rem' }}>
              <strong>Lead {result.id_lead}</strong>
              <div style={{ color: 'var(--color-text-secondary)', marginTop: '0.25rem' }}>
                {result.definicion?.nombre}
                {result.cliente?.nombre ? ` · ${result.cliente.nombre}` : ' · se creará la ficha y el trámite al responder'}
              </div>
            </div>
            <textarea
              className="form-input"
              readOnly
              value={result.mensaje}
              rows={5}
              style={{ fontFamily: 'inherit', resize: 'vertical' }}
            />
            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              {result.cliente?.id && (
                <button className="btn btn-secondary" type="button" onClick={() => onOpenClient?.(result.cliente.id, result.cliente.nombre)}>
                  Abrir ficha
                </button>
              )}
              <button className="btn btn-primary" type="button" onClick={handleCopy} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                {copied ? <Check size={16} /> : <Copy size={16} />}
                Copiar mensaje
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
