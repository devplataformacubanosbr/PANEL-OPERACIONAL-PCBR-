const STORAGE_KEYS = ['supaUrl', 'supaKey', 'dashboardUrl', 'authSession', 'activeClient', 'activeClientRelatives'];

export async function loadExtensionState() {
  return chrome.storage.local.get(STORAGE_KEYS);
}

export function isSessionValid(session) {
  return !!(session && session.access_token && session.expires_at > Date.now());
}

async function refreshSession(supaUrl, supaKey, session) {
  if (!session?.refresh_token) return null;
  try {
    const res = await fetch(`${supaUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: supaKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.access_token) return null;
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token || session.refresh_token,
      expires_at: Date.now() + (data.expires_in || 3600) * 1000,
      email: data.user?.email || session.email,
    };
  } catch (err) {
    console.warn('Asistente IA: error refrescando sesión', err);
    return null;
  }
}

export async function getAuthenticatedContext() {
  const state = await loadExtensionState();
  const supaUrl = (state.supaUrl || '').replace(/\/$/, '');
  const supaKey = state.supaKey || '';
  let authSession = state.authSession || null;

  if (!supaUrl || !supaKey) {
    throw new Error('Configurá la URL y la Anon Key de Supabase en la extensión.');
  }

  if (!isSessionValid(authSession) && authSession?.refresh_token) {
    const refreshed = await refreshSession(supaUrl, supaKey, authSession);
    if (refreshed) {
      authSession = refreshed;
      await chrome.storage.local.set({ authSession: refreshed });
    }
  }

  if (!isSessionValid(authSession)) {
    throw new Error('Iniciá sesión en la extensión con el mismo email o Google del Dashboard.');
  }

  return { supaUrl, supaKey, authSession, state };
}

export async function authFetch(url, options = {}) {
  const ctx = await getAuthenticatedContext();

  const doFetch = (session) => fetch(url, {
    ...options,
    headers: {
      apikey: ctx.supaKey,
      Authorization: `Bearer ${session.access_token}`,
      ...(options.headers || {}),
    },
  });

  let res = await doFetch(ctx.authSession);
  if (res.status === 401) {
    const refreshed = await refreshSession(ctx.supaUrl, ctx.supaKey, ctx.authSession);
    if (!refreshed) {
      await chrome.storage.local.remove('authSession');
      throw new Error('La sesión venció. Volvé a iniciar sesión en la extensión.');
    }
    await chrome.storage.local.set({ authSession: refreshed });
    res = await doFetch(refreshed);
  }
  return res;
}

export async function restGet(path) {
  const { supaUrl } = await getAuthenticatedContext();
  const res = await authFetch(`${supaUrl}/rest/v1/${path}`, {
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `Error consultando ${path}`);
  }
  return res.json();
}

export async function restCount(path) {
  const { supaUrl } = await getAuthenticatedContext();
  const res = await authFetch(`${supaUrl}/rest/v1/${path}`, {
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'count=exact',
      Range: '0-0',
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `Error contando ${path}`);
  }
  const range = res.headers.get('content-range') || res.headers.get('Content-Range') || '';
  const total = range.split('/')[1];
  return total && total !== '*' ? Number(total) : 0;
}

export async function invokeAiProxy(body) {
  const { supaUrl } = await getAuthenticatedContext();
  const res = await authFetch(`${supaUrl}/functions/v1/ai-proxy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.message || 'ai-proxy no respondió');
  }
  if (data?.error) throw new Error(data.error);
  return data;
}
