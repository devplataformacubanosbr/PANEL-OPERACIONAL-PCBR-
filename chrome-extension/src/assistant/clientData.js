import { authFetch, getAuthenticatedContext, restGet } from './session.js';

const SECRET_KEYS = /clave|password|senha|portal|token|secret/i;

export function sanitizeForAssistant(value) {
  if (Array.isArray(value)) return value.map(sanitizeForAssistant);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, nested] of Object.entries(value)) {
    if (SECRET_KEYS.test(key)) continue;
    if (key === 'clave_acceso' || key === 'numero_cliente') continue;
    out[key] = sanitizeForAssistant(nested);
  }
  return out;
}

export async function searchClients(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const encoded = encodeURIComponent(`%${q}%`);
  const rows = await restGet(
    `clientes?or=(nombre.ilike.${encoded},cpf.ilike.${encoded},telefono.ilike.${encoded},email.ilike.${encoded})&select=id,nombre,cpf,telefono,email&limit=12`
  );
  return Array.isArray(rows) ? rows : [];
}

export async function loadFullClientData(clientId) {
  const { supaUrl } = await getAuthenticatedContext();
  const baseData = await restGet(`clientes?id=eq.${clientId}&select=*`);
  if (!baseData?.length) throw new Error('Cliente no encontrado');
  const client = baseData[0];

  const [customData, entradasData] = await Promise.all([
    restGet(`cliente_datos_operacionales?id_cliente=eq.${client.id}&select=valor,campos_datos_operacionales(nombre_campo)`).catch(() => []),
    restGet(`entradas?id_cliente=eq.${client.id}&select=datos_personalizados,id_lead&order=creado_en.desc`).catch(() => []),
  ]);

  const fullData = {
    ...(client.campos_personalizados || {}),
    id: client.id,
    id_kommo: client.id_kommo,
    id_lead: (entradasData || []).find((entrada) => entrada?.id_lead)?.id_lead || null,
    nombre: client.nombre,
    cpf: client.cpf,
    email: client.email,
    telefono: client.telefono,
    pais: client.pais,
    ciudad: client.ciudad,
    fecha_nacimiento: client.fecha_nacimiento,
    estado_civil: client.estado_civil,
    sexo: client.sexo,
    nacionalidad: client.nacionalidad,
    direccion: client.direccion,
  };

  (customData || []).forEach((cd) => {
    if (cd.campos_datos_operacionales?.nombre_campo) {
      fullData[cd.campos_datos_operacionales.nombre_campo.toLowerCase()] = cd.valor;
    }
  });

  (entradasData || []).forEach((ent) => {
    if (!ent.datos_personalizados) return;
    Object.keys(ent.datos_personalizados).forEach((key) => {
      if (ent.datos_personalizados[key] && !fullData[key]) {
        fullData[key] = ent.datos_personalizados[key];
      }
    });
  });

  let relatives = [];
  try {
    const relRes = await authFetch(
      `${supaUrl}/rest/v1/relaciones_clientes?or=(cliente_id.eq.${client.id},cliente_relacionado_id.eq.${client.id})&select=*,cliente_principal:clientes!cliente_id(*),cliente_secundario:clientes!cliente_relacionado_id(*)`
    );
    if (relRes.ok) {
      const relacionesData = await relRes.json();
      relatives = (relacionesData || []).map((r) => {
        if (String(r.cliente_id) === String(client.id)) {
          return { ...r.cliente_secundario, tipo_relacion: r.tipo_relacion };
        }
        return { ...r.cliente_principal, tipo_relacion: r.tipo_relacion };
      }).filter((r) => r && r.id);

      relatives.forEach((rel) => {
        if (!rel.tipo_relacion) return;
        const prefix = rel.tipo_relacion.toLowerCase()
          .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]/g, '_');
        Object.keys(rel).forEach((key) => {
          if (key !== 'tipo_relacion' && key !== 'id') {
            fullData[`${prefix}_${key}`] = rel[key];
          }
        });
      });
    }
  } catch (err) {
    console.warn('Asistente IA: error cargando familiares', err);
  }

  try {
    const formData = await restGet(`formularios_clientes?cliente_id=eq.${client.id}&select=respuestas`);
    (formData || []).forEach((form) => {
      if (!form.respuestas) return;
      Object.keys(form.respuestas).forEach((key) => {
        fullData[key.toLowerCase()] = form.respuestas[key];
      });
    });
  } catch (err) {
    console.warn('Asistente IA: error cargando formularios', err);
  }

  return {
    client: sanitizeForAssistant(client),
    fullData: sanitizeForAssistant(fullData),
    relatives: sanitizeForAssistant(relatives),
  };
}

export async function setActiveClientById(clientId) {
  const loaded = await loadFullClientData(clientId);
  await chrome.storage.local.set({
    activeClient: loaded.fullData,
    activeClientRelatives: loaded.relatives,
  });
  return loaded;
}

export async function getClienteDetails(clienteId) {
  const [loaded, docsOp, docsPend, entradas] = await Promise.all([
    loadFullClientData(clienteId),
    restGet(`documentos_operacionales?id_cliente=eq.${clienteId}&select=id,nombre_archivo,tipo_documento,estado,creado_en&order=creado_en.desc`).catch(() => []),
    restGet(`documentos_pendientes?cliente_id=eq.${clienteId}&select=id,nombre_archivo,tipo_documento,estado,creado_en&order=creado_en.desc`).catch(() => []),
    restGet(`entradas?id_cliente=eq.${clienteId}&select=id,servicio,estado_tramite,valor,creado_en&order=creado_en.desc`).catch(() => []),
  ]);

  const documentos = [...(docsOp || []), ...(docsPend || [])].map((doc) => ({
    id: doc.id,
    nombre_archivo: doc.nombre_archivo,
    tipo_documento: doc.tipo_documento || 'sin clasificar',
    estado: doc.estado,
    creado_en: doc.creado_en,
  }));

  return {
    cliente: loaded.client,
    datos_para_formulario: compactFilledFields(loaded.fullData),
    familiares: (loaded.relatives || []).map((rel) => ({
      id: rel.id,
      nombre: rel.nombre,
      tipo_relacion: rel.tipo_relacion,
      cpf: rel.cpf,
    })),
    documentos,
    tramites: entradas || [],
  };
}

function compactFilledFields(data) {
  return Object.fromEntries(
    Object.entries(data || {}).filter(([, value]) => value !== null && value !== undefined && value !== '')
  );
}
