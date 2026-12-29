import { getClienteDetails, searchClients, setActiveClientById, sanitizeForAssistant } from './clientData.js';
import { fillActiveClientForm, fillPageField, getPageContext } from './pageBridge.js';
import { authFetch, getAuthenticatedContext, restCount } from './session.js';
import { copyText, createFormEnvio, listActiveFormDefinitions } from '../forms.js';

export const ASSISTANT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'searchClientsByName',
      description: 'Busca clientes por nombre, CPF, teléfono o email. Úsala antes de hablar de un cliente concreto.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Nombre, CPF, teléfono o email' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getActiveClient',
      description: 'Devuelve el cliente activo sincronizado en la extensión, si hay uno.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'setActiveClient',
      description: 'Activa un cliente en la extensión para poder autocompletar formularios con sus datos.',
      parameters: {
        type: 'object',
        properties: {
          clienteId: { type: 'number', description: 'ID numérico del cliente' },
        },
        required: ['clienteId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getClienteDetails',
      description: 'Obtiene la ficha del cliente: datos, documentos, familiares y trámites.',
      parameters: {
        type: 'object',
        properties: {
          clienteId: { type: 'number' },
        },
        required: ['clienteId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getPageContext',
      description: 'Lee la página abierta: URL, título y campos del formulario visible.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fillActiveClientForm',
      description: 'Autocompleta el formulario de la página actual con los datos del cliente activo.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fillPageField',
      description: 'Rellena un campo concreto de la página actual. Usá index del getPageContext, o label/name.',
      parameters: {
        type: 'object',
        properties: {
          index: { type: 'number' },
          label: { type: 'string' },
          name: { type: 'string' },
          value: { type: 'string' },
        },
        required: ['value'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'searchPoliciaByCity',
      description: 'Busca postos de policía y trámites por ciudad.',
      parameters: {
        type: 'object',
        properties: {
          ciudad: { type: 'string' },
        },
        required: ['ciudad'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'countPendingProcedures',
      description: 'Cuenta los trámites en estado pendiente.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getOverallStats',
      description: 'Devuelve totales de clientes, trámites y documentos.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'createClientFormLink',
      description: 'Crea el enlace de un formulario usando el ID de lead de Kommo, aunque todavía no exista la ficha en el panel. Al responder, los datos quedan en el trámite de ese lead.',
      parameters: {
        type: 'object',
        properties: {
          idLead: { type: 'string', description: 'ID de lead de Kommo' },
          formulario: { type: 'string', description: 'Nombre del formulario. Si se omite, usa el primero activo.' },
        },
        required: ['idLead'],
      },
    },
  },
];

export async function executeAssistantTool(name, args = {}) {
  if (name === 'searchClientsByName') {
    return searchClients(args.name);
  }
  if (name === 'getActiveClient') {
    const { activeClient, activeClientRelatives } = await chrome.storage.local.get(['activeClient', 'activeClientRelatives']);
    if (!activeClient?.nombre) return { activo: false };
    return {
      activo: true,
      cliente: sanitizeForAssistant(activeClient),
      familiares: sanitizeForAssistant(activeClientRelatives || []),
    };
  }
  if (name === 'setActiveClient') {
    const loaded = await setActiveClientById(args.clienteId);
    return { ok: true, cliente: loaded.fullData.nombre, id: loaded.fullData.id };
  }
  if (name === 'getClienteDetails') {
    return getClienteDetails(args.clienteId);
  }
  if (name === 'getPageContext') {
    return getPageContext();
  }
  if (name === 'fillActiveClientForm') {
    return fillActiveClientForm();
  }
  if (name === 'fillPageField') {
    return fillPageField(args);
  }
  if (name === 'searchPoliciaByCity') {
    const { supaUrl } = await getAuthenticatedContext();
    const res = await authFetch(`${supaUrl}/rest/v1/rpc/buscar_policias_por_ciudad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ busqueda: args.ciudad }),
    });
    if (!res.ok) throw new Error('No pude buscar la policía de esa ciudad.');
    return res.json();
  }
  if (name === 'countPendingProcedures') {
    const total = await restCount('entradas?estado_tramite=eq.pendiente&select=id');
    return { pendientes: total };
  }
  if (name === 'createClientFormLink') {
    const defs = await listActiveFormDefinitions();
    if (!defs.length) throw new Error('No hay formularios activos para enviar.');
    const wanted = String(args.formulario || '').trim().toLowerCase();
    const definicion = wanted
      ? defs.find((def) => String(def.nombre || '').toLowerCase().includes(wanted)) || defs[0]
      : defs[0];
    const envio = await createFormEnvio({ definicionId: definicion.id, idLead: args.idLead });
    await copyText(envio.mensaje);
    return {
      ok: true,
      id_lead: envio.id_lead,
      formulario: definicion.nombre,
      url: envio.url,
      mensaje: envio.mensaje,
      copiado: true,
    };
  }
  if (name === 'getOverallStats') {
    const [totalClients, totalProcedures, docsOp, docsPend] = await Promise.all([
      restCount('clientes?select=id'),
      restCount('entradas?select=id'),
      restCount('documentos_operacionales?select=id'),
      restCount('documentos_pendientes?select=id'),
    ]);
    return {
      totalClients,
      totalProcedures,
      totalDocuments: docsOp + docsPend,
    };
  }
  throw new Error(`Herramienta desconocida: ${name}`);
}

export async function getAssistantRuntimeContext() {
  const [{ activeClient }, page] = await Promise.all([
    chrome.storage.local.get(['activeClient']),
    getPageContext().catch(() => null),
  ]);

  return {
    cliente_activo: activeClient?.nombre
      ? { id: activeClient.id || null, nombre: activeClient.nombre, cpf: activeClient.cpf || null }
      : null,
    pagina: page
      ? {
          url: page.url,
          title: page.title,
          campos: Array.isArray(page.fields) ? page.fields.length : 0,
        }
      : null,
  };
}
