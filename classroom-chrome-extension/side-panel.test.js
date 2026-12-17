import test from 'node:test'
import assert from 'node:assert/strict'
import { PROVENANCE_NOTICE } from './file-inspection.js'

test('side panel keeps Slice A preview, shows running/result state, and recovers from a safe error', async () => {
  const ids = ['java-file', 'result', 'error', 'run', 'run-error', 'run-status', 'execution', 'tester-origin',
    'connection-status', 'connection-error', 'connect', 'disconnect', 'stdin', 'filename', 'size', 'sha256', 'source', 'provenance', 'compile-status',
    'compiler-diagnostics', 'runtime-status', 'stdout', 'stderr', 'project-folder', 'selection-mode', 'main-class',
    'project-excluded', 'file-picker-area', 'project-picker-area', 'main-class-area', 'filename-heading', 'sha-heading',
    'source-heading', 'execution-heading', 'entry-label', 'entry-status', 'run-mode', 'run-mode-area', 'stdin-area', 'stop-gui', 'gui-status', 'theme-toggle']
  const nodes = Object.fromEntries(ids.map(id => [id, { textContent: '', hidden: false, disabled: false,
    value: '', listeners: {}, attributes: {}, setAttribute(name, value) { this.attributes[name] = value },
    addEventListener(name, listener) { this.listeners[name] = listener } }]))
  nodes['tester-origin'].value = 'http://127.0.0.1:4317'
  nodes['selection-mode'].value = 'file'
  const bytes = new TextEncoder().encode('public class Main { public static void main(String[] args) { System.out.println("ok"); } }')
  nodes['java-file'].files = [{ name: 'Main.java', size: bytes.length, type: 'text/plain', arrayBuffer: async () => bytes.buffer }]
  const previous = { document: globalThis.document, fetch: globalThis.fetch, chrome: globalThis.chrome, matchMedia: globalThis.matchMedia }
  const root = { dataset: {} }
  globalThis.document = { getElementById: id => nodes[id], documentElement: root }
  globalThis.matchMedia = () => ({ matches: false })
  globalThis.chrome = { storage: { local: { setAccessLevel: async () => {}, get: async () => ({ localTesterConnection: {
    origin: 'http://127.0.0.1:4317', token: 'a'.repeat(64) }, originPanelTheme: 'dark' }), set: async () => {}, remove: async () => {} } } }
  globalThis.fetch = async (url, options) => {
    assert.match(url, /\/connection$/)
    assert.equal(options.method, 'POST')
    return { ok: true, json: async () => ({ connected: true }) }
  }
  try {
    await import(new URL('./side-panel.js?ui-test', import.meta.url))
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(root.dataset.theme, 'dark')
    assert.equal(nodes['theme-toggle'].attributes['aria-label'], 'Switch to light mode')
    assert.equal(nodes['connection-status'].textContent, 'Connected to local Origin tester.')
    await nodes['java-file'].listeners.change()
    await nodes['theme-toggle'].listeners.click()
    assert.equal(root.dataset.theme, 'light')
    assert.equal(nodes.source.textContent, new TextDecoder().decode(bytes))
    assert.equal(nodes.source.textContent, new TextDecoder().decode(bytes))
    assert.equal(nodes.provenance.textContent, PROVENANCE_NOTICE)
    assert.equal(nodes.run.disabled, false)

    let resolveFetch
    let started
    const fetching = new Promise(resolve => { started = resolve })
    globalThis.fetch = () => new Promise(resolve => { resolveFetch = resolve; started() })
    const running = nodes.run.listeners.click()
    await fetching
    assert.equal(nodes.run.disabled, true)
    assert.match(nodes['run-status'].textContent, /Compiling and running/)
    resolveFetch({ ok: true, json: async () => ({ filename: 'Main.java', sha256: nodes.sha256.textContent,
      compileStatus: 'SUCCESS', compilerDiagnostics: '', runtimeStatus: 'SUCCESS', stdout: 'ok\n', stderr: '' }) })
    await running
    assert.equal(nodes.execution.hidden, false)
    assert.equal(nodes['compile-status'].textContent, 'Success')
    assert.equal(nodes['runtime-status'].textContent, 'Success')
    assert.equal(nodes.stdout.textContent, 'ok\n')
    assert.equal(nodes.run.disabled, false)

    globalThis.fetch = async () => ({ ok: false, json: async () => ({ error: { message: 'A Java test is already running. Try again shortly.' } }) })
    await nodes.run.listeners.click()
    assert.equal(nodes['run-error'].hidden, false)
    assert.match(nodes['run-error'].textContent, /already running/)
    assert.equal(nodes.run.disabled, false)
  } finally {
    globalThis.document = previous.document
    globalThis.fetch = previous.fetch
    globalThis.chrome = previous.chrome
    globalThis.matchMedia = previous.matchMedia
  }
})

test('side panel connects on approval, remembers the credential, and revokes on disconnect', async () => {
  const ids = ['java-file', 'result', 'error', 'run', 'run-error', 'run-status', 'execution', 'tester-origin',
    'connection-status', 'connection-error', 'connect', 'disconnect', 'stdin', 'filename', 'size', 'sha256',
    'source', 'provenance', 'compile-status', 'compiler-diagnostics', 'runtime-status', 'stdout', 'stderr',
    'project-folder', 'selection-mode', 'main-class', 'project-excluded', 'file-picker-area', 'project-picker-area',
    'main-class-area', 'filename-heading', 'sha-heading', 'source-heading', 'execution-heading', 'entry-label', 'entry-status',
    'run-mode', 'run-mode-area', 'stdin-area', 'stop-gui', 'gui-status']
  const nodes = Object.fromEntries(ids.map(id => [id, { textContent: '', hidden: false, disabled: false,
    value: '', listeners: {}, addEventListener(name, listener) { this.listeners[name] = listener } }]))
  nodes['tester-origin'].value = 'http://127.0.0.1:4317'
  nodes['selection-mode'].value = 'file'
  let saved = {}
  const previous = { document: globalThis.document, fetch: globalThis.fetch, chrome: globalThis.chrome }
  globalThis.document = { getElementById: id => nodes[id] }
  globalThis.chrome = { storage: { local: { setAccessLevel: async () => {}, get: async () => saved,
    set: async value => { saved = value }, remove: async () => { saved = {} } } } }
  globalThis.fetch = async (url, options) => ({ ok: true, json: async () => {
    if (url.endsWith('/pair/start')) return { id: 'first' }
    if (url.endsWith('/pair/status')) {
      assert.equal(options.method, 'POST')
      assert.deepEqual(JSON.parse(options.body), { id: 'first' })
      return { state: 'CONNECTED', token: 'c'.repeat(64) }
    }
    if (url.endsWith('/disconnect')) return { connected: false }
    return { connected: true }
  } })
  try {
    await import(new URL('./side-panel.js?ui-first-connect', import.meta.url))
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(nodes.connect.hidden, false)
    await nodes.connect.listeners.click()
    assert.equal(nodes.disconnect.hidden, false)
    assert.equal(saved.localTesterConnection.token, 'c'.repeat(64))
    await nodes.disconnect.listeners.click()
    assert.equal(nodes.connect.hidden, false)
    assert.deepEqual(saved, {})
  } finally {
    globalThis.document = previous.document
    globalThis.fetch = previous.fetch
    globalThis.chrome = previous.chrome
  }
})

test('project mode requires Instructor Main class and sends the selected folder to the project route', async () => {
  const ids = ['java-file', 'project-folder', 'selection-mode', 'main-class', 'result', 'error', 'run', 'run-error', 'run-status',
    'execution', 'tester-origin', 'connection-status', 'connection-error', 'connect', 'disconnect', 'stdin',
    'filename', 'size', 'sha256', 'source', 'provenance', 'project-excluded', 'file-picker-area', 'project-picker-area',
    'main-class-area', 'filename-heading', 'sha-heading', 'source-heading', 'execution-heading', 'entry-label',
    'entry-status', 'compile-status', 'compiler-diagnostics', 'runtime-status', 'stdout', 'stderr',
    'run-mode', 'run-mode-area', 'stdin-area', 'stop-gui', 'gui-status']
  const nodes = Object.fromEntries(ids.map(id => [id, { textContent: '', hidden: false, disabled: false,
    value: '', listeners: {}, addEventListener(name, listener) { this.listeners[name] = listener } }]))
  nodes['tester-origin'].value = 'http://127.0.0.1:4317'
  nodes['selection-mode'].value = 'project'
  const bytes = new TextEncoder().encode('public class Main { public static void main(String[] a) {} }')
  nodes['project-folder'].files = [{ name: 'Main.java', webkitRelativePath: 'P/src/Main.java', size: bytes.length,
    arrayBuffer: async () => bytes.buffer }]
  const previous = { document: globalThis.document, fetch: globalThis.fetch, chrome: globalThis.chrome }
  globalThis.document = { getElementById: id => nodes[id] }
  globalThis.chrome = { storage: { local: { setAccessLevel: async () => {}, get: async () => ({ localTesterConnection: {
    origin: 'http://127.0.0.1:4317', token: 'a'.repeat(64) } }), set: async () => {}, remove: async () => {} } } }
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/connection')) return { ok: true, json: async () => ({ connected: true }) }
    assert.match(url, /\/run-project$/)
    assert.equal(JSON.parse(options.body).mainClass, 'Main')
    return { ok: true, json: async () => ({ manifestSha256: nodes.sha256.textContent, mainClass: 'Main',
      compileStatus: 'SUCCESS', entryStatus: 'VALID', runtimeStatus: 'SUCCESS', stdout: 'project\n', stderr: '' }) }
  }
  try {
    await import(new URL('./side-panel.js?ui-project-mode', import.meta.url))
    await new Promise(resolve => setTimeout(resolve, 0))
    await nodes['project-folder'].listeners.change()
    assert.equal(nodes.run.disabled, true)
    assert.match(nodes.source.textContent, /src\/Main.java/)
    nodes['main-class'].value = 'Main'
    nodes['main-class'].listeners.input()
    assert.equal(nodes.run.disabled, false)
    await nodes.run.listeners.click()
    assert.equal(nodes.execution.hidden, false)
    assert.equal(nodes['entry-status'].textContent, 'Main is runnable.')
  } finally {
    globalThis.document = previous.document
    globalThis.fetch = previous.fetch
    globalThis.chrome = previous.chrome
  }
})
