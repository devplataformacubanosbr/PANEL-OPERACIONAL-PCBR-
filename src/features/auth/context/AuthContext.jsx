import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { supabase } from '../../../shared/config/supabaseClient';

const AuthContext = createContext(null);

const PROFILE_MISSING_MESSAGE = 'Tu perfil de usuario no existe o fue desactivado. Contacta a tu administrador.';

export const AuthProvider = ({ children }) => {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [userProfile, setUserProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [authError, setAuthError] = useState(null);

  // Busca el perfil del usuario. Si no existe (ej. su organización fue
  // eliminada — perfiles cae en cascada pero auth.users no se toca a
  // propósito, ver migración 032), la sesión de Supabase Auth por sí sola
  // seguiría dejándolo "entrar": se cierra la sesión acá para que una
  // cuenta sin organización no pueda quedarse ni volver a loguearse.
  // authError queda seteado para que la UI muestre por qué, en vez de
  // devolver silenciosamente a la pantalla de login sin explicación.
  const lastProfileFetchUserIdRef = useRef(null);

  const fetchProfile = useCallback(async (userId) => {
    setProfileLoading(true);
    try {
      const { data, error } = await supabase.from('perfiles').select('*').eq('id', userId).maybeSingle();

      // Si cambió de usuario mientras esperaba la respuesta, descartar resultado obsoleto
      if (lastProfileFetchUserIdRef.current && lastProfileFetchUserIdRef.current !== userId) {
        return null;
      }

      if (error) {
        console.error('Error fetching user profile:', error);
        // No cerrar sesión ante un fallo temporal de red; solo informar
        setAuthError('Error de conexión al cargar tu perfil. Verifica tu internet y recarga.');
        setProfileLoading(false);
        return null;
      }

      if (!data) {
        await supabase.auth.signOut();
        setUserProfile(null);
        setAuthError(PROFILE_MISSING_MESSAGE);
        setProfileLoading(false);
        return null;
      }

      setAuthError(null);
      setUserProfile(data);
      setProfileLoading(false);
      return data;
    } catch (err) {
      console.error('Exception fetching user profile:', err);
      setAuthError('Error de red al verificar tu perfil. Intenta nuevamente.');
      setProfileLoading(false);
      return null;
    }
  }, []);

  // Supabase re-emite sesión (mismo access_token) en más casos de los que
  // parece: sync entre pestañas vía el evento `storage`, y al recuperar
  // visibilidad de la pestaña. Cada re-emisión traía un objeto `session`
  // nuevo aunque nada hubiera cambiado, y como bastantes componentes usan
  // `session` directo como dependencia de efecto (TeamChat, ClientEmail...),
  // cada uno se re-disparaba — se sentía como que la vista entera se
  // "actualizaba sola" cada vez que volvías de otra pestaña. Ahora solo se
  // genera un objeto nuevo cuando el access_token realmente cambió.
  const lastAccessTokenRef = useRef(undefined);

  // Get initial session & subscribe to auth changes
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      lastAccessTokenRef.current = session?.access_token ?? null;
      setSession(session);
      // Guardar provider_token si existe desde el inicio
      if (session?.provider_token) {
        localStorage.setItem('google_provider_token', session.provider_token);
      }
      setLoading(false);
    }).catch((err) => {
      console.error('Error obteniendo la sesión inicial:', err);
      setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      const newToken = session?.access_token ?? null;
      if (session?.provider_token) {
        localStorage.setItem('google_provider_token', session.provider_token);
      }
      if (newToken === lastAccessTokenRef.current) {
        return; // Sesión funcionalmente igual — no propagar un objeto nuevo.
      }
      lastAccessTokenRef.current = newToken;
      setSession(session);

      if (!session) {
        setUserProfile(null);
        localStorage.removeItem('google_provider_token');
      }
    });

    // Escuchar cambios en localStorage de otras ventanas (el popup)
    const handleStorage = (e) => {
      if (e.key === 'google_provider_token' && e.newValue) {
        // El popup guardó el token — notificar a los componentes que lo necesiten
        window.dispatchEvent(new CustomEvent('google_token_ready'));
      }
    };
    window.addEventListener('storage', handleStorage);

    return () => {
      subscription.unsubscribe();
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  // Fetch user profile when session is available. Guard extra (además de la
  // deduplicación de arriba) por si algún evento futuro vuelve a colar un
  // `session` nuevo para el mismo usuario — evita repetir el fetch del perfil
  // y el parpadeo de loading que eso producía.
  useEffect(() => {
    if (session) {
      if (lastProfileFetchUserIdRef.current !== session.user.id) {
        lastProfileFetchUserIdRef.current = session.user.id;
        fetchProfile(session.user.id);
      }
    } else {
      lastProfileFetchUserIdRef.current = null;
    }
  }, [session, fetchProfile]);

  const login = useCallback(async (email, password) => {
    setAuthError(null);
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    const profile = await fetchProfile(data.user.id);
    if (!profile) {
      throw new Error(PROFILE_MISSING_MESSAGE);
    }
  }, [fetchProfile]);

  const logout = useCallback(async () => {
    await supabase.auth.signOut();
  }, []);

  const loginWithGoogle = useCallback(async () => {
    setAuthError(null);

    // URL de callback: vuelve a la misma página con ?google_callback=true
    // main.jsx detecta este param y renderiza solo GoogleAuthCallback
    const callbackUrl = `${window.location.origin}${window.location.pathname}?google_callback=true`;

    const options = {
      scopes: 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file',
      redirectTo: callbackUrl,
      skipBrowserRedirect: true,
      queryParams: {
        access_type: 'offline',
        prompt: 'consent',
      },
    };

    try {
      // Guardar sesión actual de email como backup para restaurarla en el popup
      const { data: { session: currentSession } } = await supabase.auth.getSession();
      if (currentSession?.access_token) {
        localStorage.setItem('email_session_backup', JSON.stringify({
          access_token: currentSession.access_token,
          refresh_token: currentSession.refresh_token,
        }));
      }

      // Siempre usamos signInWithOAuth para asegurarnos de obtener el provider_token
      // (linkIdentity no devuelve provider_token de forma confiable)
      const { data, error } = await supabase.auth.signInWithOAuth({ provider: 'google', options });
      if (error) throw error;
      const authUrl = data?.url;
      if (!authUrl) throw new Error('No se obtuvo URL de autenticación de Google.');

      // Abrir popup solo cuando ya tenemos la URL real de Google
      const width = 520;
      const height = 660;
      const left = Math.round(window.screenX + (window.outerWidth - width) / 2);
      const top = Math.round(window.screenY + (window.outerHeight - height) / 2);
      window.open(authUrl, 'googleAuthPopup', `width=${width},height=${height},left=${left},top=${top},toolbar=no,menubar=no`);

    } catch (err) {
      console.error('[Auth] loginWithGoogle error:', err);
      localStorage.removeItem('email_session_backup');
      setAuthError(err.message);
      throw err;
    }
  }, []);

  const value = useMemo(() => ({
    session,
    loading: loading || (!!session && profileLoading),
    userProfile,
    login,
    loginWithGoogle,
    logout,
    authError,
    isAuthenticated: !!session && !!userProfile,
    isAdmin: userProfile?.rol === 'admin' || userProfile?.rol === 'admin_plus',
    userId: session?.user?.id || null,
  }), [session, loading, profileLoading, userProfile, login, loginWithGoogle, logout, authError]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export default AuthContext;
