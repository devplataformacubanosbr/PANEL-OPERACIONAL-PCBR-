import { supabase } from '../supabaseClient'
import { extractFunctionErrorMessage } from './errorHandler'

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      resolve(result.includes(',') ? result.split(',')[1] : result)
    }
    reader.onerror = () => reject(reader.error || new Error('No se pudo leer el Word generado.'))
    reader.readAsDataURL(blob)
  })
}

function base64ToBlob(base64, mimeType) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mimeType })
}

async function blobLooksLikePdf(blob) {
  if (!blob || blob.size < 8) return false
  const header = new Uint8Array(await blob.slice(0, 4).arrayBuffer())
  return header[0] === 0x25 && header[1] === 0x50 && header[2] === 0x44 && header[3] === 0x46
}

async function convertWithAppServer(docxBlob) {
  const { data: { session } } = await supabase.auth.getSession()
  const headers = { 'Content-Type': DOCX_MIME }
  if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`

  const response = await fetch('/api/docx-to-pdf', {
    method: 'POST',
    headers,
    body: docxBlob,
  })
  if (!response.ok) return null
  const pdfBlob = await response.blob()
  if (!(await blobLooksLikePdf(pdfBlob))) return null
  return pdfBlob.type === 'application/pdf' ? pdfBlob : new Blob([pdfBlob], { type: 'application/pdf' })
}

async function convertWithGoogleDrive(docxBlob) {
  const googleAccessToken = typeof localStorage !== 'undefined'
    ? localStorage.getItem('google_provider_token')
    : null

  const { data, error } = await supabase.functions.invoke('docx-pdf-proxy', {
    body: {
      base64: await blobToBase64(docxBlob),
      filename: 'documento-generado.docx',
      googleAccessToken: googleAccessToken || undefined,
    },
  })

  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
  if (!data?.base64) throw new Error('Google Drive no devolvió el PDF.')
  return base64ToBlob(data.base64, 'application/pdf')
}

export async function convertDocxBlobToPdfBlob(docxBlob) {
  try {
    const serverPdf = await convertWithAppServer(docxBlob)
    if (serverPdf) return serverPdf
  } catch {
    // Si el VPS todavía no tiene el conversor, se intenta Google Drive.
  }

  return convertWithGoogleDrive(docxBlob)
}
