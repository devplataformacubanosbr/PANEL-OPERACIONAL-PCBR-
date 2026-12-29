import { useEffect, useState } from 'react';
import { Copy, Check, Loader2, Smartphone, X } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getPortalClientesUrl,
  listarTramitesAltaRapida,
  prepararAltaRapida,
  savePortalClientesUrl,
} from '../services/altaRapidaService';

export default function AltaRapidaModal({ onClose, onOpenClient }) {
  const [idKommo, setIdKommo] = useState('');
  const [servicio, setServicio] = useState('');
  const [tramites, setTramites] = useState([]);
  const [portalUrl, setPortalUrl] = useState('');
  const [loadingCatalogo, setLoadingCatalogo] = useState(true);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    Promise.all([listarTramitesAltaRapida(), getPortalClientesUrl()])
      .then(([rows, url]) => {
        setTramites(rows || []);
        if (rows?.[0]?.nombre) setServicio(rows[0].nombre);
        if (url) setPortalUrl(url);
      })
      .catch((err) => toast.error(err.message || 'No se pudo cargar el catálogo'))
      .finally(() => setLoadingCatalogo(false));
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (portalUrl.trim()) {
        await savePortalClientesUrl(portalUrl);
      }
      const prepared = await prepararAltaRapida({ idKommo, servicio });
      setResult(prepared);
      if (!prepared.portalUrl) {
        toast('Guarda la URL de la app para incluir el enlace en el mensaje');
      } else {
        toast.success(prepared.created ? 'Cliente creado y acceso generado' : 'Acceso generado');
      }
    } catch (err) {
      toast.error(err.message || 'No se pudo preparar el alta');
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
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700 }}>Alta rápida a la app</h2>
            <p style={{ margin: '0.2rem 0 0', fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>
              ID Kommo, trámite, usuario y enlace para el cliente
            </p>
          </div>
          <button className="btn btn-ghost" onClick={onClose} style={{ padding: '0.4rem' }} aria-label="Cerrar">
            <X size={18} />
          </button>
        </div>

        {!result ? (
          <form onSubmit={handleSubmit} style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.8rem', fontWeight: 600 }}>
              ID de Kommo
              <input
                className="form-input"
                value={idKommo}
                onChange={(e) => setIdKommo(e.target.value)}
                placeholder="Ej. 23314228"
                autoFocus
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.8rem', fontWeight: 600 }}>
              Trámite
              <select
                className="form-input"
                value={servicio}
                onChange={(e) => setServicio(e.target.value)}
                disabled={loadingCatalogo}
              >
                {tramites.map((tramite) => (
                  <option key={tramite.id} value={tramite.nombre}>{tramite.nombre}</option>
                ))}
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.8rem', fontWeight: 600 }}>
              URL de la app del cliente
              <input
                className="form-input"
                type="url"
                value={portalUrl}
                onChange={(e) => setPortalUrl(e.target.value)}
                placeholder="https://tu-app-clientes.com"
              />
            </label>

            <button className="btn btn-primary" type="submit" disabled={saving || loadingCatalogo} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}>
              {saving ? <Loader2 size={16} className="animate-spin" /> : <Smartphone size={16} />}
              Generar acceso y formulario
            </button>
          </form>
        ) : (
          <div style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            <div style={{ fontSize: '0.9rem' }}>
              <strong>{result.cliente.nombre}</strong>
              <div style={{ color: 'var(--color-text-secondary)', marginTop: '0.25rem' }}>
                {result.entrada.servicio} · {result.credenciales.numero_cliente} · clave {result.credenciales.clave_acceso}
              </div>
            </div>
            <textarea
              className="form-input"
              readOnly
              value={result.mensaje}
              rows={10}
              style={{ fontFamily: 'inherit', resize: 'vertical' }}
            />
            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <button className="btn btn-secondary" type="button" onClick={() => onOpenClient?.(result.cliente.id, result.cliente.nombre)}>
                Abrir ficha
              </button>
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
