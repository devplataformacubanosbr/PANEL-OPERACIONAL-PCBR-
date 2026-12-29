import { fillSismigraForm, injectValueToInput } from './autofill.js';
import { getElementContext } from './ai.js';
import { injectOrUpdateBtn, hideFloatingBtn, setupContextEvents } from './ui.js';

const FORM_SELECTOR = 'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), select, textarea';

function listFormFields() {
  return Array.from(document.querySelectorAll(FORM_SELECTOR)).filter((el) => !String(el.id || '').includes('searchInput'));
}

function collectPageContext() {
  const fields = listFormFields().slice(0, 80).map((el, index) => {
    const ctx = getElementContext(el);
    const isSecret = el.type === 'password' || /senha|password|clave/i.test(`${ctx.name} ${ctx.id} ${ctx.label}`);
    return {
      index,
      label: ctx.label,
      name: ctx.name,
      id: ctx.id,
      type: ctx.type,
      value: isSecret ? '' : String(el.value || ''),
      filled: isSecret ? Boolean(el.value) : Boolean(String(el.value || '').trim()),
    };
  });

  return {
    url: window.location.href,
    title: document.title,
    hostname: window.location.hostname,
    fields,
  };
}

function fillFieldOnPage({ index, label, name, value }) {
  const fields = listFormFields();
  let target = null;

  const idx = Number(index);
  if (Number.isInteger(idx) && fields[idx]) {
    target = fields[idx];
  } else {
    const needle = String(label || name || '').trim().toLowerCase();
    if (needle) {
      target = fields.find((el) => {
        const ctx = getElementContext(el);
        return [ctx.label, ctx.name, ctx.id].some((part) => String(part || '').toLowerCase().includes(needle));
      }) || null;
    }
  }

  if (!target) return { ok: false, error: 'No encontré ese campo en la página.' };
  const filled = injectValueToInput(target, value);
  return filled
    ? { ok: true, value }
    : { ok: false, error: 'Encontré el campo, pero no pude insertar el valor.' };
}

// 1. Escuchar mensajes desde el Dashboard Web (localhost o dominio de producción)
//
// El content script corre en <all_urls> (el Dashboard puede vivir en cualquier
// dominio/subdominio), así que CUALQUIER página podría hacerse un
// postMessage(..., '*') a sí misma con type: 'DASHBOARD_SYNC' y envenenar el
// cliente activo que luego se autocompleta en SERPRO/PF/MJ con CPF/pasaporte
// reales. localhost/127.0.0.1 (desarrollo) siempre son confiables; en
// producción, el usuario debe configurar "Dashboard URL" en el popup de la
// extensión para que solo ese origen sea aceptado.
const TRUSTED_LOCAL_ORIGIN_PREFIXES = [
  'http://localhost',
  'https://localhost',
  'http://127.0.0.1',
  'https://127.0.0.1',
  'http://192.168.',
  'http://10.',
];

function configuredOrigin(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    return url.origin;
  } catch {
    return value.replace(/\/$/, '');
  }
}

function replyToDashboard(payload) {
  const targetOrigin = window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : '*';
  window.postMessage(payload, targetOrigin);
}

function isTrustedLocalOrigin(origin) {
  return TRUSTED_LOCAL_ORIGIN_PREFIXES.some((prefix) => origin.startsWith(prefix));
}

if (!window.__CBR_DASHBOARD_SYNC_BRIDGE__) {
  window.__CBR_DASHBOARD_SYNC_BRIDGE__ = true;
  try {
    document.documentElement.setAttribute('data-cbr-dashboard-bridge', '1');
  } catch {
    // El documento puede no estar listo en about:blank.
  }

  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'DASHBOARD_PING') {
      replyToDashboard({ type: 'DASHBOARD_PONG', requestId: data.requestId || null });
      return;
    }

    if (data.type === 'DASHBOARD_AUTH_SESSION') {
      chrome.storage.local.get(['dashboardUrl', 'supaUrl', 'supaKey'], async (res) => {
        const isTrustedLocal = isTrustedLocalOrigin(event.origin);
        const trustedConfigured = configuredOrigin(res.dashboardUrl);
        const isTrustedConfigured = Boolean(trustedConfigured) && event.origin === trustedConfigured;
        const requestId = data.requestId || null;

        if (!isTrustedLocal && !isTrustedConfigured) {
          replyToDashboard({
            type: 'DASHBOARD_AUTH_SESSION_ACK',
            ok: false,
            reason: 'origin_mismatch',
            requestId,
          });
          return;
        }

        const session = data.session;
        if (!session?.access_token || !session?.refresh_token) {
          replyToDashboard({
            type: 'DASHBOARD_AUTH_SESSION_ACK',
            ok: false,
            reason: 'invalid_payload',
            requestId,
          });
          return;
        }

        try {
          const supaUrl = String(res.supaUrl || '').replace(/\/$/, '');
          const supaKey = res.supaKey || '';
          if (!supaUrl || !supaKey) {
            throw new Error('missing_config');
          }
          const userRes = await fetch(`${supaUrl}/auth/v1/user`, {
            headers: {
              apikey: supaKey,
              Authorization: `Bearer ${session.access_token}`,
            },
          });
          if (!userRes.ok) throw new Error('invalid_session');
          const user = await userRes.json();
          const nextState = {
            authSession: {
              access_token: session.access_token,
              refresh_token: session.refresh_token,
              expires_at: Number(session.expires_at) || (Date.now() + 3600 * 1000),
              email: session.email || user?.email || '',
            },
          };
          if (!trustedConfigured) nextState.dashboardUrl = event.origin;
          chrome.storage.local.set(nextState, () => {
            replyToDashboard({
              type: 'DASHBOARD_AUTH_SESSION_ACK',
              ok: !chrome.runtime.lastError,
              reason: chrome.runtime.lastError ? 'storage_error' : null,
              requestId,
            });
          });
        } catch (_err) {
          replyToDashboard({
            type: 'DASHBOARD_AUTH_SESSION_ACK',
            ok: false,
            reason: 'invalid_session',
            requestId,
          });
        }
      });
      return;
    }

    if (data.type !== 'DASHBOARD_SYNC') return;

    chrome.storage.local.get(['dashboardUrl'], (res) => {
      const isTrustedLocal = isTrustedLocalOrigin(event.origin);
      const trustedConfigured = configuredOrigin(res.dashboardUrl);
      const isTrustedConfigured = Boolean(trustedConfigured) && event.origin === trustedConfigured;
      const requestId = data.requestId || null;

      if (!isTrustedLocal && !isTrustedConfigured) {
        if (trustedConfigured) {
          // Antes esto se descartaba en silencio: el panel mostraba "enviado con
          // éxito" igual (el postMessage siempre sale, sin importar si alguien lo
          // escucha) y la extensión se quedaba pegada con el último cliente que sí
          // había coincidido — parecía "un cliente viejo repetido" sin ningún
          // aviso de qué estaba fallando. Ahora se responde con el motivo para
          // que el panel pueda avisarle al usuario en vez de mentirle.
          console.warn(`Dashboard Auto-Fill: mensaje DASHBOARD_SYNC ignorado (origen no confiable: ${event.origin})`);
          replyToDashboard({
            type: 'DASHBOARD_SYNC_ACK',
            ok: false,
            reason: 'origin_mismatch',
            configuredUrl: trustedConfigured,
            actualOrigin: event.origin,
            requestId,
          });
          return;
        }
        console.warn(`Dashboard Auto-Fill: aceptando DASHBOARD_SYNC de un origen sin verificar (${event.origin}). Configura "Dashboard URL" en el popup de la extensión para restringirlo.`);
      }

      const clientData = data.clientData;
      if (!clientData || typeof clientData !== 'object') {
        replyToDashboard({ type: 'DASHBOARD_SYNC_ACK', ok: false, reason: 'invalid_payload', requestId });
        return;
      }

      const activeClientRelatives = Array.isArray(data.activeClientRelatives) ? data.activeClientRelatives : [];
      console.log('Dashboard Auto-Fill: Datos recibidos del Dashboard', clientData);

      const nextState = {
        activeClient: clientData,
        activeClientRelatives,
      };
      if (!trustedConfigured) nextState.dashboardUrl = event.origin;
      chrome.storage.local.set(nextState, () => {
        if (chrome.runtime.lastError) {
          replyToDashboard({
            type: 'DASHBOARD_SYNC_ACK',
            ok: false,
            reason: 'storage_error',
            requestId,
          });
          return;
        }
        console.log('Cliente activo guardado en la extensión:', clientData.nombre);
        replyToDashboard({
          type: 'DASHBOARD_SYNC_ACK',
          ok: true,
          requestId,
          nombre: clientData.nombre || '',
        });
      });
    });
  });

  replyToDashboard({ type: 'DASHBOARD_EXTENSION_READY' });
}

// 2. Listener antiguo (por si clican desde el popup)
chrome.runtime.onMessage.addListener(function(request, sender, sendResponse) {
  if (request.action === "fillForm") {
    const fieldsFilled = fillSismigraForm(request.data);
    sendResponse({ status: "success", count: fieldsFilled });
    return true;
  }
  if (request.action === "getPageContext") {
    sendResponse(collectPageContext());
    return true;
  }
  if (request.action === "fillField") {
    sendResponse(fillFieldOnPage(request));
    return true;
  }
});

// 3. Inyectar UI flotante solo si hay campos de formulario
const allowedDomains = [
  'serpro.gov.br',
  'pf.gov.br',
  'mj.gov.br',
  'tally.so'
];
const isAllowedDomain = allowedDomains.some(domain => window.location.hostname.includes(domain));

if (isAllowedDomain) {
  let currentClient = null;

  const checkUI = () => {
    if (currentClient && currentClient.nombre) {
      injectOrUpdateBtn(currentClient);
    }
  };

  // 1. Initial check
  chrome.storage.local.get(['activeClient'], (res) => {
    if (res.activeClient && res.activeClient.nombre) {
      currentClient = res.activeClient;
      checkUI();
      
      // Observar cambios en el DOM para aplicaciones SPA (Single Page Applications)
      let observerTimeout;
      const observer = new MutationObserver(() => {
        if (observerTimeout) clearTimeout(observerTimeout);
        observerTimeout = setTimeout(() => {
          checkUI();
        }, 800);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  });

  // 2. Listen for changes so it updates instantly
  chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'local' && changes.activeClient && changes.activeClient.newValue) {
      currentClient = changes.activeClient.newValue;
      if (!currentClient || !currentClient.nombre) {
        hideFloatingBtn();
      } else {
        checkUI();
      }
    }
  });

  // Configurar eventos de menú contextual
  setupContextEvents();
}
