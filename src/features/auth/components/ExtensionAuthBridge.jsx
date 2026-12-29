import { useEffect, useState } from 'react';
import { supabase } from '../../../shared/config/supabaseClient';
import {
  clearExtensionLogin,
  handoffSessionToExtension,
  markExtensionLogin,
} from '../extensionAuthBridge';

const PROFILE_MISSING_MESSAGE = 'Tu perfil de usuario no existe o fue desactivado. Contacta a tu administrador.';

async function assertActiveProfile(userId) {
  const { data, error } = await supabase.from('perfiles').select('id').eq('id', userId).maybeSingle();
  if (error) throw new Error('No se pudo verificar tu perfil. Intentá de nuevo.');
  if (!data) throw new Error(PROFILE_MISSING_MESSAGE);
}

export default function ExtensionAuthBridge() {
  const [status, setStatus] = useState('Preparando el ingreso de la extensión...');
  const [isError, setIsError] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function run() {
      markExtensionLogin();
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.access_token) {
          setStatus('Pasando tu sesión del panel a la extensión...');
          await assertActiveProfile(session.user.id);
          const result = await handoffSessionToExtension(session);
          if (cancelled) return;
          if (!result.ok) {
            throw new Error('No pude hablar con la extensión. Recargala en Chrome y volvé a intentar.');
          }
          clearExtensionLogin();
          setIsSuccess(true);
          setStatus('Listo. Ya podés volver a la extensión.');
          return;
        }

        setStatus('Abriendo Google para entrar igual que en el panel...');
        const callbackUrl = `${window.location.origin}${window.location.pathname}?google_callback=true`;
        const { data, error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: callbackUrl,
            skipBrowserRedirect: true,
            queryParams: {
              access_type: 'offline',
              prompt: 'select_account',
            },
          },
        });
        if (error) throw error;
        if (!data?.url) throw new Error('No se obtuvo la URL de Google.');
        window.location.assign(data.url);
      } catch (err) {
        if (cancelled) return;
        setIsError(true);
        setStatus(err.message || 'No se pudo iniciar sesión con Google.');
      }
    }

    run();
    return () => { cancelled = true; };
  }, []);

  const bgColor = isError ? '#450a0a' : isSuccess ? '#052e16' : '#0f172a';
  const iconBg = isError ? '#ef4444' : isSuccess ? '#10b981' : '#3b82f6';

  return (
    <div style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      justifyContent: 'center', height: '100vh',
      fontFamily: "'Inter', 'Segoe UI', sans-serif",
      background: bgColor, color: '#fff', gap: 16, padding: 24,
      textAlign: 'center',
    }}>
      <div style={{
        width: 72, height: 72, borderRadius: '50%', background: iconBg,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        {isError ? <span style={{ fontSize: 36 }}>✗</span>
          : isSuccess ? <span style={{ fontSize: 36 }}>✓</span>
          : <div style={{
              width: 36, height: 36,
              border: '4px solid rgba(255,255,255,0.3)',
              borderTop: '4px solid white', borderRadius: '50%',
              animation: 'spin 0.8s linear infinite',
            }} />}
      </div>
      <h2 style={{ margin: 0, fontSize: 20 }}>
        {isError ? 'No se pudo entrar' : isSuccess ? 'Extensión conectada' : 'Entrando con Google'}
      </h2>
      <p style={{ margin: 0, color: '#cbd5e1', fontSize: 13, maxWidth: 360 }}>{status}</p>
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
