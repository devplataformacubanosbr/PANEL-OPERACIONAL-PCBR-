import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

function runCommand(command, args, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true })
    let stderr = ''
    let stdout = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`${command} tardó demasiado en convertir el documento.`))
    }, timeoutMs)

    child.stdout.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error((stderr || stdout).trim() || `${command} terminó con código ${code}`))
    })
  })
}

async function commandExists(command) {
  try {
    await runCommand(process.platform === 'win32' ? 'where' : 'which', [command], 8000)
    return true
  } catch {
    return false
  }
}

async function fileExists(path) {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}

async function convertWithLibreOffice(docxPath, workDir) {
  const soffice = (await commandExists('soffice'))
    ? 'soffice'
    : (await commandExists('libreoffice'))
      ? 'libreoffice'
      : null
  if (!soffice) return false

  const profileDir = join(workDir, 'lo-profile').replace(/\\/g, '/')
  await runCommand(soffice, [
    '--headless',
    '--norestore',
    '--nolockcheck',
    `-env:UserInstallation=file://${profileDir}`,
    '--convert-to',
    'pdf:writer_pdf_Export',
    '--outdir',
    workDir,
    docxPath,
  ])
  return true
}

async function convertWithWord(docxPath, pdfPath) {
  if (process.platform !== 'win32') return false
  const scriptPath = fileURLToPath(new URL('../scripts/docxToPdfWord.ps1', import.meta.url))
  if (!(await fileExists(scriptPath))) return false
  const wordPath = 'C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE'
  if (!(await fileExists(wordPath))) return false

  await runCommand('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    scriptPath,
    '-DocxPath',
    docxPath,
    '-PdfPath',
    pdfPath,
  ])
  return true
}

export async function convertDocxFileToPdf(docxPath, pdfPath, workDir) {
  if (await convertWithLibreOffice(docxPath, workDir)) {
    if (await fileExists(pdfPath)) return
    throw new Error('LibreOffice no generó el PDF.')
  }
  if (await convertWithWord(docxPath, pdfPath)) {
    if (await fileExists(pdfPath)) return
    throw new Error('Word no generó el PDF.')
  }
  throw new Error('No hay LibreOffice ni Word disponibles para convertir el documento a PDF.')
}
