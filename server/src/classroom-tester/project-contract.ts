import { createHash } from 'node:crypto'
import { TextDecoder } from 'node:util'
import { z } from 'zod'
import { MAX_SOURCE_BYTES, MAX_STDIN_BYTES, TesterInputError } from './contract.js'

export const MAX_PROJECT_FILES = 32
export const MAX_PROJECT_BYTES = 512 * 1024
export const MAX_PROJECT_REQUEST_BYTES = 768 * 1024
export const MAX_PROJECT_PATH_BYTES = 240
export const MAX_PROJECT_DEPTH = 8

const javaName = /^[A-Za-z_$][A-Za-z0-9_$]*\.java$/
const segment = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const mainName = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/
const base64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

const fileSchema = z.strictObject({
  relativePath: z.string().min(6).max(MAX_PROJECT_PATH_BYTES),
  sourceBase64: z.string().min(4).max(136_536).regex(base64),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
})
const projectSchema = z.strictObject({
  files: z.array(fileSchema).min(1).max(MAX_PROJECT_FILES),
  manifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  mainClass: z.string().min(1).max(240).regex(mainName),
  stdin: z.string().optional().default(''),
})

export interface ProjectSource { relativePath: string; source: string; sha256: string; size: number }
export interface ProjectRequest { files: ProjectSource[]; manifestSha256: string; mainClass: string; stdin: string }

export function validateProjectPath(value: string): void {
  if (Buffer.byteLength(value, 'utf8') > MAX_PROJECT_PATH_BYTES || value.includes('\\') || value.startsWith('/') ||
      /^[A-Za-z]:/.test(value) || [...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) || value !== value.normalize('NFC')) {
    throw new TesterInputError('INVALID_PROJECT_PATH', 'A Java source path is unsafe or too long.')
  }
  const parts = value.split('/')
  if (parts.length > MAX_PROJECT_DEPTH || parts.some(part => !part || part === '.' || part === '..' || part.startsWith('.')) ||
      !javaName.test(parts.at(-1) ?? '') || parts.slice(0, -1).some(part => !segment.test(part))) {
    throw new TesterInputError('INVALID_PROJECT_PATH', 'Use relative Java source paths with at most eight safe components.')
  }
}

export function manifestHash(files: readonly { relativePath: string; sha256: string; size: number }[]): string {
  const ordered = [...files].sort((a, b) => a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0)
  const hash = createHash('sha256')
  for (const file of ordered) hash.update(`${file.relativePath}\0${file.size}\0${file.sha256}\n`, 'utf8')
  return hash.digest('hex')
}

export function parseProjectRequest(value: unknown): ProjectRequest {
  const parsed = projectSchema.safeParse(value)
  if (!parsed.success) throw new TesterInputError('INVALID_REQUEST', 'Check the project files, Main class, and optional input, then try again.')
  const { files, manifestSha256, mainClass, stdin } = parsed.data
  if (Buffer.byteLength(stdin, 'utf8') > MAX_STDIN_BYTES) throw new TesterInputError('STDIN_TOO_LARGE', 'Input must be 20,000 UTF-8 bytes or smaller.')
  const seen = new Set<string>()
  let total = 0
  const sources: ProjectSource[] = files.map(file => {
    validateProjectPath(file.relativePath)
    const collision = file.relativePath.toLowerCase()
    if (seen.has(collision)) throw new TesterInputError('DUPLICATE_PROJECT_PATH', 'The project has duplicate Java source paths.')
    seen.add(collision)
    const bytes = Buffer.from(file.sourceBase64, 'base64')
    if (bytes.length < 1 || bytes.length > MAX_SOURCE_BYTES) throw new TesterInputError('SOURCE_TOO_LARGE', 'Each Java file must be nonempty and at most 100 KiB.')
    total += bytes.length
    if (total > MAX_PROJECT_BYTES) throw new TesterInputError('PROJECT_TOO_LARGE', 'Java source in the project must total at most 512 KiB.')
    if (bytes.toString('base64') !== file.sourceBase64 || bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) {
      throw new TesterInputError('INVALID_SOURCE', 'A Java file has unsupported encoding.')
    }
    if (bytes.some(byte => (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127)) {
      throw new TesterInputError('INVALID_SOURCE', 'A Java file contains unsupported binary content.')
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (sha256 !== file.sha256) throw new TesterInputError('SOURCE_HASH_MISMATCH', 'A selected Java file changed. Choose the project again.')
    let source: string
    try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
    catch { throw new TesterInputError('INVALID_SOURCE', 'Every Java file must contain valid UTF-8 text.') }
    if (!source.trim() || source.includes('\0')) throw new TesterInputError('INVALID_SOURCE', 'Java files must contain nonempty source text.')
    return { relativePath: file.relativePath, source, sha256, size: bytes.length }
  })
  if (manifestHash(sources) !== manifestSha256) throw new TesterInputError('PROJECT_HASH_MISMATCH', 'The selected project changed. Choose it again before running.')
  return { files: sources, manifestSha256, mainClass, stdin }
}
