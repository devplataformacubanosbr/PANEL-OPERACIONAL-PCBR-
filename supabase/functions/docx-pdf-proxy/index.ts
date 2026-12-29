import { serve } from "https://deno.land/std@0.177.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const PDF_MIME = 'application/pdf'
const GOOGLE_DOC_MIME = 'application/vnd.google-apps.document'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function base64ToBytes(base64: string) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function looksLikeDocx(bytes: Uint8Array) {
  return bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b
}

function looksLikePdf(bytes: Uint8Array) {
  return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46
}

async function refreshGmailAccessToken(supabaseAdmin: ReturnType<typeof createClient>) {
  const { data: integracion } = await supabaseAdmin
    .from('integraciones_email')
    .select('refresh_token, access_token')
    .eq('activo', true)
    .maybeSingle()

  if (!integracion?.refresh_token) return integracion?.access_token || null

  const clientId = Deno.env.get('GMAIL_CLIENT_ID')
  const clientSecret = Deno.env.get('GMAIL_CLIENT_SECRET')
  if (!clientId || !clientSecret) return integracion.access_token || null

  const refreshResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: integracion.refresh_token,
      grant_type: 'refresh_token',
    }),
  })
  if (!refreshResponse.ok) return integracion.access_token || null
  const refreshData = await refreshResponse.json()
  return refreshData.access_token || integracion.access_token || null
}

async function convertDocxToPdfWithDrive(docxBytes: Uint8Array, accessToken: string, filename: string) {
  const boundary = `docxpdf_${crypto.randomUUID()}`
  const metadata = JSON.stringify({
    name: filename.replace(/\.docx$/i, '') || 'documento-generado',
    mimeType: GOOGLE_DOC_MIME,
  })

  const preamble = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${DOCX_MIME}\r\n\r\n`
  const closing = `\r\n--${boundary}--`
  const preambleBytes = new TextEncoder().encode(preamble)
  const closingBytes = new TextEncoder().encode(closing)
  const body = new Uint8Array(preambleBytes.length + docxBytes.length + closingBytes.length)
  body.set(preambleBytes, 0)
  body.set(docxBytes, preambleBytes.length)
  body.set(closingBytes, preambleBytes.length + docxBytes.length)

  const uploadResponse = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  )

  if (!uploadResponse.ok) {
    const detail = await uploadResponse.text()
    throw new Error(`Drive upload ${uploadResponse.status}: ${detail.slice(0, 240)}`)
  }

  const uploaded = await uploadResponse.json()
  const fileId = String(uploaded?.id || '')
  if (!fileId) throw new Error('Drive no devolvió el documento convertido.')

  try {
    const exportResponse = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(PDF_MIME)}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    )
    if (!exportResponse.ok) {
      const detail = await exportResponse.text()
      throw new Error(`Drive export ${exportResponse.status}: ${detail.slice(0, 240)}`)
    }
    const pdfBytes = new Uint8Array(await exportResponse.arrayBuffer())
    if (!looksLikePdf(pdfBytes)) throw new Error('Drive no devolvió un PDF válido.')
    return pdfBytes
  } finally {
    await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    }).catch(() => {})
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return jsonResponse({ error: 'Unauthorized' }, 401)

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
    )
    const jwt = authHeader.replace('Bearer ', '')
    const { data: { user }, error: authError } = await supabaseClient.auth.getUser(jwt)
    if (authError || !user) return jsonResponse({ error: 'Unauthorized user' }, 401)

    const payload = await req.json()
    const base64 = String(payload?.base64 || '')
    if (!base64) return jsonResponse({ error: 'Falta el documento Word para convertir.' }, 400)

    const docxBytes = base64ToBytes(base64)
    if (!looksLikeDocx(docxBytes)) {
      return jsonResponse({ error: 'El archivo a convertir no es un Word válido.' }, 400)
    }

    const filename = String(payload?.filename || 'documento-generado.docx')
    const tokens = []
    const googleAccessToken = String(payload?.googleAccessToken || '').trim()
    if (googleAccessToken) tokens.push(googleAccessToken)

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )
    const gmailToken = await refreshGmailAccessToken(supabaseAdmin)
    if (gmailToken && !tokens.includes(gmailToken)) tokens.push(gmailToken)

    if (tokens.length === 0) {
      return jsonResponse({
        error: 'Conectá Google Drive con permiso para crear archivos y volvé a generar el PDF.',
      }, 400)
    }

    let lastError = 'No se pudo convertir el Word a PDF con Google Drive.'
    for (const token of tokens) {
      try {
        const pdfBytes = await convertDocxToPdfWithDrive(docxBytes, token, filename)
        return jsonResponse({
          success: true,
          mimeType: PDF_MIME,
          base64: bytesToBase64(pdfBytes),
        })
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
      }
    }

    return jsonResponse({
      error: `No se pudo convertir el documento a PDF. Conectá Google Drive otra vez para dar permiso de escritura. ${lastError}`,
    }, 400)
  } catch (error) {
    console.error('DOCX PDF Proxy Error:', error)
    return jsonResponse({ error: error.message }, 500)
  }
})
