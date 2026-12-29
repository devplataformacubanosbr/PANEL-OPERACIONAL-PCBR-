import React, { useEffect, useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import { getConfiguracionBot, saveConfiguracionBot } from '../../services/botService';

const DAYS = [
  { id: 'Mon', label: 'Lun' },
  { id: 'Tue', label: 'Mar' },
  { id: 'Wed', label: 'Mié' },
  { id: 'Thu', label: 'Jue' },
  { id: 'Fri', label: 'Vie' },
  { id: 'Sat', label: 'Sáb' },
  { id: 'Sun', label: 'Dom' },
];

const DEFAULTS = {
  bot_activo: true,
  horario_inicio: '09:00',
  horario_fin: '18:00',
  dias_laborales: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
  zona_horaria: 'America/Sao_Paulo',
  template_respuesta: 'Hola {nombre}, en breve el equipo de {org} se pondrá en contacto.',
  template_fuera_horario: 'Nuestro horario de atención es de {inicio} a {fin}.',
  umbral_spam: 3,
  ventana_spam_minutos: 60,
  cooldown_respuesta_segundos: 60,
  prompt_ai: '',
};

const toTimeInput = (value) => String(value || '').slice(0, 5);

export default function BotSettings() {
  const [form, setForm] = useState(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getConfiguracionBot()
      .then((data) => {
        if (!data) return;
        setForm({
          ...DEFAULTS,
          ...data,
          horario_inicio: toTimeInput(data.horario_inicio) || DEFAULTS.horario_inicio,
          horario_fin: toTimeInput(data.horario_fin) || DEFAULTS.horario_fin,
          dias_laborales: data.dias_laborales || DEFAULTS.dias_laborales,
          prompt_ai: data.prompt_ai || '',
        });
      })
      .catch((err) => {
        console.error('[BotSettings] Error cargando configuración:', err);
        toast.error('No se pudo cargar la configuración del bot');
      })
      .finally(() => setLoading(false));
  }, []);

  const update = (key, value) => setForm((prev) => ({ ...prev, [key]: value }));

  const toggleDay = (day) => {
    setForm((prev) => {
      const current = prev.dias_laborales || [];
      const next = current.includes(day) ? current.filter((d) => d !== day) : [...current, day];
      return { ...prev, dias_laborales: next };
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveConfiguracionBot({
        bot_activo: !!form.bot_activo,
        horario_inicio: form.horario_inicio,
        horario_fin: form.horario_fin,
        dias_laborales: form.dias_laborales,
        zona_horaria: form.zona_horaria,
        template_respuesta: form.template_respuesta,
        template_fuera_horario: form.template_fuera_horario,
        umbral_spam: Number(form.umbral_spam) || 3,
        ventana_spam_minutos: Number(form.ventana_spam_minutos) || 60,
        cooldown_respuesta_segundos: Number(form.cooldown_respuesta_segundos) || 60,
        prompt_ai: form.prompt_ai || null,
      });
      toast.success('Configuración del bot guardada');
    } catch (err) {
      console.error('[BotSettings] Error guardando:', err);
      toast.error('No se pudo guardar la configuración del bot');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--color-text-secondary)' }}>
        <Loader2 className="animate-spin" size={16} /> Cargando configuración del bot...
      </div>
    );
  }

  return (
    <div>
      <h2 style={{ margin: '0 0 0.35rem', fontSize: '1.25rem' }}>WhatsApp & Bot</h2>
      <p style={{ margin: '0 0 1.5rem', color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>
        El bot global tiene que estar activo y la ficha del cliente también, para que se envíe una respuesta automática.
      </p>

      <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '1.25rem', fontWeight: 600 }}>
        <input type="checkbox" checked={!!form.bot_activo} onChange={(e) => update('bot_activo', e.target.checked)} />
        Bot activo
      </label>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '1rem', marginBottom: '1.25rem' }}>
        <label>
          <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>Inicio</span>
          <input className="form-input" type="time" value={form.horario_inicio} onChange={(e) => update('horario_inicio', e.target.value)} />
        </label>
        <label>
          <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>Fin</span>
          <input className="form-input" type="time" value={form.horario_fin} onChange={(e) => update('horario_fin', e.target.value)} />
        </label>
        <label>
          <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>Zona horaria</span>
          <input className="form-input" value={form.zona_horaria} onChange={(e) => update('zona_horaria', e.target.value)} />
        </label>
      </div>

      <div style={{ marginBottom: '1.25rem' }}>
        <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.5rem' }}>Días laborales</span>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          {DAYS.map((day) => (
            <button
              key={day.id}
              type="button"
              className={`btn ${form.dias_laborales?.includes(day.id) ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => toggleDay(day.id)}
              style={{ padding: '0.35rem 0.7rem', fontSize: '0.75rem' }}
            >
              {day.label}
            </button>
          ))}
        </div>
      </div>

      <label style={{ display: 'block', marginBottom: '1rem' }}>
        <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>Plantilla en horario</span>
        <textarea className="form-input" rows={3} value={form.template_respuesta} onChange={(e) => update('template_respuesta', e.target.value)} />
      </label>
      <label style={{ display: 'block', marginBottom: '1rem' }}>
        <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>Plantilla fuera de horario</span>
        <textarea className="form-input" rows={3} value={form.template_fuera_horario} onChange={(e) => update('template_fuera_horario', e.target.value)} />
      </label>
      <label style={{ display: 'block', marginBottom: '1.25rem' }}>
        <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>Prompt de IA (opcional)</span>
        <textarea className="form-input" rows={4} value={form.prompt_ai} onChange={(e) => update('prompt_ai', e.target.value)} placeholder="Si está vacío, se usa la plantilla." />
      </label>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
        <label>
          <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>Umbral de spam</span>
          <input className="form-input" type="number" min="1" value={form.umbral_spam} onChange={(e) => update('umbral_spam', e.target.value)} />
        </label>
        <label>
          <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>Ventana spam (min)</span>
          <input className="form-input" type="number" min="1" value={form.ventana_spam_minutos} onChange={(e) => update('ventana_spam_minutos', e.target.value)} />
        </label>
        <label>
          <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>Cooldown (seg)</span>
          <input className="form-input" type="number" min="0" value={form.cooldown_respuesta_segundos} onChange={(e) => update('cooldown_respuesta_segundos', e.target.value)} />
        </label>
      </div>

      <button className="btn btn-primary" onClick={handleSave} disabled={saving} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
        {saving ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}
        Guardar
      </button>
    </div>
  );
}
