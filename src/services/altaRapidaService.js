/**
 * Alta rápida: ID Kommo → trámite → credenciales y enlace de la app del cliente.
 */
import { supabase } from '../supabaseClient';
import { createCliente, generateSecurePassword, generarNumeroCliente, getCredencialesPortal, updateCredencialesPortal } from './clientesService';
import { createEntrada, getCatalogoTramites } from './tramitesService';
import { getConfig, setConfig } from './configService';

const PORTAL_URL_KEY = 'portal_clientes_url';

export const normalizeKommoId = (value) => String(value || '').replace(/\D/g, '');

export const getPortalClientesUrl = async () => {
  const fromConfig = await getConfig(PORTAL_URL_KEY);
  const fromEnv = import.meta.env.VITE_PORTAL_CLIENTES_URL || '';
  return String(fromConfig || fromEnv || '').trim().replace(/\/$/, '');
};

export const savePortalClientesUrl = async (url, userId) => {
  const clean = String(url || '').trim().replace(/\/$/, '');
  await setConfig(PORTAL_URL_KEY, clean, userId);
  return clean;
};

export const buildPortalAccessMessage = ({ numero, clave, url, servicio, nombre }) => {
  const lines = [
    '🔑 *Acceso App PCBR*',
    '',
    nombre ? `Hola ${nombre},` : 'Hola,',
    servicio ? `completa el formulario de *${servicio}* en tu cuenta.` : 'entra a tu cuenta para completar tu formulario.',
    '',
    `📱 Número de Cliente: *${numero}*`,
    `🔐 Contraseña: *${clave}*`,
    '',
    url ? `👉 Ingresa a la App: ${url}` : '👉 Ingresa a la App con el enlace que te envió tu asesor.',
    '',
    '_Tu acceso es personal, no lo compartas._',
  ];
  return lines.join('\n');
};

const findClienteByKommoId = async (idKommo) => {
  const { data, error } = await supabase
    .from('clientes')
    .select('id, nombre, telefono, email, id_kommo, cpf, numero_cliente, clave_acceso')
    .eq('id_kommo', idKommo)
    .order('id', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
};

const fetchKommoContact = async (idKommo) => {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData?.session?.access_token;
  if (!token) return null;

  const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/kommo-proxy`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ action: 'get_contact', contact_id: idKommo }),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload?.success) return null;
  return payload.contact || null;
};

const ensureClienteFromKommo = async (idKommo) => {
  const existing = await findClienteByKommoId(idKommo);
  if (existing) return { cliente: existing, created: false, kommo: null };

  const kommo = await fetchKommoContact(idKommo);
  const payload = {
    id_kommo: idKommo,
    nombre: kommo?.nombre || `Cliente Kommo ${idKommo}`,
    telefono: kommo?.telefono || null,
    email: kommo?.email ? String(kommo.email).toLowerCase() : null,
    estado_cliente: 'nuevo',
    canal_adquisicion: 'Alta rápida Kommo',
  };

  try {
    const created = await createCliente(payload);
    return { cliente: created, created: true, kommo };
  } catch (err) {
    if (err?.code === 'DUPLICATE_CLIENT' && err.existingClient?.id) {
      const { data, error } = await supabase
        .from('clientes')
        .update({ id_kommo: idKommo })
        .eq('id', err.existingClient.id)
        .select('id, nombre, telefono, email, id_kommo, cpf, numero_cliente, clave_acceso')
        .single();
      if (error) throw error;
      return { cliente: data, created: false, kommo };
    }
    throw err;
  }
};

const findOpenEntrada = async (clienteId, servicio) => {
  const servicioNorm = servicio.trim().toUpperCase();
  const { data, error } = await supabase
    .from('entradas')
    .select('id, servicio, estado_tramite')
    .eq('id_cliente', clienteId)
    .eq('servicio', servicioNorm)
    .order('creado_en', { ascending: false });
  if (error) throw error;
  return (data || []).find((row) => !['completada', 'cancelada'].includes(String(row.estado_tramite || '').toLowerCase())) || null;
};

const ensureFormularioPendiente = async (clienteId, entradaId, servicio) => {
  const { data: existing, error: existingError } = await supabase
    .from('formularios_clientes')
    .select('id, estado, entrada_id')
    .eq('cliente_id', clienteId)
    .eq('entrada_id', entradaId)
    .order('creado_en', { ascending: false })
    .limit(5);
  if (existingError) throw existingError;

  const pending = (existing || []).find((row) => String(row.estado || '').toLowerCase() === 'pendiente');
  if (pending) return pending;

  const completed = (existing || []).find((row) => String(row.estado || '').toLowerCase() === 'completado');
  if (completed) return completed;

  const { data, error } = await supabase
    .from('formularios_clientes')
    .insert({
      cliente_id: clienteId,
      entrada_id: entradaId,
      tipo_formulario: servicio.trim().toUpperCase(),
      estado: 'Pendiente',
      respuestas: {},
    })
    .select('id, estado, entrada_id')
    .single();
  if (error) throw error;
  return data;
};

const ensurePortalCredentials = async (clienteId) => {
  let creds = await getCredencialesPortal(clienteId);
  if (!creds?.numero_cliente) {
    await generarNumeroCliente(clienteId);
    creds = await getCredencialesPortal(clienteId);
  }
  if (!creds?.clave_acceso) {
    await updateCredencialesPortal(clienteId, { clave_acceso: generateSecurePassword() });
    creds = await getCredencialesPortal(clienteId);
  }
  return creds;
};

export const listarTramitesAltaRapida = () => getCatalogoTramites();

export const prepararAltaRapida = async ({ idKommo, servicio }) => {
  const kommoId = normalizeKommoId(idKommo);
  if (!kommoId) throw new Error('Ingresa el ID de Kommo del cliente');
  if (!servicio?.trim()) throw new Error('Elige el trámite');

  const { cliente, created } = await ensureClienteFromKommo(kommoId);
  let entrada = await findOpenEntrada(cliente.id, servicio);
  if (!entrada) {
    entrada = await createEntrada({ id_cliente: cliente.id, servicio });
  }

  const formulario = await ensureFormularioPendiente(cliente.id, entrada.id, servicio);
  const credenciales = await ensurePortalCredentials(cliente.id);
  const portalUrl = await getPortalClientesUrl();

  return {
    cliente,
    created,
    entrada,
    formulario,
    credenciales,
    portalUrl,
    mensaje: buildPortalAccessMessage({
      numero: credenciales.numero_cliente,
      clave: credenciales.clave_acceso,
      url: portalUrl,
      servicio: servicio.trim().toUpperCase(),
      nombre: cliente.nombre,
    }),
  };
};
