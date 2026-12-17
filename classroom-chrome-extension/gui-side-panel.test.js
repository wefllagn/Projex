import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'

if (!globalThis.crypto) globalThis.crypto = webcrypto

const origin = 'http://127.0.0.1:4317'
const token = 'c'.repeat(64)
const sessionId = 'a'.repeat(32)
const viewerUrl = `${origin}/v1/classroom-java-tester/gui/view?session=${sessionId}&ticket=${'b'.repeat(64)}`
const ids = ['java-file', 'project-folder', 'selection-mode', 'main-class', 'run-mode', 'run-mode-area', 'stdin-area',
  'stop-gui', 'gui-status', 'result', 'error', 'run', 'run-error', 'run-status', 'execution', 'tester-origin',
  'connection-status', 'connection-error', 'connect', 'disconnect', 'stdin', 'filename', 'size', 'sha256', 'source',
  'provenance', 'project-excluded', 'file-picker-area', 'project-picker-area', 'main-class-area', 'filename-heading',
  'sha-heading', 'source-heading', 'execution-heading', 'entry-label', 'entry-status', 'compile-status',
  'compiler-diagnostics', 'runtime-status', 'stdout', 'stderr', 'connection-card', 'gui-session-card', 'entry-result', 'retry']

async function setup(label, runResponse, options = {}) {
  const nodes = Object.fromEntries(ids.map(id => [id, { textContent: '', hidden: false, disabled: false, dataset: {},
    value: '', listeners: {}, addEventListener(name, listener) { this.listeners[name] = listener } }]))
  nodes['tester-origin'].value = origin
  nodes['selection-mode'].value = 'project'
  nodes['run-mode'].value = 'console'
  const source = new TextEncoder().encode('public class Main { public static void main(String[] args) {} }')
  nodes['project-folder'].files = [{ name: 'Main.java', webkitRelativePath: 'P/Main.java', size: source.length,
    arrayBuffer: async () => source.buffer }]
  const old = { document: globalThis.document, fetch: globalThis.fetch, chrome: globalThis.chrome }
  const opened = []
  const calls = []
  let connectionUnavailable = !!options.connectionUnavailable
  let stored = { ...(options.disconnected ? {} : { localTesterConnection: { origin, token } }),
    ...(options.savedSession ? { activeGuiSession: options.savedSession } : {}) }
  globalThis.document = { getElementById: id => nodes[id] }
  globalThis.chrome = { storage: { local: { setAccessLevel: async () => {}, get: async () => stored,
    set: async value => { stored = { ...stored, ...value } }, remove: async key => { delete stored[key] } } },
  tabs: { create: async value => { if (options.viewerFailure) throw new Error('browser refused'); opened.push(value) } } }
  globalThis.fetch = async (url, request) => {
    calls.push({ url, request })
    if (url.endsWith('/connection')) {
      if (connectionUnavailable) throw new Error('offline')
      return { ok: true, json: async () => ({ connected: true }) }
    }
    if (url.endsWith('/gui/run-project')) {
      if (options.unavailable) throw new Error('offline')
      const body = JSON.parse(request.body)
      assert.equal(body.stdin, '')
      return { ok: true, json: async () => ({ ...runResponse, manifestSha256: body.manifestSha256,
        mainClass: body.mainClass }) }
    }
    if (url.endsWith(`/sessions/${sessionId}/status`)) return { ok: true, json: async () => ({ status: options.expired ? 'ENDED' : 'ACTIVE' }) }
    if (url.endsWith(`/sessions/${sessionId}/stop`)) return { ok: true, json: async () => ({ status: 'ENDED' }) }
    throw new Error('unexpected test endpoint: ' + url)
  }
  await import(new URL(`./side-panel.js?gate3-${label}`, import.meta.url))
  await new Promise(resolve => setTimeout(resolve, 0))
  return { nodes, calls, opened, setConnectionAvailable() { connectionUnavailable = false }, get stored() { return stored }, restore() {
    globalThis.document = old.document; globalThis.fetch = old.fetch; globalThis.chrome = old.chrome
  } }
}

test('Console stays default and switching modes controls stdin and GUI action without changing project selection', async () => {
  const ui = await setup('modes', { compileStatus: 'SUCCESS', entryStatus: 'VALID', session: null })
  try {
    const n = ui.nodes
    await n['project-folder'].listeners.change()
    n['main-class'].value = 'Main'; n['main-class'].listeners.input()
    assert.equal(n['run-mode'].value, 'console')
    assert.equal(n['stdin-area'].hidden, false)
    assert.equal(n.run.textContent, 'Compile & Run')
    n['run-mode'].value = 'gui'; n['run-mode'].listeners.change()
    assert.equal(n['stdin-area'].hidden, true)
    assert.equal(n.run.textContent, 'Compile & Launch GUI')
    assert.equal(n.run.disabled, false)
    n['run-mode'].value = 'console'; n['run-mode'].listeners.change()
    assert.equal(n['stdin-area'].hidden, false)
    assert.equal(n.run.textContent, 'Compile & Run')
  } finally { ui.restore() }
})

test('unavailable tester has a distinct connection error and Retry restores Connected state', async () => {
  const ui = await setup('connection-retry', {}, { connectionUnavailable: true })
  try {
    assert.equal(ui.nodes['connection-card'].dataset.state, 'error')
    assert.equal(ui.nodes.retry.hidden, false)
    assert.match(ui.nodes['connection-status'].textContent, /Connection error/)
    await ui.nodes['project-folder'].listeners.change()
    ui.nodes['main-class'].value = 'Main'; ui.nodes['main-class'].listeners.input()
    assert.equal(ui.nodes.run.disabled, true)
    ui.setConnectionAvailable()
    ui.nodes.retry.listeners.click()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(ui.nodes['connection-card'].dataset.state, 'connected')
    assert.equal(ui.nodes.retry.hidden, true)
    assert.equal(ui.nodes.run.disabled, false)
  } finally { ui.restore() }
})

test('GUI success opens only trusted viewer, remembers active session, and Stop revokes it', async () => {
  const ui = await setup('success', { compileStatus: 'SUCCESS', entryStatus: 'VALID',
    session: { id: sessionId, viewerUrl, expiresAt: Date.now() + 120_000 } })
  try {
    const n = ui.nodes
    await n['project-folder'].listeners.change()
    n['main-class'].value = 'Main'; n['main-class'].listeners.input()
    n['run-mode'].value = 'gui'; n['run-mode'].listeners.change()
    await n.run.listeners.click()
    assert.deepEqual(ui.opened, [{ url: viewerUrl, active: true }])
    assert.equal(n['stop-gui'].hidden, false)
    assert.equal(n['gui-session-card'].hidden, false)
    assert.equal(n['gui-session-card'].dataset.state, 'active')
    assert.equal(n['compile-status'].textContent, 'Success')
    assert.equal(n['runtime-status'].textContent, 'GUI active')
    assert.equal(n.run.disabled, true)
    assert.equal(ui.stored.activeGuiSession.id, sessionId)
    assert.ok(!viewerUrl.includes(token))
    await n['stop-gui'].listeners.click()
    assert.equal(n['stop-gui'].hidden, true)
    assert.equal(n['gui-session-card'].dataset.state, 'ended')
    assert.equal(ui.stored.activeGuiSession, undefined)
    assert.match(n['gui-status'].textContent, /stopped/)
    assert.ok(ui.calls.some(call => call.url.endsWith(`/sessions/${sessionId}/stop`)))
  } finally { ui.restore() }
})

test('compile and Main failures never open a GUI viewer; unavailable tester leaves safe error state', async () => {
  for (const [label, response] of [['compile', { compileStatus: 'ERROR', entryStatus: 'NOT_CHECKED', session: null }],
    ['main', { compileStatus: 'SUCCESS', entryStatus: 'NO_MAIN', entryMessage: 'No valid main method.', session: null }]]) {
    const ui = await setup(label, response)
    try {
      const n = ui.nodes
      await n['project-folder'].listeners.change()
      n['main-class'].value = 'Main'; n['main-class'].listeners.input()
      n['run-mode'].value = 'gui'; n['run-mode'].listeners.change()
      await n.run.listeners.click()
      assert.deepEqual(ui.opened, [])
      assert.equal(n['stop-gui'].hidden, true)
      assert.match(n['run-status'].textContent, label === 'compile' ? /compilation failed/ : /No valid main/)
    } finally { ui.restore() }
  }
  const ui = await setup('offline', {}, { unavailable: true })
  try {
    const n = ui.nodes
    await n['project-folder'].listeners.change()
    n['main-class'].value = 'Main'; n['main-class'].listeners.input()
    n['run-mode'].value = 'gui'; n['run-mode'].listeners.change()
    await n.run.listeners.click()
    assert.deepEqual(ui.opened, [])
    assert.equal(n['run-error'].hidden, false)
    assert.match(n['run-error'].textContent, /Cannot reach/)
  } finally { ui.restore() }
})

test('expired session and disconnected pairing leave the panel in a safe idle state', async () => {
  const expired = await setup('expired', {}, { savedSession: { id: sessionId, origin }, expired: true })
  try {
    assert.equal(expired.stored.activeGuiSession, undefined)
    assert.equal(expired.nodes['stop-gui'].hidden, true)
    assert.match(expired.nodes['gui-status'].textContent, /expired/)
  } finally { expired.restore() }
  const disconnected = await setup('disconnected', {}, { disconnected: true })
  try {
    await disconnected.nodes['project-folder'].listeners.change()
    disconnected.nodes['main-class'].value = 'Main'; disconnected.nodes['main-class'].listeners.input()
    disconnected.nodes['run-mode'].value = 'gui'; disconnected.nodes['run-mode'].listeners.change()
    assert.equal(disconnected.nodes.run.disabled, true)
    assert.equal(disconnected.nodes.connect.hidden, false)
  } finally { disconnected.restore() }
})

test('failed browser viewer launch revokes the created session and reports a safe error', async () => {
  const ui = await setup('viewer-failure', { compileStatus: 'SUCCESS', entryStatus: 'VALID',
    session: { id: sessionId, viewerUrl, expiresAt: Date.now() + 120_000 } }, { viewerFailure: true })
  try {
    const n = ui.nodes
    await n['project-folder'].listeners.change()
    n['main-class'].value = 'Main'; n['main-class'].listeners.input()
    n['run-mode'].value = 'gui'; n['run-mode'].listeners.change()
    await n.run.listeners.click()
    assert.equal(n['run-error'].hidden, false)
    assert.match(n['run-error'].textContent, /could not open/i)
    assert.equal(ui.stored.activeGuiSession, undefined)
    assert.ok(ui.calls.some(call => call.url.endsWith(`/sessions/${sessionId}/stop`)))
  } finally { ui.restore() }
})
