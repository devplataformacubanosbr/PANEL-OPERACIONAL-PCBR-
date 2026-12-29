import { createReadStream, existsSync, statSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { convertDocxFileToPdf } from './convertDocxToPdf.mjs'

const PORT = Number(process.env.PORT || 80)
const DIST_DIR = resolve(process.env.DIST_DIR || fileURLToPath(new URL('../dist', import.meta.url)))
const MAX_BODY_BYTES = 20 * 1024 * 1024

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}

let conversionQueue = Promise.resolve()

function enqueueConversion(task) {
  const run = conversionQueue.then(task, task)
  conversionQueue = run.then(() => undefined, () => undefined)
  return run
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...headers,
  })
  res.end(body)
}

function looksLikeDocx(buffer) {
  return buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b
}

function looksLikePdf(buffer) {
  return buffer.length >= 5 && buffer.subarray(0, 4).toString() === '%PDF'
}

function readBody(req, limit) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('El documento es demasiado grande.'), { statusCode: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function verifySupabaseUser(req) {
  const header = String(req.headers.authorization || '')
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  if (!token) return false

  const supabaseUrl = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/$/, '')
  const supabaseAnonKey = String(process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '')
  if (!supabaseUrl || !supabaseAnonKey) return false

  const response = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: supabaseAnonKey,
    },
  })
  return response.ok
}

async function handleDocxToPdf(req, res) {
  if (req.method !== 'POST') {
    send(res, 405, 'Method Not Allowed')
    return
  }

  try {
    const authorized = await verifySupabaseUser(req)
    if (!authorized) {
      send(res, 401, 'Unauthorized')
      return
    }

    const body = await readBody(req, MAX_BODY_BYTES)
    if (!body.length || !looksLikeDocx(body)) {
      send(res, 400, 'El archivo a convertir no es un Word válido.')
      return
    }

    const pdf = await enqueueConversion(async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'docx-pdf-'))
      const docxPath = join(workDir, 'input.docx')
      const pdfPath = join(workDir, 'input.pdf')
      try {
        await writeFile(docxPath, body)
        await convertDocxFileToPdf(docxPath, pdfPath, workDir)
        return await readFile(pdfPath)
      } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => {})
      }
    })

    if (!looksLikePdf(pdf)) {
      send(res, 500, 'La conversión no devolvió un PDF válido.')
      return
    }

    send(res, 200, pdf, {
      'Content-Type': 'application/pdf',
      'Cache-Control': 'no-store',
    })
  } catch (err) {
    const status = err?.statusCode || 500
    send(res, status, err instanceof Error ? err.message : 'No se pudo convertir el Word a PDF.')
  }
}

function safeDistPath(urlPath) {
  const decoded = decodeURIComponent((urlPath || '/').split('?')[0])
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
  const resolved = resolve(DIST_DIR, normalize(relative))
  const root = DIST_DIR.endsWith(sep) ? DIST_DIR : DIST_DIR + sep
  if (resolved !== DIST_DIR && !resolved.startsWith(root)) return null
  return resolved
}

function serveStatic(req, res) {
  const filePath = safeDistPath(req.url)
  const indexPath = join(DIST_DIR, 'index.html')
  const target = filePath && existsSync(filePath) && statSync(filePath).isFile()
    ? filePath
    : indexPath

  if (!existsSync(target)) {
    send(res, 404, 'Not Found')
    return
  }

  const ext = extname(target).toLowerCase()
  const headers = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
  }
  if (target === indexPath || ext === '.html') {
    headers['Cache-Control'] = 'no-cache'
  } else if (['.js', '.css', '.mjs', '.png', '.jpg', '.jpeg', '.gif', '.ico', '.svg', '.woff2'].includes(ext)) {
    headers['Cache-Control'] = 'public, max-age=31536000, immutable'
  }

  res.writeHead(200, {
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...headers,
  })
  createReadStream(target).pipe(res)
}

const server = createServer(async (req, res) => {
  const url = req.url || '/'
  if (url === '/health' || url === '/healthz') {
    send(res, 200, 'ok', { 'Content-Type': 'text/plain; charset=utf-8' })
    return
  }
  if (url.split('?')[0] === '/api/docx-to-pdf') {
    await handleDocxToPdf(req, res)
    return
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, 'Method Not Allowed')
    return
  }
  serveStatic(req, res)
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Dashboard operacional escuchando en ${PORT}`)
})
