export const MAX_JAVA_BYTES = 100 * 1024
export const PROVENANCE_NOTICE = 'Locally selected file — Classroom submission origin not automatically verified.'

export async function inspectJavaFiles(files) {
  if (!files || files.length !== 1) throw new Error('Choose exactly one Java file.')
  const selected = files[0]
  if (!selected || typeof selected.name !== 'string' || !/^[^\\/]+\.java$/i.test(selected.name)) throw new Error('Choose one .java file.')
  if (selected.type && !['text/plain', 'text/x-java', 'text/x-java-source', 'text/java', 'application/octet-stream'].includes(selected.type)) throw new Error('Choose a Java source file, not another file type.')
  if (!Number.isInteger(selected.size) || selected.size < 1) throw new Error('The Java file is empty or invalid.')
  if (selected.size > MAX_JAVA_BYTES) throw new Error('The Java file must be 100 KiB or smaller.')
  const bytes = new Uint8Array(await selected.arrayBuffer())
  if (bytes.byteLength !== selected.size || bytes.byteLength < 1 || bytes.byteLength > MAX_JAVA_BYTES) throw new Error('The Java file size changed. Choose it again.')
  let source
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Error('The Java file must contain valid UTF-8 text.') }
  if (!source.trim() || source.includes('\0')) throw new Error('The Java file must contain nonempty source text.')
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return { name: selected.name, size: bytes.byteLength, sha256: [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join(''), source }
}

export function renderSelection(result, elements) {
  elements.filename.textContent = result.name
  elements.size.textContent = `${result.size} bytes`
  elements.hash.textContent = result.sha256
  elements.source.textContent = result.source
  elements.provenance.textContent = PROVENANCE_NOTICE
}
