import { MAX_JAVA_BYTES } from './file-inspection.js'

export const PROJECT_PROVENANCE_NOTICE = 'Locally selected project folder — Classroom submission origin not automatically verified.'

export const MAX_PROJECT_FILES = 32
export const MAX_PROJECT_BYTES = 512 * 1024
const validName = /^[A-Za-z_$][A-Za-z0-9_$]*\.java$/
const validDirectory = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const javaMimeTypes = new Set(['text/plain', 'text/x-java', 'text/x-java-source', 'text/java', 'application/octet-stream'])

async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export function validateRelativePath(value) {
  if (typeof value !== 'string' || value !== value.normalize('NFC') ||
    new TextEncoder().encode(value).length > 240 || value.startsWith('/') || value.includes('\\') ||
    /^[A-Za-z]:/.test(value) || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('A Java source path is unsafe or too long.')
  const parts = value.split('/')
  if (parts.length > 8 || parts.some(part => !part || part === '.' || part === '..' || part.startsWith('.')) ||
    !validName.test(parts.at(-1)) || parts.slice(0, -1).some(part => !validDirectory.test(part))) {
    throw new Error('Use Java source paths with at most eight safe components.')
  }
}

export async function inspectProjectFolder(files) {
  if (!files?.length) throw new Error('Choose a Java project folder.')
  const entries = [...files]
  if (entries.length > 512) throw new Error('This folder has too many files to inspect safely.')
  const paths = entries.map(file => file.webkitRelativePath)
  if (paths.some(value => typeof value !== 'string' || !value.includes('/'))) throw new Error('Choose a folder using the project folder picker.')
  const folder = paths[0].split('/')[0]
  if (!folder || folder.startsWith('.') || paths.some(value => value.split('/')[0] !== folder)) throw new Error('Choose one visible project folder.')
  const chosen = entries.map((file, index) => ({ file, path: paths[index].slice(folder.length + 1) }))
  const sources = chosen.filter(entry => entry.path.toLowerCase().endsWith('.java'))
  const ignoredCount = chosen.length - sources.length
  if (!sources.length) throw new Error('This folder has no Java source files.')
  if (sources.length > MAX_PROJECT_FILES) throw new Error('Choose a project with at most 32 Java files.')
  const seen = new Set()
  let totalBytes = 0
  const inspected = []
  for (const entry of sources) {
    validateRelativePath(entry.path)
    if (entry.file.type && !javaMimeTypes.has(entry.file.type)) throw new Error('A selected .java file is not Java source text.')
    const collision = entry.path.toLowerCase()
    if (seen.has(collision)) throw new Error('The project has duplicate Java source paths.')
    seen.add(collision)
    if (!Number.isInteger(entry.file.size) || entry.file.size < 1 || entry.file.size > MAX_JAVA_BYTES) {
      throw new Error('Each Java file must be nonempty and at most 100 KiB.')
    }
    totalBytes += entry.file.size
    if (totalBytes > MAX_PROJECT_BYTES) throw new Error('Java source in the project must total at most 512 KiB.')
    const bytes = new Uint8Array(await entry.file.arrayBuffer())
    if (bytes.length !== entry.file.size) throw new Error('A Java file changed while being read. Choose the project again.')
    if (bytes.some(byte => (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127)) {
      throw new Error('A selected .java file contains unsupported binary content.')
    }
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) throw new Error('Remove the UTF-8 byte order mark from Java files.')
    let source
    try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
    catch { throw new Error('Every Java file must contain valid UTF-8 text.') }
    if (!source.trim() || source.includes('\0')) throw new Error('Java files must contain nonempty source text.')
    inspected.push({ relativePath: entry.path, bytes, source, sha256: await sha256(bytes), size: bytes.length })
  }
  inspected.sort((a, b) => a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0)
  const manifest = inspected.map(file => `${file.relativePath}\0${file.size}\0${file.sha256}\n`).join('')
  return { kind: 'project', folder, files: inspected, fileCount: inspected.length, totalBytes,
    ignoredCount, manifestSha256: await sha256(new TextEncoder().encode(manifest)) }
}

export function renderProjectSelection(selection, elements) {
  elements.filename.textContent = selection.folder
  elements.size.textContent = `${selection.totalBytes} bytes in ${selection.fileCount} Java files`
  elements.sha256.textContent = selection.manifestSha256
  elements.source.textContent = selection.files.map(file => file.relativePath).join('\n')
  elements.provenance.textContent = PROJECT_PROVENANCE_NOTICE
  elements.excluded.textContent = selection.ignoredCount ? `${selection.ignoredCount} non-Java file(s) excluded. Project resources and external dependencies are not included.` :
    'Only Java source files are included. Project resources and external dependencies are not included.'
}
