import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function convertDocxWithWord(docxPath, pdfPath) {
  const scriptPath = fileURLToPath(new URL('./scripts/docxToPdfWord.ps1', import.meta.url))
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-DocxPath', docxPath,
      '-PdfPath', pdfPath,
    ], { windowsHide: true })

    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(stderr.trim() || `Word terminó con código ${code}`))
    })
  })
}

function localDocxPdfPlugin() {
  return {
    name: 'local-docx-pdf',
    configureServer(server) {
      server.middlewares.use('/api/docx-to-pdf', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.end('Method Not Allowed')
          return
        }
        if (process.platform !== 'win32') {
          res.statusCode = 501
          res.end('Word conversion is only available on Windows.')
          return
        }

        const workDir = await mkdtemp(join(tmpdir(), 'docx-pdf-'))
        const docxPath = join(workDir, 'input.docx')
        const pdfPath = join(workDir, 'output.pdf')

        try {
          const body = await readRequestBody(req)
          if (!body.length) {
            res.statusCode = 400
            res.end('Empty body')
            return
          }
          await writeFile(docxPath, body)
          await convertDocxWithWord(docxPath, pdfPath)
          const pdf = await readFile(pdfPath)
          res.statusCode = 200
          res.setHeader('Content-Type', 'application/pdf')
          res.end(pdf)
        } catch (err) {
          res.statusCode = 500
          res.end(err instanceof Error ? err.message : 'Word conversion failed')
        } finally {
          await rm(workDir, { recursive: true, force: true }).catch(() => {})
        }
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), localDocxPdfPlugin()],
  oxc: {
    drop: process.env.NODE_ENV === 'production' ? ['console', 'debugger'] : [],
  },
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('@supabase/')) return 'vendor-supabase'
          if (id.includes('recharts') || id.includes('d3-')) return 'vendor-charts'
          if (id.includes('@xyflow/')) return 'vendor-flow'
          if (id.includes('pdf-lib')) return 'vendor-pdflib'
          if (id.includes('docxtemplater') || id.includes('pizzip') || id.includes('docx-preview')) return 'vendor-docx'
          if (id.includes('lucide-react')) return 'vendor-icons'
          return undefined
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
      '@features': fileURLToPath(new URL('./src/features', import.meta.url)),
    },
  },
})

