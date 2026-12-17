import { createHash } from 'node:crypto'
import { TextDecoder } from 'node:util'
import { z } from 'zod'

export const MAX_SOURCE_BYTES = 100 * 1024
export const MAX_STDIN_BYTES = 20_000
export const MAX_REQUEST_BYTES = 180 * 1024
export const MAX_RESULT_BYTES = 65_536

const requestSchema = z.strictObject({
  filename: z.string().min(6).max(85).regex(/^[A-Za-z_$][A-Za-z0-9_$]*\.java$/),
  sourceBase64: z.string().min(4).max(136_536).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  stdin: z.string().optional().default(''),
})

export class TesterInputError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

function maskJavaCommentsAndLiterals(source: string): string {
  let result = ''
  let state: 'code' | 'line' | 'block' | 'string' | 'character' | 'text' = 'code'
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    const next = source[i + 1]
    if (state === 'code') {
      if (char === '/' && next === '/') { state = 'line'; result += '  '; i++; continue }
      if (char === '/' && next === '*') { state = 'block'; result += '  '; i++; continue }
      if (source.slice(i, i + 3) === '"""') { state = 'text'; result += '   '; i += 2; continue }
      if (char === '"') { state = 'string'; result += ' '; continue }
      if (char === "'") { state = 'character'; result += ' '; continue }
      result += char
      continue
    }
    if (state === 'line' && char === '\n') { state = 'code'; result += '\n'; continue }
    if (state === 'block' && char === '*' && next === '/') { state = 'code'; result += '  '; i++; continue }
    if (state === 'text' && source.slice(i, i + 3) === '"""') { state = 'code'; result += '   '; i += 2; continue }
    if ((state === 'string' || state === 'character') && char === '\\') { result += '  '; i++; continue }
    if ((state === 'string' && char === '"') || (state === 'character' && char === "'")) { state = 'code'; result += ' '; continue }
    result += char === '\n' ? '\n' : ' '
  }
  return result
}

function validateSourceStructure(source: string, className: string): void {
  // Java processes Unicode escapes before tokenizing. Do not accept a structure
  // whose declarations this small single-file validator cannot inspect reliably.
  if (/\\u[0-9a-fA-F]{4}/.test(source)) throw new TesterInputError('UNSUPPORTED_JAVA_STRUCTURE', 'Java Unicode escapes are not supported in this single-file tester.')
  const masked = maskJavaCommentsAndLiterals(source)
  if (/\b(?:package|module)\b/.test(masked)) throw new TesterInputError('UNSUPPORTED_JAVA_STRUCTURE', 'Package and module declarations are not supported. Select one standalone Java class.')
  const tokens = masked.match(/[A-Za-z_$][A-Za-z0-9_$]*|[{}]/g) ?? []
  let depth = 0
  const classes: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === '{') { depth++; continue }
    if (token === '}') { depth--; continue }
    if (depth !== 0) continue
    if (['interface', 'enum', 'record'].includes(token!)) throw new TesterInputError('UNSUPPORTED_JAVA_STRUCTURE', 'Select one standalone Java class.')
    if (token === 'class') classes.push(tokens[i + 1] ?? '')
  }
  if (depth !== 0 || classes.length !== 1 || classes[0] !== className) {
    throw new TesterInputError('UNSUPPORTED_JAVA_STRUCTURE', 'The file must contain one top-level class matching its .java filename.')
  }
}

export interface TesterRequest { filename: string; source: string; sha256: string; stdin: string; entryClassName: string }

export function parseTesterRequest(value: unknown): TesterRequest {
  const parsed = requestSchema.safeParse(value)
  if (!parsed.success) throw new TesterInputError('INVALID_REQUEST', 'Check the Java file, SHA-256, and optional input, then try again.')
  const { filename, sourceBase64, sha256, stdin } = parsed.data
  if (Buffer.byteLength(stdin, 'utf8') > MAX_STDIN_BYTES) throw new TesterInputError('STDIN_TOO_LARGE', 'Input must be 20,000 UTF-8 bytes or smaller.')
  const bytes = Buffer.from(sourceBase64, 'base64')
  if (bytes.length < 1 || bytes.length > MAX_SOURCE_BYTES) throw new TesterInputError('SOURCE_TOO_LARGE', 'The Java file must be nonempty and no larger than 100 KiB.')
  if (bytes.toString('base64') !== sourceBase64) throw new TesterInputError('INVALID_REQUEST', 'The Java file encoding is invalid. Choose the file again.')
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) throw new TesterInputError('INVALID_SOURCE', 'Remove the UTF-8 byte order mark and choose the file again.')
  const actualHash = createHash('sha256').update(bytes).digest('hex')
  if (actualHash !== sha256) throw new TesterInputError('SOURCE_HASH_MISMATCH', 'The selected Java file changed. Choose it again before running.')
  let source: string
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new TesterInputError('INVALID_SOURCE', 'The Java file must contain valid UTF-8 text.') }
  if (!source.trim() || source.includes('\0')) throw new TesterInputError('INVALID_SOURCE', 'The Java file must contain nonempty source text.')
  const entryClassName = filename.slice(0, -5)
  validateSourceStructure(source, entryClassName)
  return { filename, source, sha256, stdin, entryClassName }
}
