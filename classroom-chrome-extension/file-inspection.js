export const MAX_JAVA_BYTES = 100 * 1024
export const PROVENANCE_NOTICE = 'Locally selected file — Classroom submission origin not automatically verified.'

const JAVA_MIME_TYPES = new Set(['text/plain', 'text/x-java', 'text/x-java-source', 'text/java', 'application/octet-stream'])

export async function inspectJavaFiles(files) {
  if (!files || files.length !== 1) throw new Error('Choose exactly one Java file.')
  const file = files[0]
  if (!file || typeof file.name !== 'string' || !/^[^\\/]+\.java$/i.test(file.name)) {
    throw new Error('Choose one .java file.')
  }
  if (file.type && !JAVA_MIME_TYPES.has(file.type)) {
    throw new Error('Choose a Java source file, not another file type.')
  }
  if (!Number.isInteger(file.size) || file.size < 1) throw new Error('The Java file is empty or invalid.')
  if (file.size > MAX_JAVA_BYTES) throw new Error('The Java file must be 100 KiB or smaller.')

  let bytes
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch {
    throw new Error('Could not read the selected file. Choose it again.')
  }
  if (bytes.byteLength !== file.size || bytes.byteLength < 1 || bytes.byteLength > MAX_JAVA_BYTES) {
    throw new Error('The Java file size changed. Choose it again.')
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    throw new Error('Remove the UTF-8 byte order mark before choosing this Java file.')
  }

  let source
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('The Java file must contain valid UTF-8 text.')
  }
  if (!source.trim() || source.includes('\0')) throw new Error('The Java file must contain nonempty source text.')

  let digest
  try {
    digest = await crypto.subtle.digest('SHA-256', bytes)
  } catch {
    throw new Error('Could not calculate the file hash. Choose it again.')
  }
  const sha256 = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return { name: file.name, size: bytes.byteLength, sha256, source, bytes }
}

export function renderSelection(result, elements) {
  elements.filename.textContent = result.name
  elements.size.textContent = `${result.size} bytes`
  elements.sha256.textContent = result.sha256
  elements.source.textContent = result.source
  elements.provenance.textContent = PROVENANCE_NOTICE
}
