import { supabase } from '../supabaseClient';
import { registrarAccionHistorial } from './equipoService';
import { publicFormUrl } from '../utils/formAnswerMapping';
import { normalizeKommoId } from './altaRapidaService';

export async function listFormDefiniciones({ onlyActive = false } = {}) {
  let query = supabase
    .from('formularios_definiciones')
    .select('*')
    .order('nombre');
  if (onlyActive) query = query.eq('activo', true);
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function saveFormDefinicion(payload) {
  const row = {
    nombre: payload.nombre,
    descripcion: payload.descripcion || null,
    tramite_id: payload.tramite_id || null,
    plantilla_ids: payload.plantilla_ids || [],
    campos: payload.campos || [],
    activo: payload.activo !== false,
    actualizado_en: new Date().toISOString(),
  };

  if (payload.id) {
    const { data, error } = await supabase
      .from('formularios_definiciones')
      .update(row)
      .eq('id', payload.id)
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  const { data, error } = await supabase
    .from('formularios_definiciones')
    .insert(row)
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function deleteFormDefinicion(id) {
  const { error } = await supabase.from('formularios_definiciones').delete().eq('id', id);
  if (error) throw error;
}

export async function listFormEnviosByClient(clientId) {
  const { data, error } = await supabase
    .from('formularios_envios')
    .select('*, formularios_definiciones(nombre)')
    .eq('cliente_id', clientId)
    .order('creado_en', { ascending: false });
  if (error) throw error;
  return data || [];
}

export function normalizeLeadId(value) {
  return String(value || '').replace(/\D/g, '');
}

export async function listFormEnviosByKommo(idKommo) {
  const kommoId = normalizeKommoId(idKommo);
  if (!kommoId) return [];
  const { data, error } = await supabase
    .from('formularios_envios')
    .select('*, formularios_definiciones(nombre)')
    .eq('id_kommo', kommoId)
    .order('creado_en', { ascending: false })
    .limit(8);
  if (error) throw error;
  return data || [];
}

export async function listFormEnviosByLead(idLead) {
  const leadId = normalizeLeadId(idLead);
  if (!leadId) return [];
  const { data, error } = await supabase
    .from('formularios_envios')
    .select('*, formularios_definiciones(nombre)')
    .eq('id_lead', leadId)
    .order('creado_en', { ascending: false })
    .limit(8);
  if (error) throw error;
  return data || [];
}

async function findClienteById(clienteId) {
  if (!clienteId) return null;
  const { data, error } = await supabase
    .from('clientes')
    .select('id, nombre, id_kommo, telefono, email')
    .eq('id', clienteId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function findClienteByKommoId(idKommo) {
  const kommoId = normalizeKommoId(idKommo);
  if (!kommoId) return null;
  const { data, error } = await supabase
    .from('clientes')
    .select('id, nombre, id_kommo, telefono, email')
    .eq('id_kommo', kommoId)
    .order('id', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function findEntradaByLead(idLead) {
  const leadId = normalizeLeadId(idLead);
  if (!leadId) return null;
  const { data, error } = await supabase
    .from('entradas')
    .select('id, id_cliente, id_kommo, id_lead, servicio')
    .eq('id_lead', leadId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function findLeadEntradaForCliente(clienteId, tramiteId) {
  if (!clienteId) return null;
  const { data: entradas, error } = await supabase
    .from('entradas')
    .select('id, id_cliente, id_kommo, id_lead, servicio')
    .eq('id_cliente', clienteId)
    .not('id_lead', 'is', null)
    .order('creado_en', { ascending: false });
  if (error) throw error;
  const withLead = entradas || [];
  if (!withLead.length) return null;

  if (tramiteId) {
    const { data: tramite, error: tramiteError } = await supabase
      .from('tramites_catalogo')
      .select('id, nombre')
      .eq('id', tramiteId)
      .maybeSingle();
    if (tramiteError) throw tramiteError;
    const wanted = String(tramite?.nombre || '').trim().toUpperCase();
    const match = withLead.find((entrada) => String(entrada.servicio || '').trim().toUpperCase() === wanted);
    if (match) return match;
  }
  return withLead[0];
}

async function findEntradaForTramite(clientId, tramiteId) {
  if (!clientId || !tramiteId) return null;
  const { data: tramite, error: tramiteError } = await supabase
    .from('tramites_catalogo')
    .select('id, nombre')
    .eq('id', tramiteId)
    .maybeSingle();
  if (tramiteError) throw tramiteError;
  if (!tramite?.nombre) return null;

  const { data: entradas, error } = await supabase
    .from('entradas')
    .select('id, servicio, id_lead, id_kommo, id_cliente')
    .eq('id_cliente', clientId)
    .order('creado_en', { ascending: false });
  if (error) throw error;

  const wanted = String(tramite.nombre).trim().toUpperCase();
  return (entradas || []).find((entrada) => String(entrada.servicio || '').trim().toUpperCase() === wanted) || null;
}

function newToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function createFormEnvio({ definicionId, clienteId, idKommo, idLead } = {}) {
  const { data: definicion, error: defError } = await supabase
    .from('formularios_definiciones')
    .select('*')
    .eq('id', definicionId)
    .single();
  if (defError) throw defError;

  let cliente = await findClienteById(clienteId);
  let leadId = normalizeLeadId(idLead);
  let entrada = leadId ? await findEntradaByLead(leadId) : null;

  if (entrada?.id_cliente && !cliente) {
    cliente = await findClienteById(entrada.id_cliente);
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
    throw new Error('Ingresa el ID de lead para saber de quién son estos datos');
  }

  const resolvedClienteId = cliente?.id || entrada?.id_cliente || null;
  const token = newToken();

  let formularioId = null;
  if (resolvedClienteId) {
    const { data: formulario, error: formError } = await supabase
      .from('formularios_clientes')
      .insert({
        cliente_id: resolvedClienteId,
        entrada_id: entrada?.id || null,
        tipo_formulario: definicion.nombre,
        estado: 'Pendiente',
        respuestas: {},
      })
      .select()
      .single();
    if (formError) throw formError;
    formularioId = formulario.id;
  }

  const { data: envio, error: envioError } = await supabase
    .from('formularios_envios')
    .insert({
      definicion_id: definicion.id,
      cliente_id: resolvedClienteId,
      id_kommo: kommoId || null,
      id_lead: leadId || null,
      entrada_id: entrada?.id || null,
      formulario_cliente_id: formularioId,
      token,
      estado: 'pendiente',
    })
    .select()
    .single();
  if (envioError) throw envioError;

  if (resolvedClienteId) {
    registrarAccionHistorial(resolvedClienteId, 'ENVIAR_FORMULARIO', `Envió el formulario ${definicion.nombre}`);
  }

  return {
    ...envio,
    url: publicFormUrl(token),
    definicion,
    cliente,
    id_kommo: kommoId || null,
    id_lead: leadId || null,
  };
}

export async function deleteFormEnvio(envio, clientId) {
  if (envio.formulario_cliente_id) {
    await supabase.from('formularios_clientes').delete().eq('id', envio.formulario_cliente_id);
  }
  const { error } = await supabase.from('formularios_envios').delete().eq('id', envio.id);
  if (error) throw error;
  if (clientId) {
    registrarAccionHistorial(clientId, 'ELIMINAR_FORMULARIO', 'Eliminó un envío de formulario');
  }
}

export function buildFormLinkMessage({ nombreFormulario, url, clienteNombre }) {
  return `Hola${clienteNombre ? ` ${clienteNombre}` : ''}, completa este formulario de ${nombreFormulario}: ${url}`;
}

export async function sendFormLinkWhatsApp({ clienteId, nombreFormulario, url, clienteNombre }) {
  if (!clienteId) {
    throw new Error('Todavía no hay ficha en el panel. Copia el enlace y mándalo por WhatsApp.');
  }
  const texto = buildFormLinkMessage({ nombreFormulario, url, clienteNombre });
  const { data, error } = await supabase.functions.invoke('enviar-whatsapp', {
    body: { cliente_id: clienteId, texto },
  });
  if (error) throw new Error(error.message || 'No se pudo enviar el WhatsApp');
  if (data?.error) throw new Error(data.error);
  return data;
}

export async function getPublicFormulario(token) {
  const { data, error } = await supabase.rpc('get_formulario_publico', { p_token: token });
  if (error) throw error;
  return data;
}

export async function submitPublicFormulario(token, respuestas) {
  const { data, error } = await supabase.rpc('enviar_formulario_publico', {
    p_token: token,
    p_respuestas: respuestas,
  });
  if (error) throw error;
  return data;
}
