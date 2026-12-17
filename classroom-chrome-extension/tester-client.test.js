import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { inspectJavaFiles } from './file-inspection.js'
import { inspectProjectFolder } from './project-inspection.js'
import { buildTesterRequest, guiSessionStatus, openGuiViewer, renderTesterResult, runGuiProjectTester, runProjectTester,
  runTester, stopGuiSession, testerOrigin, validateGuiViewerUrl } from './tester-client.js'

if (!globalThis.crypto) globalThis.crypto = webcrypto

async function selection() {
  const bytes = new TextEncoder().encode('public class Main { public static void main(String[] args) {} }')
  return inspectJavaFiles([{ name: 'Main.java', size: bytes.length, type: 'text/plain', arrayBuffer: async () => bytes.buffer }])
}

test('request uses the same bytes and SHA-256 as the read-only preview', async () => {
  const selected = await selection()
  const request = buildTesterRequest(selected, '8 5\n')
  assert.deepEqual(Buffer.from(request.sourceBase64, 'base64'), Buffer.from(selected.bytes))
  assert.equal(request.sha256, selected.sha256)
  assert.equal(request.stdin, '8 5\n')
})

test('only loopback HTTP or HTTPS tester origins are accepted', () => {
  assert.equal(testerOrigin('http://127.0.0.1:4317'), 'http://127.0.0.1:4317')
  assert.equal(testerOrigin('https://tester.example.test'), 'https://tester.example.test')
  for (const value of ['http://example.com', 'http://localhost:4317', 'https://a.example/path', 'https://user:pass@example.test']) {
    assert.throws(() => testerOrigin(value))
  }
})

test('oversized stdin and response hash mismatch fail safely', async () => {
  const selected = await selection()
  assert.throws(() => buildTesterRequest(selected, '😀'.repeat(6000)), /20,000/)
  await assert.rejects(runTester({ origin: 'http://127.0.0.1:4317', token: 'x'.repeat(32), selection: selected, stdin: '',
    fetcher: async () => ({ ok: true, json: async () => ({ filename: selected.name, sha256: '0'.repeat(64) }) }) }), /does not match/)
})

test('structured result renders only through textContent', () => {
  const elements = Object.fromEntries(['compileStatus', 'compilerDiagnostics', 'runtimeStatus', 'stdout', 'stderr'].map(key => [key, { textContent: '', innerHTML: 'untouched' }]))
  renderTesterResult({ compileStatus: 'SUCCESS', compilerDiagnostics: '', runtimeStatus: 'ERROR', stdout: '', stderr: '<script>bad</script>' }, elements)
  assert.equal(elements.stderr.textContent, '<script>bad</script>')
  assert.equal(elements.stderr.innerHTML, 'untouched')
  assert.equal(elements.compilerDiagnostics.textContent, 'No compiler diagnostics.')
})

test('project response must match the displayed manifest and explicit Main class', async () => {
  const bytes = new TextEncoder().encode('class Main {}')
  const selected = await inspectProjectFolder([{ name: 'Main.java', webkitRelativePath: 'P/Main.java', size: bytes.length,
    arrayBuffer: async () => bytes.buffer }])
  await assert.rejects(runProjectTester({ origin: 'http://127.0.0.1:4317', token: 'x'.repeat(64),
    selection: selected, mainClass: 'Main', stdin: '', fetcher: async () => ({ ok: true,
      json: async () => ({ manifestSha256: '0'.repeat(64), mainClass: 'Main' }) }) }), /does not match/)
  await assert.rejects(runProjectTester({ origin: 'http://127.0.0.1:4317', token: 'x'.repeat(64),
    selection: selected, mainClass: 'Main', stdin: '', fetcher: async () => ({ ok: true,
      json: async () => ({ manifestSha256: selected.manifestSha256, mainClass: 'Other' }) }) }), /does not match/)
})

test('GUI project request uses exact selected project bytes, explicit Main, and no console stdin', async () => {
  const bytes = new TextEncoder().encode('public class Main { public static void main(String[] a) {} }')
  const selected = await inspectProjectFolder([{ name: 'Main.java', webkitRelativePath: 'P/Main.java', size: bytes.length,
    arrayBuffer: async () => bytes.buffer }])
  const id = 'a'.repeat(32)
  const ticket = 'b'.repeat(64)
  const viewerUrl = `http://127.0.0.1:4317/v1/classroom-java-tester/gui/view?session=${id}&ticket=${ticket}`
  let requestBody
  const token = 'c'.repeat(64)
  const response = await runGuiProjectTester({ origin: 'http://127.0.0.1:4317', token, selection: selected, mainClass: 'Main',
    fetcher: async (url, options) => {
      assert.match(url, /\/gui\/run-project$/)
      assert.equal(options.headers.Authorization, `Bearer ${token}`)
      requestBody = JSON.parse(options.body)
      return { ok: true, json: async () => ({ manifestSha256: selected.manifestSha256, mainClass: 'Main',
        compileStatus: 'SUCCESS', entryStatus: 'VALID', session: { id, viewerUrl } }) }
    } })
  assert.equal(requestBody.stdin, '')
  assert.equal(requestBody.files[0].sourceBase64, Buffer.from(bytes).toString('base64'))
  assert.equal(response.session.viewerUrl, viewerUrl)
  assert.ok(!viewerUrl.includes(token))
  const opened = []
  await openGuiViewer(viewerUrl, 'http://127.0.0.1:4317', id, { create: async options => opened.push(options) })
  assert.deepEqual(opened, [{ url: viewerUrl, active: true }])
})

test('GUI viewer URL validation rejects wrong origin, session, ticket, and extra parameters', () => {
  const id = 'a'.repeat(32)
  const base = `http://127.0.0.1:4317/v1/classroom-java-tester/gui/view?session=${id}&ticket=${'b'.repeat(64)}`
  assert.equal(validateGuiViewerUrl(base, 'http://127.0.0.1:4317', id), base)
  for (const bad of [base.replace('127.0.0.1', 'evil.invalid'), base.replace(id, 'c'.repeat(32)),
    base.replace('b'.repeat(64), 'short'), `${base}&extra=1`, `${base}#fragment`]) {
    assert.throws(() => validateGuiViewerUrl(bad, 'http://127.0.0.1:4317', id), /invalid/)
  }
})

test('invalid GUI viewer response is revoked before a browser tab can open', async () => {
  const bytes = new TextEncoder().encode('class Main {}')
  const selected = await inspectProjectFolder([{ name: 'Main.java', webkitRelativePath: 'P/Main.java', size: bytes.length,
    arrayBuffer: async () => bytes.buffer }])
  const id = 'a'.repeat(32)
  let stopped = false
  await assert.rejects(runGuiProjectTester({ origin: 'http://127.0.0.1:4317', token: 'c'.repeat(64), selection: selected,
    mainClass: 'Main', fetcher: async url => {
      if (url.endsWith(`/sessions/${id}/stop`)) { stopped = true; return { ok: true, json: async () => ({ status: 'ENDED' }) } }
      return { ok: true, json: async () => ({ manifestSha256: selected.manifestSha256, mainClass: 'Main',
        session: { id, viewerUrl: 'https://evil.invalid/view' } }) }
    } }), /viewer link is invalid/)
  assert.equal(stopped, true)
})

test('GUI status and stop use authenticated session-specific endpoints', async () => {
  const id = 'a'.repeat(32)
  const token = 'c'.repeat(64)
  const calls = []
  const fetcher = async (url, options) => { calls.push({ url, options }); return { ok: true, json: async () => ({ status: 'ENDED' }) } }
  await guiSessionStatus({ origin: 'http://127.0.0.1:4317', token, id, fetcher })
  await stopGuiSession({ origin: 'http://127.0.0.1:4317', token, id, fetcher })
  assert.match(calls[0].url, /\/sessions\/[a-f0-9]{32}\/status$/)
  assert.match(calls[1].url, /\/sessions\/[a-f0-9]{32}\/stop$/)
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${token}`)
})
