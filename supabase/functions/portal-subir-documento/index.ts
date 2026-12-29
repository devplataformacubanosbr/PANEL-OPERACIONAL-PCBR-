import { serve } from "https://deno.land/std@0.177.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3'
import {
  buildCpfOrFilter,
  CLIENT_IDENTITY_SELECT,
  identityDocOrFilter,
  readIdentityDoc,
} from '../_shared/postgrestFilters.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const BUCKET = 'documentos_operacionales'
const MAX_SIZE_MB = 10
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']

// Debe coincidir EXACTAMENTE con DOCUMENT_TYPE_OPTIONS en
// src/components/clientView.constants.js -- es el vocabulario que usa el
// checklist de "PDF Único" (tramites_requisitos.tipo_documento) para hacer
// match automático. Si un cliente sube su CPF por el Portal y esto lo
// etiqueta como "FOTO" genérico en vez de "CPF", el checklist nunca lo
// reconoce y el PDF Único jamás se arma solo -- por eso el Portal necesita
// esta clasificación (antes solo el dashboard, vía elección manual del
// staff, dejaba el tipo bien puesto).
const TIPOS_DOCUMENTO_VALIDOS = [
  'FOTO', 'FOTO 3X4', 'COMPROBANTE', 'COMPROBANTE DE RESIDENCIA',
  'RNM', 'CARNET DE IDENTIDAD', 'DOCUMENTO IDENTIDAD', 'PASAPORTE',
  'CPF', 'RECIBO SISCONARE', 'FORMULARIO', 'OTRO',
]

// Claves de datos que la IA puede intentar extraer de un documento, y que
// mapean 1:1 a columnas de `clientes`. Mantener esta lista sincronizada con
// las columnas reales de `database/standalone/001_schema.sql` -- cualquier
// clave que la IA devuelva fuera de esta lista se descarta sin más (ver
// sanitizeDatosExtraidos), nunca se hace `UPDATE ... SET <col dinámica>`.
const CAMPOS_EXTRAIBLES_CLIENTE = [
  'nombre', 'nacionalidad', 'fecha_nacimiento', 'lugar_nacimiento',
  'numero_pasaporte', 'fecha_emision_pasaporte', 'fecha_vencimiento_pasaporte',
  'cpf', 'carnet_identidad', 'rnm', 'numero_refugio', 'nombre_padre',
  'nombre_madre', 'direccion',
]

function sanitizeDatosExtraidos(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const key of CAMPOS_EXTRAIBLES_CLIENTE) {
    const val = (raw as Record<string, unknown>)[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      out[key] = val.trim()
    }
  }
  return out
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

// Clasifica el tipo de documento Y extrae los datos del cliente que sean
// claramente legibles en la imagen (nombre, CPF, fecha de nacimiento, etc.),
// con IA de visión (Groq), en una sola llamada. Solo se llama para imágenes
// -- un PDF/Word requeriría renderizar la primera página a imagen primero,
// que hoy solo sabe hacer el navegador (pdfjs+canvas), no Deno.
// Si algo falla (sin API key, Groq caído, respuesta rara, imagen muy pesada),
// se traga el error y devuelve tipo null y datos vacíos: el caller cae al
// tipo genérico de siempre y no actualiza al cliente, la subida nunca se
// rompe por esto.
async function classifyAndExtract(bytes: Uint8Array, mimeType: string): Promise<{ tipo: string | null; datos: Record<string, string> }> {
  try {
    const groqApiKey = Deno.env.get('GROQ_API_KEY')
    if (!groqApiKey) return { tipo: null, datos: {} }

    const base64 = uint8ToBase64(bytes)
    // Reglas de dominio (orden de nombre en pasaportes, MRZ, Filiação de RNM,
    // etc.) portadas de la extracción probada del dashboard -- ver
    // analyzeDocumentImage en src/services/aiService.js. Mantener ambas en
    // sync si se ajusta una: acá no se puede importar ese archivo (corre en
    // el navegador, usa canvas/DOM que no existen en Deno).
    const prompt = `Eres un asistente que lee documentos de identidad e inmigración para una agencia de trámites migratorios en Brasil. Vas a hacer DOS cosas con esta imagen:

1) Clasifica el tipo de documento usando EXACTAMENTE uno de estos valores (ni uno más):
${TIPOS_DOCUMENTO_VALIDOS.join(', ')}

Guía rápida: pasaporte -> PASAPORTE. CPF (Brasil) -> CPF. Carnet/cédula de identidad de Cuba u otro país de origen -> CARNET DE IDENTIDAD. RNM (Registro Nacional Migratório de Brasil) -> RNM. Cuenta de luz/agua/gas o contrato a nombre del cliente (comprobante de domicilio) -> COMPROBANTE DE RESIDENCIA. Recibo del sistema Sisconare (solicitud de refugio) -> RECIBO SISCONARE. Foto tipo carnet 3x4 -> FOTO 3X4. Cualquier otro comprobante/recibo -> COMPROBANTE. Formulario en blanco o completado a mano -> FORMULARIO. Selfie o foto que no encaja en nada de lo anterior -> FOTO. Si no estás seguro -> OTRO.

2) Extrae los datos del cliente que estén CLARAMENTE visibles y legibles en esta imagen, usando exclusivamente estas claves cuando apliquen: ${CAMPOS_EXTRAIBLES_CLIENTE.join(', ')}.

REGLAS DE EXTRACCIÓN:
- Todas las fechas en formato ISO YYYY-MM-DD.
- El campo cpf solo con dígitos.
- Pasaportes: cuidado con el orden del nombre. "APELLIDOS/SURNAMES" suele ir arriba y "NOMBRES/GIVEN NAMES" debajo -- concatena siempre como "NOMBRE(S) APELLIDO(S)" (ej. Apellidos: GUIBERT GONZALEZ, Nombres: GEORGINA -> nombre: "GEORGINA GUIBERT GONZALEZ").
- "Nº DE PASAPORTE/PASSPORT Nº" (letras+números, ej. L302474) va en numero_pasaporte. "Nº DE IDENTIDAD/ID Nº" (solo dígitos, ej. 11 dígitos) va en carnet_identidad, NUNCA en numero_pasaporte.
- Si la parte principal del pasaporte está borrosa, usa el código MRZ (las dos líneas de letras/números abajo) para nombre, número de pasaporte y carnet de identidad.
- RNM: el código alfanumérico bajo "RNM" (ej. F744334-H) va en rnm. Concatena "NOME"+"SOBRENOME" para nombre. Bajo "FILIAÇÃO" aparecen los padres -- asigna nombre_madre/nombre_padre por sentido común según los nombres (no asumas que el primero siempre es la madre).
- Recibo Sisconare: el número bajo "Protocolo de Solicitação de Refúgio" va en numero_refugio; "Validade" en fecha_vencimiento_refugio.
- NUNCA inventes, adivines ni completes un dato que no se vea con certeza en la imagen -- omite la clave por completo si no estás seguro.

Devuelve ÚNICAMENTE un objeto JSON puro, sin markdown, con esta forma exacta:
{"tipo_documento": "VALOR", "datos_extraidos": {"clave": "valor", ...}}`

    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${groqApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'qwen/qwen3.8-27b',
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } },
          ],
        }],
        temperature: 0.1,
        max_tokens: 500,
        response_format: { type: 'json_object' },
      }),
    })

    if (!res.ok) {
      console.warn('[portal-subir-documento] Groq clasificación HTTP', res.status, await res.text().catch(() => ''))
      return { tipo: null, datos: {} }
    }

    const data = await res.json()
    const raw = (data.choices?.[0]?.message?.content || '').trim()
    const cleaned = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim()
    const parsed = JSON.parse(cleaned)
    const tipoRaw = String(parsed.tipo_documento || '').toUpperCase().trim()
    const tipo = TIPOS_DOCUMENTO_VALIDOS.includes(tipoRaw) ? tipoRaw : null
    const datos = sanitizeDatosExtraidos(parsed.datos_extraidos)

    return { tipo, datos }
  } catch (err) {
    console.warn('[portal-subir-documento] Clasificación/extracción IA falló, usando tipo genérico:', (err as Error).message)
    return { tipo: null, datos: {} }
  }
}

// Aplica al cliente solo los campos extraídos que hoy están vacíos en su
// ficha -- nunca pisa un valor ya cargado (a mano o por una subida anterior),
// para que un documento borroso o mal leído jamás corrija silenciosamente un
// dato que el staff ya revisó. Si no hay nada nuevo que llenar, no hace UPDATE.
async function rellenarDatosFaltantesCliente(
  supabaseAdmin: any,
  clienteId: number,
  datosExtraidos: Record<string, string>
): Promise<void> {
  if (Object.keys(datosExtraidos).length === 0) return

  const { data: clienteActual, error: fetchError } = await supabaseAdmin
    .from('clientes')
    .select(CAMPOS_EXTRAIBLES_CLIENTE.join(','))
    .eq('id', clienteId)
    .single()

  if (fetchError || !clienteActual) {
    console.warn('[portal-subir-documento] No se pudo leer cliente para rellenar datos:', fetchError?.message)
    return
  }

  const actualizacion: Record<string, string> = {}
  for (const [key, value] of Object.entries(datosExtraidos)) {
    const valorActual = (clienteActual as Record<string, unknown>)[key]
    if (valorActual === null || valorActual === undefined || String(valorActual).trim() === '') {
      actualizacion[key] = value
    }
  }

  if (Object.keys(actualizacion).length === 0) return

  actualizacion.modificado_en = new Date().toISOString()

  const { error: updateError } = await supabaseAdmin
    .from('clientes')
    .update(actualizacion)
    .eq('id', clienteId)

  if (updateError) {
    console.warn('[portal-subir-documento] No se pudo actualizar cliente con datos extraídos:', updateError.message)
  }
}

const NAME_CONNECTORS = new Set(['de', 'del', 'la', 'las', 'los', 'da', 'das', 'do', 'dos', 'e', 'y'])
const PLACEHOLDER_EXACT = new Set([
  'sin nombre', 'cliente', 'nuevo cliente', 'nuevo familiar', 'desconocido',
  'desconocida', 'usuario', 'whatsapp', 'kommo', 'contacto', 'lead',
  'no name', 'unknown', 's/n', 'na', 'n/a', 'none', 'null', 'test',
])
const NON_IDENTITY_DOC_TYPES = ['RESIDENCIA', 'DOMICILIO', 'PIX', 'PAGO', 'FATURA', 'FACTURA', 'COMPROBANTE', 'COMPROVANTE', 'RECIBO', 'FORMULARIO', 'OTRO']

const normalizeName = (name: string) => String(name || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[.,;:/\\\-_()[\]{}"'`]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()

const isPlaceholderName = (name: string | null | undefined): boolean => {
  const norm = normalizeName(name || '')
  if (!norm || norm.length < 2) return true
  if (PLACEHOLDER_EXACT.has(norm)) return true
  const letters = norm.replace(/[^a-z]/g, '')
  const digits = norm.replace(/\D/g, '')
  if (letters.length < 2) return true
  if (digits.length >= 6 && letters.length <= 4) return true
  return /^(cliente|contacto|whatsapp|usuario|lead)\s*\d*$/.test(norm)
}

const tokenizeName = (name: string, keepSingle = false): string[] => {
  const filtered = normalizeName(name).split(' ').filter((t) => t && !NAME_CONNECTORS.has(t))
  return keepSingle ? filtered : filtered.filter((t) => t.length >= 2)
}

const cleanCpfDigits = (val: unknown): string => {
  const d = String(val || '').replace(/\D/g, '')
  return d.length === 11 ? d : ''
}

const normalizeDocCode = (val: unknown): string =>
  val ? String(val).trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : ''

const levenshtein = (a: string, b: string): number => {
  if (a === b) return 0
  const m = a.length, n = b.length
  const prev = Array.from({ length: n + 1 }, (_, j) => j)
  const curr = new Array(n + 1)
  for (let i = 1; i <= m; i++) {
    curr[0] = i
    for (let j = 1; j <= n; j++) {
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j]
  }
  return prev[n]
}

const isGenderPair = (a: string, b: string): boolean => {
  if (a.length === b.length && a.length >= 4 && a.slice(0, -1) === b.slice(0, -1)) {
    const ends = new Set([a.slice(-1), b.slice(-1)])
    if (ends.has('a') && ends.has('o')) return true
  }
  const s = a.length < b.length ? a : b
  const l = a.length < b.length ? b : a
  return l.length === s.length + 1 && l === `${s}a` && s.length >= 4
}

const phoneticKey = (t: string): string =>
  t.replace(/ph/g, 'f').replace(/qu/g, 'k').replace(/z/g, 's').replace(/y/g, 'i').replace(/v/g, 'b').replace(/(.)\1+/g, '$1')

const areTokensEqual = (a: string, b: string, allowInitial = false): boolean => {
  if (!a || !b) return false
  if (a === b) return true
  if ((a === 'miguel' && b === 'miquel') || (a === 'miquel' && b === 'miguel')) return true
  if (allowInitial) {
    if (a.length === 1 && b.length >= 3 && b.startsWith(a)) return true
    if (b.length === 1 && a.length >= 3 && a.startsWith(b)) return true
  }
  if (a.length < 2 || b.length < 2 || isGenderPair(a, b)) return false
  if (phoneticKey(a) === phoneticKey(b) && Math.min(a.length, b.length) >= 3) return true
  const minLen = Math.min(a.length, b.length)
  const maxDist = minLen >= 8 ? 2 : minLen >= 4 ? 1 : 0
  return maxDist > 0 && levenshtein(a, b) <= maxDist
}

const compareNames = (nameA: string, nameB: string, allowSinglePartial = false): { same: boolean; score: number } => {
  const nA = normalizeName(nameA), nB = normalizeName(nameB)
  if (!nA || !nB) return { same: false, score: 0 }
  if (nA === nB) return { same: true, score: 1 }

  const tA = tokenizeName(nameA, true), tB = tokenizeName(nameB, true)
  const mA = tA.filter((t) => t.length >= 2), mB = tB.filter((t) => t.length >= 2)
  if (mA.length === 0 || mB.length === 0) return { same: false, score: 0 }

  const shorter = tA.length <= tB.length ? tA : tB
  const longer = tA.length <= tB.length ? tB : tA
  const used = new Set<number>()
  let matched = 0
  for (const sTok of shorter) {
    const idx = longer.findIndex((lTok, j) => !used.has(j) && areTokensEqual(sTok, lTok, true))
    if (idx !== -1) { used.add(idx); matched++ }
  }

  if (tA.length === 1 || tB.length === 1) {
    if (!allowSinglePartial) return { same: false, score: 0 }
    const s = tA.length === 1 ? tA[0] : tB[0]
    const multi = tA.length === 1 ? tB : tA
    const ok = multi.some((t) => areTokensEqual(s, t) || (s.length >= 4 && t.startsWith(s)))
    return { same: ok, score: ok ? 0.75 : 0 }
  }

  const covS = matched / shorter.length
  const covL = matched / longer.length
  const firstMatch = areTokensEqual(tA[0], tB[0], true)
  if (matched === shorter.length && matched >= 2) return { same: true, score: 0.85 + 0.15 * covL }
  if (shorter.length >= 3 && matched >= 2 && (firstMatch || covS >= 0.75)) return { same: true, score: 0.75 + 0.2 * covS }
  return { same: false, score: covS * 0.5 }
}

function detectPersonMismatch(
  currentCliente: { nombre?: string | null; cpf?: string | null; numero_pasaporte?: string | null; carnet_identidad?: string | null; rnm?: string | null; campos_personalizados?: Record<string, unknown> | null } | null,
  datos: Record<string, string>,
  tipoDoc: string | null
): boolean {
  if (!currentCliente) return false
  const upperType = String(tipoDoc || '').toUpperCase()
  if (!upperType.includes('SISCONARE') && !upperType.includes('REFUGIO') && NON_IDENTITY_DOC_TYPES.some((t) => upperType.includes(t))) {
    return false
  }

  const extCpf = cleanCpfDigits(datos.cpf)
  const curCpf = cleanCpfDigits(currentCliente.cpf)
  if (extCpf && curCpf) return extCpf !== curCpf

  const extPas = normalizeDocCode(datos.numero_pasaporte)
  if (extPas && extPas === normalizeDocCode(readIdentityDoc(currentCliente, 'numero_pasaporte'))) return false
  const extCi = normalizeDocCode(datos.carnet_identidad)
  if (extCi && extCi === normalizeDocCode(readIdentityDoc(currentCliente, 'carnet_identidad'))) return false
  const extRnm = normalizeDocCode(datos.rnm)
  if (extRnm && extRnm === normalizeDocCode(readIdentityDoc(currentCliente, 'rnm'))) return false

  if (isPlaceholderName(currentCliente.nombre) || !datos.nombre || isPlaceholderName(datos.nombre)) {
    return false
  }

  return !compareNames(currentCliente.nombre || '', datos.nombre, true).same
}

async function resolveOrCreateRelatedClient(
  supabaseAdmin: any,
  currentClienteId: number,
  datosExtraidos: Record<string, string>
): Promise<number> {
  const cleanCpf = cleanCpfDigits(datosExtraidos.cpf)
  const formattedCpf = cleanCpf ? `${cleanCpf.slice(0, 3)}.${cleanCpf.slice(3, 6)}.${cleanCpf.slice(6, 9)}-${cleanCpf.slice(9, 11)}` : ''
  const cleanPas = normalizeDocCode(datosExtraidos.numero_pasaporte)
  const cleanCi = normalizeDocCode(datosExtraidos.carnet_identidad)
  const cleanRnm = normalizeDocCode(datosExtraidos.rnm)

  const candidates: Array<{ id: number; nombre?: string; cpf?: string; numero_pasaporte?: string | null; carnet_identidad?: string | null; rnm?: string | null; campos_personalizados?: Record<string, unknown> }> = []
  const seen = new Set<number>()
  const addCands = (rows: typeof candidates | null) => {
    for (const r of rows || []) {
      if (r && r.id !== currentClienteId && !seen.has(r.id)) {
        seen.add(r.id)
        candidates.push(r)
      }
    }
  }

  if (cleanCpf) {
    const cpfFilter = buildCpfOrFilter(cleanCpf)
    if (cpfFilter) {
      const { data } = await supabaseAdmin.from('clientes').select(CLIENT_IDENTITY_SELECT).neq('id', currentClienteId).or(cpfFilter).limit(10)
      addCands(data as typeof candidates | null)
    }
  }

  const docFilter = identityDocOrFilter({ numero_pasaporte: cleanPas, carnet_identidad: cleanCi, rnm: cleanRnm })
  if (docFilter) {
    const { data } = await supabaseAdmin.from('clientes').select(CLIENT_IDENTITY_SELECT).neq('id', currentClienteId).or(docFilter).limit(10)
    addCands(data as typeof candidates | null)
  }

  if (datosExtraidos.nombre && !isPlaceholderName(datosExtraidos.nombre)) {
    const stems = [...new Set(
      tokenizeName(datosExtraidos.nombre)
        .flatMap((tok) => tok.match(/[a-z]{3,}/g) || [])
        .map((r) => r.slice(0, Math.min(r.length, 5)))
    )].slice(0, 4)
    if (stems.length > 0) {
      const { data } = await supabaseAdmin.from('clientes').select(CLIENT_IDENTITY_SELECT).neq('id', currentClienteId).or(stems.map((s) => `nombre.ilike.%${s}%`).join(',')).limit(100)
      addCands(data as typeof candidates | null)
    }
  }

  let targetClienteId: number | null = null
  if (cleanCpf) {
    const hit = candidates.find((c) => cleanCpfDigits(c.cpf) === cleanCpf)
    if (hit) targetClienteId = hit.id
  }
  if (!targetClienteId) {
    for (const c of candidates) {
      if (cleanPas && normalizeDocCode(readIdentityDoc(c, 'numero_pasaporte')) === cleanPas) { targetClienteId = c.id; break }
      if (cleanCi && normalizeDocCode(readIdentityDoc(c, 'carnet_identidad')) === cleanCi) { targetClienteId = c.id; break }
      if (cleanRnm && normalizeDocCode(readIdentityDoc(c, 'rnm')) === cleanRnm) { targetClienteId = c.id; break }
    }
  }
  if (!targetClienteId && datosExtraidos.nombre && !isPlaceholderName(datosExtraidos.nombre)) {
    let bestScore = 0
    for (const c of candidates) {
      if (isPlaceholderName(c.nombre)) continue
      const candCpf = cleanCpfDigits(c.cpf)
      if (cleanCpf && candCpf && candCpf !== cleanCpf) continue
      const cmp = compareNames(c.nombre || '', datosExtraidos.nombre, false)
      if (cmp.same && cmp.score > bestScore) {
        bestScore = cmp.score
        targetClienteId = c.id
      }
    }
  }

  if (!targetClienteId) {
    const insertPayload: Record<string, unknown> = { ...datosExtraidos }
    if (formattedCpf) insertPayload.cpf = formattedCpf
    if (datosExtraidos.nombre) insertPayload.nombre = datosExtraidos.nombre.trim().toUpperCase()
    insertPayload.estado_cliente = 'nuevo'
    insertPayload.canal_adquisicion = 'Familiar Vinculado'
    const { data: nuevoCliente, error: createError } = await supabaseAdmin
      .from('clientes')
      .insert(insertPayload)
      .select('id')
      .single()
    if (createError || !nuevoCliente) throw createError || new Error('No se pudo crear el cliente relacionado.')
    targetClienteId = nuevoCliente.id
  }

  // Evitar relaciones duplicadas si ya llegó antes otro documento de esta
  // misma persona relacionada (en cualquiera de los dos sentidos).
  const { data: existingRelation } = await supabaseAdmin
    .from('relaciones_clientes')
    .select('id')
    .or(`and(cliente_id.eq.${currentClienteId},cliente_relacionado_id.eq.${targetClienteId}),and(cliente_id.eq.${targetClienteId},cliente_relacionado_id.eq.${currentClienteId})`)
    .limit(1)

  if (!existingRelation || existingRelation.length === 0) {
    const { error: relError } = await supabaseAdmin
      .from('relaciones_clientes')
      .insert({ cliente_id: currentClienteId, cliente_relacionado_id: targetClienteId, tipo_relacion: 'Familiar' })
    if (relError && relError.code !== '23505') {
      console.warn('[portal-subir-documento] Error creando relación automática:', relError.message)
    }
  }

  if (!targetClienteId) {
    throw new Error('No se pudo resolver ni crear el cliente relacionado.')
  }

  return targetClienteId
}

// Permite que un cliente del Portal (PORTALClientes-PCBR) suba sus propios
// documentos. El portal corre siempre como rol `anon` (login propio por
// numero_cliente/clave_acceso vía login_cliente_portal, nunca crea sesión
// real de Supabase Auth), así que no hay JWT de usuario que verificar como
// en invite-team-member. En su lugar, re-validamos identificador+clave contra
// login_cliente_portal en cada subida, y el id_cliente que esa función
// devuelve es la única fuente de verdad — nunca se confía en un id mandado
// por el cliente, para que nadie pueda subir un documento "como si fuera"
// otro cliente.
serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const authClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? ''
    )
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    const formData = await req.formData()
    const identificador = formData.get('identificador')
    const clave = formData.get('clave')
    const file = formData.get('file')

    if (!identificador || !clave || !file || !(file instanceof File)) {
      return new Response(JSON.stringify({ error: 'Faltan datos requeridos.' }), { status: 400, headers: corsHeaders })
    }

    const { data: loginData, error: loginError } = await authClient.rpc('login_cliente_portal', {
      p_identificador: String(identificador).trim(),
      p_clave: String(clave).trim(),
    })

    if (loginError || !loginData?.success || !loginData?.cliente?.id) {
      return new Response(JSON.stringify({ error: 'Credenciales inválidas' }), { status: 401, headers: corsHeaders })
    }

    const clienteId = loginData.cliente.id

    if (file.size > MAX_SIZE_MB * 1024 * 1024) {
      return new Response(JSON.stringify({ error: `El archivo supera el límite de ${MAX_SIZE_MB}MB.` }), { status: 400, headers: corsHeaders })
    }
    if (!ALLOWED_TYPES.includes(file.type)) {
      return new Response(JSON.stringify({ error: `Tipo de archivo no permitido: ${file.type}` }), { status: 400, headers: corsHeaders })
    }

    const ext = file.name.split('.').pop()?.toLowerCase() || 'bin'
    const uniqueName = `${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`
    const storagePath = `${clienteId}/${uniqueName}`

    const fileBytes = new Uint8Array(await file.arrayBuffer())

    const { error: uploadError } = await supabaseAdmin.storage
      .from(BUCKET)
      .upload(storagePath, fileBytes, { contentType: file.type, upsert: false })

    if (uploadError) throw uploadError

    const { tipo: tipoClasificado, datos: datosExtraidos } = file.type.startsWith('image/')
      ? await classifyAndExtract(fileBytes, file.type)
      : { tipo: null, datos: {} }

    const { data: docRecord, error: dbError } = await supabaseAdmin
      .from('documentos_operacionales')
      .insert({
        id_cliente: clienteId,
        tipo_documento: tipoClasificado || (file.type.startsWith('image/') ? 'FOTO' : 'COMPROBANTE'),
        nombre_archivo: file.name,
        url_archivo: storagePath,
        tamaño_bytes: file.size,
        tipo_contenido: file.type,
        subido_por: 'Cliente (App)',
        estado: 'pendiente',
      })
      .select()
      .single()

    if (dbError) throw dbError

    // ¿El documento es claramente de otra persona (no del dueño de esta
    // cuenta del Portal)? Si es así, no le llenamos la ficha al dueño de la
    // cuenta: buscamos/creamos el cliente relacionado correcto, movemos el
    // documento para allá y aplicamos los datos extraídos ahí -- todo
    // automático, antes de que un operacional lo vea.
    let clienteParaDatos = clienteId
    if (Object.keys(datosExtraidos).length > 0) {
      try {
        const { data: clienteActual } = await supabaseAdmin
          .from('clientes')
          .select('nombre, cpf, campos_personalizados')
          .eq('id', clienteId)
          .single()

        if (detectPersonMismatch(clienteActual, datosExtraidos, tipoClasificado)) {
          const targetClienteId = await resolveOrCreateRelatedClient(supabaseAdmin, clienteId, datosExtraidos)

          await supabaseAdmin
            .from('documentos_operacionales')
            .update({ id_cliente: targetClienteId })
            .eq('id', docRecord.id)
          docRecord.id_cliente = targetClienteId

          clienteParaDatos = targetClienteId
        }
      } catch (mismatchErr) {
        console.warn('[portal-subir-documento] Chequeo de persona distinta falló:', (mismatchErr as Error).message)
      }
    }

    // Auto-completar la ficha del cliente (el dueño de la cuenta, o el
    // relacionado recién resuelto si el documento era de otra persona) con lo
    // que la IA leyó del documento, antes de que un operacional lo revise.
    // Solo llena campos vacíos (ver rellenarDatosFaltantesCliente) -- si esto
    // falla, no rompe la subida, el documento ya quedó guardado.
    await rellenarDatosFaltantesCliente(supabaseAdmin, clienteParaDatos, datosExtraidos)

    return new Response(JSON.stringify({ success: true, documento: docRecord }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    })

  } catch (error) {
    console.error('Error subiendo documento del portal:', error)
    return new Response(JSON.stringify({ error: (error as Error).message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    })
  }
})
