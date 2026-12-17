import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { inspectJavaFiles, MAX_JAVA_BYTES, PROVENANCE_NOTICE, renderSelection } from './file-inspection.js'

if (!globalThis.crypto) globalThis.crypto = webcrypto
const file = (name, content) => {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  return { name, size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }
}

test('valid Main.java produces exact source, bytes and SHA-256', async () => {
  const result = await inspectJavaFiles([file('Main.java', 'class Main {}\n')])
  assert.equal(result.name, 'Main.java')
  assert.equal(result.size, 14)
  assert.equal(result.source, 'class Main {}\n')
  assert.match(result.sha256, /^[a-f0-9]{64}$/)
  assert.equal(result.sha256, '120b3a6597dbb526195b51ab28ea69b6486258e8317fe2695fc8263b1d1b932f')
})

test('rejects missing, multiple, invalid extension, empty and oversized files', async () => {
  await assert.rejects(inspectJavaFiles([]), /exactly one/)
  await assert.rejects(inspectJavaFiles([file('A.java', 'a'), file('B.java', 'b')]), /exactly one/)
  await assert.rejects(inspectJavaFiles([file('Main.zip', 'a')]), /\.java/)
  await assert.rejects(inspectJavaFiles([{ ...file('Main.java', '<html></html>'), type: 'text/html' }]), /another file type/)
  await assert.rejects(inspectJavaFiles([file('Main.java', '')]), /empty/)
  await assert.rejects(inspectJavaFiles([file('Main.java', new Uint8Array(MAX_JAVA_BYTES + 1))]), /100 KiB/)
})

test('rejects invalid UTF-8 and empty or NUL source', async () => {
  await assert.rejects(inspectJavaFiles([file('Main.java', Uint8Array.of(0xc3, 0x28))]), /UTF-8/)
  await assert.rejects(inspectJavaFiles([file('Main.java', '   ')]), /nonempty/)
  await assert.rejects(inspectJavaFiles([file('Main.java', 'class Main {}\0')]), /nonempty/)
})

test('renders source as text, not HTML, with provenance warning', async () => {
  const source = '<script>alert(1)</script>'
  const nodes = Object.fromEntries(['filename', 'size', 'hash', 'source', 'provenance'].map(key => [key, { textContent: '', innerHTML: 'untouched' }]))
  renderSelection(await inspectJavaFiles([file('Main.java', source)]), nodes)
  assert.equal(nodes.source.textContent, source)
  assert.equal(nodes.source.innerHTML, 'untouched')
  assert.equal(nodes.provenance.textContent, PROVENANCE_NOTICE)
})
