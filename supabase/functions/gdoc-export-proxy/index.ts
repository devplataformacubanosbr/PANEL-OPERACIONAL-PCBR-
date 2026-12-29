import { serve } from "https://deno.land/std@0.177.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const DOC_ID_RE = /^[a-zA-Z0-9_-]{20,}$/;
const DOC_URL_RE = /^https:\/\/docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]+)(?:\/.*)?$/;
const DRIVE_URL_RE = /^https:\/\/drive\.google\.com\/(?:file\/d\/|open\?id=)([a-zA-Z0-9_-]+)(?:[/?#].*)?$/;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function parseDocId(payload: { url?: string; docId?: string }) {
  const direct = String(payload.docId || '').trim();
  if (DOC_ID_RE.test(direct)) return direct;

  const rawUrl = String(payload.url || '').trim();
  const docMatch = rawUrl.match(DOC_URL_RE);
  if (docMatch && DOC_ID_RE.test(docMatch[1])) return docMatch[1];
  const driveMatch = rawUrl.match(DRIVE_URL_RE);
  if (driveMatch && DOC_ID_RE.test(driveMatch[1])) return driveMatch[1];
  return null;
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function looksLikeDocx(bytes: Uint8Array, contentType: string) {
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) return true;
  return contentType.includes('officedocument') || contentType.includes('zip');
}

async function fetchDocx(url: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, { redirect: 'follow', headers });
  const contentType = res.headers.get('content-type') || '';
  const buffer = new Uint8Array(await res.arrayBuffer());
  return { ok: res.ok, status: res.status, contentType, buffer };
}

async function exportPublicDocx(docId: string) {
  const urls = [
    `https://docs.google.com/document/d/${docId}/export?format=docx`,
    `https://docs.google.com/feeds/download/documents/export/Export?id=${docId}&exportFormat=docx`,
  ];
  for (const url of urls) {
    const result = await fetchDocx(url);
    if (result.ok && looksLikeDocx(result.buffer, result.contentType) && !result.contentType.includes('text/html')) {
      return result.buffer;
    }
  }
  return null;
}

async function exportDriveDocx(docId: string, accessToken: string) {
  const result = await fetchDocx(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}/export?mimeType=${encodeURIComponent(DOCX_MIME)}`,
    { Authorization: `Bearer ${accessToken}` },
  );
  if (result.ok && looksLikeDocx(result.buffer, result.contentType)) return result.buffer;
  return null;
}

async function refreshGmailAccessToken(supabaseAdmin: ReturnType<typeof createClient>) {
  const { data: integracion } = await supabaseAdmin
    .from('integraciones_email')
    .select('refresh_token, access_token')
    .eq('activo', true)
    .maybeSingle();

  if (!integracion?.refresh_token) return integracion?.access_token || null;

  const clientId = Deno.env.get('GMAIL_CLIENT_ID');
  const clientSecret = Deno.env.get('GMAIL_CLIENT_SECRET');
  if (!clientId || !clientSecret) return integracion.access_token || null;

  const refreshResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: integracion.refresh_token,
      grant_type: 'refresh_token',
    }),
  });
  if (!refreshResponse.ok) return integracion.access_token || null;
  const refreshData = await refreshResponse.json();
  return refreshData.access_token || integracion.access_token || null;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return jsonResponse({ error: 'Unauthorized' }, 401);

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
    );
    const jwt = authHeader.replace('Bearer ', '');
    const { data: { user }, error: authError } = await supabaseClient.auth.getUser(jwt);
    if (authError || !user) return jsonResponse({ error: 'Unauthorized user' }, 401);

    const payload = await req.json();
    const docId = parseDocId(payload || {});
    if (!docId) {
      return jsonResponse({ error: 'Link de Google Docs inválido. Pegá un enlace de docs.google.com/document/d/...' }, 400);
    }

    const googleAccessToken = String(payload.googleAccessToken || '').trim();
    let bytes = googleAccessToken ? await exportDriveDocx(docId, googleAccessToken) : null;

    if (!bytes) bytes = await exportPublicDocx(docId);

    if (!bytes) {
      const supabaseAdmin = createClient(
        Deno.env.get('SUPABASE_URL') ?? '',
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      );
      const gmailToken = await refreshGmailAccessToken(supabaseAdmin);
      if (gmailToken) bytes = await exportDriveDocx(docId, gmailToken);
    }

    if (!bytes) {
      return jsonResponse({
        error: 'No se pudo leer el Google Doc. Compartilo con "Cualquier persona con el enlace puede ver", conectá Google con permiso de Drive, o descargalo como Word (.docx) y subí ese archivo.',
      }, 400);
    }

    return jsonResponse({
      success: true,
      filename: `${docId}.docx`,
      mimeType: DOCX_MIME,
      base64: bytesToBase64(bytes),
    });
  } catch (error) {
    console.error('Google Doc Export Proxy Error:', error);
    return jsonResponse({ error: error.message }, 500);
  }
});
