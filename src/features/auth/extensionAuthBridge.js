const EXTENSION_LOGIN_KEY = 'cbr_extension_login';

export function markExtensionLogin() {
  try {
    sessionStorage.setItem(EXTENSION_LOGIN_KEY, '1');
  } catch {
    // sessionStorage puede fallar en modo privado estricto.
  }
}

export function isExtensionLoginPending() {
  try {
    return sessionStorage.getItem(EXTENSION_LOGIN_KEY) === '1'
      || new URLSearchParams(window.location.search).get('extension_login') === '1'
      || new URLSearchParams(window.location.search).get('extension_login') === 'google'
      || new URLSearchParams(window.location.search).get('extension_login') === 'callback';
  } catch {
    return false;
  }
}

export function clearExtensionLogin() {
  try {
    sessionStorage.removeItem(EXTENSION_LOGIN_KEY);
  } catch {
    // ignore
  }
}

export function sessionPayload(session) {
  if (!session?.access_token || !session?.refresh_token) return null;
  const expiresAt = session.expires_at
    ? Number(session.expires_at) * (Number(session.expires_at) < 1e12 ? 1000 : 1)
    : Date.now() + 3600 * 1000;
  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: expiresAt,
    email: session.user?.email || '',
  };
}

export function handoffSessionToExtension(session, { timeoutMs = 4000 } = {}) {
  const payload = sessionPayload(session);
  if (!payload) {
    return Promise.resolve({ ok: false, reason: 'missing_session' });
  }

  const requestId = `auth-${Date.now()}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      window.removeEventListener('message', onAck);
      resolve({ ok: false, reason: 'extension_timeout' });
    }, timeoutMs);

    function onAck(event) {
      if (event.origin !== window.location.origin) return;
      const data = event.data;
      if (data?.type !== 'DASHBOARD_AUTH_SESSION_ACK') return;
      if (data.requestId && data.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener('message', onAck);
      resolve({ ok: Boolean(data.ok), reason: data.reason || null });
    }

    window.addEventListener('message', onAck);
    window.postMessage({
      type: 'DASHBOARD_AUTH_SESSION',
      requestId,
      session: payload,
    }, window.location.origin);
  });
}
