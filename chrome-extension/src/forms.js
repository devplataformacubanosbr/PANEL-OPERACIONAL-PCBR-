import { authFetch, getAuthenticatedContext, restGet } from './assistant/session.js';

function newToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function normalizeKommoId(value) {
  return String(value || '').replace(/\D/g, '');
}

function normalizeOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return url.origin;
  } catch {
    return raw.replace(/\/$/, '');
  }
}

export const DEFAULT_DASHBOARD_URL = 'https://herramientas-devpcbr-dashboard-operacional-pcbr.ess6g1.easypanel.host';

const DASHBOARD_HASH_RE = /#(?:clients|client\/|settings|dashboard|directory|team-chat|team-management|formulario\/)/;
const KNOWN_DASHBOARD_HOSTS = [
  'herramientas-devpcbr-dashboard-operacional-pcbr.ess6g1.easypanel.host',
  'operacional.cubanosbr.com',
  'panel.cubanosbr.com',
  'app.cubanosbr.com',
  'dashboard-operacional.pages.dev',
  'dashboard-operacional.vercel.app',
];

export function isDashboardTab(tab) {
  const url = String(tab?.url || '');
  const title = String(tab?.title || '');
  if (!url) return false;
  if (/operacional pcbr/i.test(title)) return true;
  if (DASHBOARD_HASH_RE.test(url)) return true;
  try {
    const parsed = new URL(url);
    if (KNOWN_DASHBOARD_HOSTS.includes(parsed.hostname)) return true;
    if (parsed.hostname.endsWith('.easypanel.host') && /dashboard-operacional|operacional-pcbr/i.test(parsed.hostname)) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isLocalDashboardUrl(url) {
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1';
  } catch {
    return false;
  }
}

function pickDashboardTab(tabs) {
  const matches = (tabs || []).filter(isDashboardTab);
  if (!matches.length) return null;
  const ranked = matches.slice().sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  const publicTab = ranked.find((tab) => !isLocalDashboardUrl(tab.url));
  return publicTab || ranked[0];
}

async function detectDashboardOriginFromTabs() {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return '';
  const tabs = await chrome.tabs.query({});
  const dashboardTab = pickDashboardTab(tabs);
  if (!dashboardTab?.url) return '';
  try {
    return new URL(dashboardTab.url).origin;
  } catch {
    return '';
  }
}

export async function resolveDashboardBase() {
  const state = await chrome.storage.local.get(['dashboardUrl']);
  const configured = normalizeOrigin(state.dashboardUrl);
  if (configured && !isLocalDashboardUrl(configured)) return configured;

  const detected = await detectDashboardOriginFromTabs();
  if (detected && !isLocalDashboardUrl(detected)) {
    await chrome.storage.local.set({ dashboardUrl: detected });
    return detected;
  }

  return DEFAULT_DASHBOARD_URL;
}

export function publicFormUrl(base, token) {
  return `${String(base || '').replace(/\/$/, '')}/?formulario=${encodeURIComponent(token)}`;
}

export function buildFormLinkMessage({ nombreFormulario, url, clienteNombre }) {
  return `Hola${clienteNombre ? ` ${clienteNombre}` : ''}, completa este formulario de ${nombreFormulario}: ${url}`;
}

export async function listActiveFormDefinitions() {
  const rows = await restGet('formularios_definiciones?activo=eq.true&select=id,nombre,tramite_id,descripcion&order=nombre');
  return Array.isArray(rows) ? rows : [];
}

export function normalizeLeadId(value) {
  return String(value || '').replace(/\D/g, '');
}

export async function listClientFormEnvios(clienteId) {
  if (!clienteId) return [];
  const rows = await restGet(
    `formularios_envios?cliente_id=eq.${clienteId}&select=id,token,estado,creado_en,definicion_id,id_kommo,id_lead,formularios_definiciones(nombre)&order=creado_en.desc&limit=8`
  );
  return Array.isArray(rows) ? rows : [];
}

export async function listKommoFormEnvios(idKommo) {
  const kommoId = normalizeKommoId(idKommo);
  if (!kommoId) return [];
  const rows = await restGet(
    `formularios_envios?id_kommo=eq.${encodeURIComponent(kommoId)}&select=id,token,estado,creado_en,definicion_id,cliente_id,id_kommo,id_lead,formularios_definiciones(nombre)&order=creado_en.desc&limit=8`
  );
  return Array.isArray(rows) ? rows : [];
}

export async function listLeadFormEnvios(idLead) {
  const leadId = normalizeLeadId(idLead);
  if (!leadId) return [];
  const rows = await restGet(
    `formularios_envios?id_lead=eq.${encodeURIComponent(leadId)}&select=id,token,estado,creado_en,definicion_id,cliente_id,id_kommo,id_lead,formularios_definiciones(nombre)&order=creado_en.desc&limit=8`
  );
  return Array.isArray(rows) ? rows : [];
}

export async function findClienteByKommoId(idKommo) {
  const kommoId = normalizeKommoId(idKommo);
  if (!kommoId) return null;
  const rows = await restGet(
    `clientes?id_kommo=eq.${encodeURIComponent(kommoId)}&select=id,nombre,id_kommo,telefono,email&order=id.asc&limit=1`
  );
  return rows?.[0] || null;
}

export async function resolveClientId(activeClient) {
  if (activeClient?.id) return activeClient.id;
  if (activeClient?.id_kommo) {
    const byKommo = await findClienteByKommoId(activeClient.id_kommo);
    if (byKommo?.id) return byKommo.id;
  }
  if (activeClient?.cpf) {
    const rows = await restGet(`clientes?cpf=eq.${encodeURIComponent(activeClient.cpf)}&select=id&limit=1`);
    if (rows?.[0]?.id) return rows[0].id;
  }
  if (activeClient?.nombre) {
    const rows = await restGet(`clientes?nombre=eq.${encodeURIComponent(activeClient.nombre)}&select=id&limit=1`);
    if (rows?.[0]?.id) return rows[0].id;
  }
  throw new Error('No pude identificar el cliente activo. Buscalo de nuevo en la extensión.');
}

async function findEntradaByLead(idLead) {
  const leadId = normalizeLeadId(idLead);
  if (!leadId) return null;
  const rows = await restGet(
    `entradas?id_lead=eq.${encodeURIComponent(leadId)}&select=id,id_cliente,id_kommo,id_lead,servicio&limit=1`
  );
  return rows?.[0] || null;
}

async function findLeadEntradaForCliente(clienteId, tramiteId) {
  if (!clienteId) return null;
  const entradas = await restGet(
    `entradas?id_cliente=eq.${clienteId}&id_lead=not.is.null&select=id,id_cliente,id_kommo,id_lead,servicio&order=creado_en.desc`
  );
  const withLead = Array.isArray(entradas) ? entradas : [];
  if (!withLead.length) return null;
  if (tramiteId) {
    const tramites = await restGet(`tramites_catalogo?id=eq.${tramiteId}&select=id,nombre&limit=1`);
    const wanted = String(tramites?.[0]?.nombre || '').trim().toUpperCase();
    const match = withLead.find((entrada) => String(entrada.servicio || '').trim().toUpperCase() === wanted);
    if (match) return match;
  }
  return withLead[0];
}

async function findEntradaForTramite(clienteId, tramiteId) {
  if (!clienteId || !tramiteId) return null;
  const tramites = await restGet(`tramites_catalogo?id=eq.${tramiteId}&select=id,nombre&limit=1`);
  const nombre = tramites?.[0]?.nombre;
  if (!nombre) return null;
  const entradas = await restGet(`entradas?id_cliente=eq.${clienteId}&select=id,servicio,id_lead,id_kommo,id_cliente&order=creado_en.desc`);
  const wanted = String(nombre).trim().toUpperCase();
  return (entradas || []).find((entrada) => String(entrada.servicio || '').trim().toUpperCase() === wanted) || null;
}

async function restInsert(table, row) {
  const { supaUrl } = await getAuthenticatedContext();
  const res = await authFetch(`${supaUrl}/rest/v1/${table}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(row),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.message || data?.error || `No se pudo guardar en ${table}`);
  }
  return Array.isArray(data) ? data[0] : data;
}

export async function createFormEnvio({ definicionId, clienteId, idKommo, idLead } = {}) {
  const defs = await restGet(`formularios_definiciones?id=eq.${definicionId}&select=*&limit=1`);
  const definicion = defs?.[0];
  if (!definicion) throw new Error('Ese formulario no existe o ya no está activo.');

  let cliente = null;
  if (clienteId) {
    const rows = await restGet(`clientes?id=eq.${clienteId}&select=id,nombre,id_kommo,telefono,email&limit=1`);
    cliente = rows?.[0] || null;
  }

  let leadId = normalizeLeadId(idLead);
  let entrada = leadId ? await findEntradaByLead(leadId) : null;

  if (entrada?.id_cliente && !cliente) {
    const rows = await restGet(`clientes?id=eq.${entrada.id_cliente}&select=id,nombre,id_kommo,telefono,email&limit=1`);
    cliente = rows?.[0] || null;
  }

  if (!leadId && cliente?.id) {
    entrada = await findLeadEntradaForCliente(cliente.id, definicion.tramite_id);
    leadId = normalizeLeadId(entrada?.id_lead);
  }

  if (!entrada && cliente?.id) {
    entrada = await findEntradaForTramite(cliente.id, definicion.tramite_id);
    if (!leadId) leadId = normalizeLeadId(entrada?.id_lead);
  }

  const kommoId = normalizeKommoId(idKommo || cliente?.id_kommo || entrada?.id_kommo);
  if (!cliente && !leadId) {
    throw new Error('Ingresá el ID de lead para saber de quién son estos datos.');
  }

  const base = await resolveDashboardBase();
  if (!base) {
    throw new Error('Abrí el Dashboard en una pestaña o configurá su URL en la extensión para armar el enlace del formulario.');
  }

  const resolvedClienteId = cliente?.id || entrada?.id_cliente || null;
  const token = newToken();

  let formularioId = null;
  if (resolvedClienteId) {
    const formulario = await restInsert('formularios_clientes', {
      cliente_id: resolvedClienteId,
      entrada_id: entrada?.id || null,
      tipo_formulario: definicion.nombre,
      estado: 'Pendiente',
      respuestas: {},
    });
    formularioId = formulario.id;
  }

  const envio = await restInsert('formularios_envios', {
    definicion_id: definicion.id,
    cliente_id: resolvedClienteId,
    id_kommo: kommoId || null,
    id_lead: leadId || null,
    entrada_id: entrada?.id || null,
    formulario_cliente_id: formularioId,
    token,
    estado: 'pendiente',
  });

  const url = publicFormUrl(base, token);
  return {
    ...envio,
    url,
    definicion,
    cliente,
    id_kommo: kommoId || null,
    id_lead: leadId || null,
    mensaje: buildFormLinkMessage({
      nombreFormulario: definicion.nombre,
      url,
      clienteNombre: cliente?.nombre,
    }),
  };
}

export async function sendFormLinkWhatsApp({ clienteId, nombreFormulario, url, clienteNombre }) {
  if (!clienteId) {
    throw new Error('Todavía no hay ficha en el panel. Copiá el enlace y mandalo por WhatsApp.');
  }
  const { supaUrl } = await getAuthenticatedContext();
  const texto = buildFormLinkMessage({ nombreFormulario, url, clienteNombre });
  const res = await authFetch(`${supaUrl}/functions/v1/enviar-whatsapp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cliente_id: clienteId, texto }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.message || 'No se pudo enviar el WhatsApp');
  if (data?.error) throw new Error(data.error);
  return data;
}

export async function copyText(text) {
  await navigator.clipboard.writeText(text);
}
