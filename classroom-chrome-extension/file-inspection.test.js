import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { inspectJavaFiles, MAX_JAVA_BYTES, PROVENANCE_NOTICE, renderSelection } from './file-inspection.js'

if (!globalThis.crypto) globalThis.crypto = webcrypto

function file(name, content, type = '') {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  return {
    name, type, size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  }
}

test('valid Java file retains exact decoded source, byte size and SHA-256 of selected bytes', async () => {
  const source = 'class Main {\n  public static void main(String[] args) {}\n}\n'
  const selected = file('Main.java', source)
  const result = await inspectJavaFiles([selected])
  const expectedHash = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(source))).toString('hex')
  assert.deepEqual(result, { name: 'Main.java', size: selected.size, sha256: expectedHash, source, bytes: new TextEncoder().encode(source) })
})

test('uppercase Java extension is accepted; non-Java extension and unsupported type are rejected', async () => {
  assert.equal((await inspectJavaFiles([file('Main.JAVA', 'class Main {}')])).name, 'Main.JAVA')
  await assert.rejects(inspectJavaFiles([file('Main.txt', 'class Main {}')]), /\.java file/)
  await assert.rejects(inspectJavaFiles([file('Main.java', '<html></html>', 'text/html')]), /another file type/)
})

test('requires exactly one nonempty Java file no larger than 100 KiB', async () => {
  await assert.rejects(inspectJavaFiles([]), /exactly one/)
  await assert.rejects(inspectJavaFiles([file('A.java', 'a'), file('B.java', 'b')]), /exactly one/)
  await assert.rejects(inspectJavaFiles([file('Main.java', '')]), /empty/)
  assert.equal((await inspectJavaFiles([file('Main.java', 'x'.repeat(MAX_JAVA_BYTES))])).size, MAX_JAVA_BYTES)
  await assert.rejects(inspectJavaFiles([file('Main.java', 'x'.repeat(MAX_JAVA_BYTES + 1))]), /100 KiB/)
})

test('rejects invalid UTF-8, whitespace-only text, NUL, and changed bytes', async () => {
  await assert.rejects(inspectJavaFiles([file('Main.java', Uint8Array.of(0xc3, 0x28))]), /UTF-8/)
  await assert.rejects(inspectJavaFiles([file('Main.java', Uint8Array.of(0xef, 0xbb, 0xbf, 0x61))]), /byte order mark/)
  await assert.rejects(inspectJavaFiles([file('Main.java', ' \n ')]), /nonempty/)
  await assert.rejects(inspectJavaFiles([file('Main.java', 'class Main {}\0')]), /nonempty/)
  const changed = file('Main.java', 'a')
  changed.arrayBuffer = async () => new TextEncoder().encode('ab').buffer
  await assert.rejects(inspectJavaFiles([changed]), /size changed/)
})

test('renders source only as text and states that Classroom origin is unverified', async () => {
  const nodes = Object.fromEntries(['filename', 'size', 'sha256', 'source', 'provenance'].map((key) => [key, { textContent: '', innerHTML: 'untouched' }]))
  renderSelection(await inspectJavaFiles([file('Main.java', '<script>alert(1)</script>')]), nodes)
  assert.equal(nodes.source.textContent, '<script>alert(1)</script>')
  assert.equal(nodes.source.innerHTML, 'untouched')
  assert.equal(nodes.provenance.textContent, PROVENANCE_NOTICE)
})
