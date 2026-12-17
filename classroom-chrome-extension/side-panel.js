import { inspectJavaFiles, renderSelection } from './file-inspection.js'
import { inspectProjectFolder, renderProjectSelection } from './project-inspection.js'
import { guiSessionStatus, openGuiViewer, renderTesterResult, requestTesterPermission, runGuiProjectTester, runProjectTester,
  runTester, stopGuiSession, testerOrigin } from './tester-client.js'
import { checkConnection, clearConnection, connect, disconnect, loadConnection, saveConnection } from './pairing-client.js'
import { initializeTheme } from './theme.js'

const themeButton = document.getElementById('theme-toggle')
if (themeButton && document.documentElement) void initializeTheme({ root: document.documentElement, button: themeButton })

const picker = document.getElementById('java-file')
const folderPicker = document.getElementById('project-folder')
const modeInput = document.getElementById('selection-mode')
const mainInput = document.getElementById('main-class')
const runModeInput = document.getElementById('run-mode')
const stopGuiButton = document.getElementById('stop-gui')
const guiStatus = document.getElementById('gui-status')
const resultPanel = document.getElementById('result')
const errorPanel = document.getElementById('error')
const runButton = document.getElementById('run')
const runError = document.getElementById('run-error')
const runStatus = document.getElementById('run-status')
const executionPanel = document.getElementById('execution')
const originInput = document.getElementById('tester-origin')
const connectionStatus = document.getElementById('connection-status')
const connectionError = document.getElementById('connection-error')
const connectButton = document.getElementById('connect')
const retryButton = document.getElementById('retry')
const disconnectButton = document.getElementById('disconnect')
let selection = null
let running = false
let connection = null
let connecting = false
let selectionVersion = 0
let guiSession = null
let guiPoll = null

const guiMode = () => modeInput.value === 'project' && runModeInput.value === 'gui'
async function rememberGuiSession() {
  if (guiSession) await chrome.storage.local.set({ activeGuiSession: guiSession })
  else await chrome.storage.local.remove('activeGuiSession')
}
function showGuiStatus(message) {
  guiStatus.textContent = message
  guiStatus.hidden = !message
  const card = document.getElementById('gui-session-card')
  if (card) {
    card.hidden = !message
    card.dataset.state = /unavailable|revoked|error/i.test(message) ? 'error' :
      /stopped|expired/i.test(message) ? 'ended' : 'active'
  }
}

function pollGuiSession() {
  if (guiPoll) clearTimeout(guiPoll)
  if (!guiSession || !connection) return
  guiPoll = setTimeout(async () => {
    if (!guiSession || !connection) return
    const observed = guiSession
    try {
      const result = await guiSessionStatus({ origin: observed.origin, token: connection.token, id: observed.id })
      if (guiSession !== observed) return
      if (result.status === 'ENDED') {
        guiSession = null; await rememberGuiSession(); showGuiStatus('GUI session stopped or expired.'); renderConnection(); return
      }
      showGuiStatus('GUI session active.')
    } catch (error) {
      if (guiSession !== observed) return
      showGuiStatus(error instanceof Error && /Connect to the local tester/.test(error.message) ?
        'Local tester connection was revoked. The GUI session will end automatically.' : 'Tester unavailable; GUI session status is unknown.')
    }
    pollGuiSession()
  }, 2000)
  guiPoll.unref?.()
}

function renderConnection() {
  const connectionFailed = !connectionError.hidden && !!connectionError.textContent
  connectionStatus.textContent = connectionFailed ? 'Connection error. Check the message below.' :
    connection ? 'Connected to local Origin tester.' :
      connecting ? 'Waiting for approval in the local Origin window…' : 'Local tester is not connected.'
  const card = document.getElementById('connection-card')
  if (card) card.dataset.state = connectionFailed ? 'error' : connection ? 'connected' : connecting ? 'connecting' : 'disconnected'
  connectButton.hidden = !!connection
  connectButton.disabled = connecting
  if (retryButton) retryButton.hidden = !connection || !connectionFailed
  connectButton.textContent = connectionFailed ? 'Retry connection' : 'Connect to local tester'
  disconnectButton.hidden = !connection
  document.getElementById('run-mode-area').hidden = modeInput.value !== 'project'
  document.getElementById('stdin-area').hidden = guiMode()
  runButton.textContent = guiMode() ? 'Compile & Launch GUI' : 'Compile & Run'
  stopGuiButton.hidden = !guiSession
  stopGuiButton.disabled = !connection || running
  runButton.disabled = !selection || !connection || connectionFailed || running || !!guiSession ||
    (selection.kind === 'project' && !mainInput.value.trim())
}

async function restoreConnection() {
  try {
    const origin = testerOrigin(originInput.value.trim())
    connection = await loadConnection(origin)
    if (connection) await checkConnection(origin, connection.token)
    if (connection) {
      const saved = (await chrome.storage.local.get('activeGuiSession')).activeGuiSession
      if (saved?.origin === origin && /^[a-f0-9]{32}$/.test(saved.id)) {
        guiSession = saved
        const state = await guiSessionStatus({ origin, token: connection.token, id: saved.id })
        if (state.status === 'ACTIVE') { showGuiStatus('GUI session active.'); pollGuiSession() }
        else { guiSession = null; await rememberGuiSession(); showGuiStatus('GUI session stopped or expired.') }
      }
    }
  } catch (error) {
    if (connection && error instanceof Error && /Connect to the local tester/.test(error.message)) {
      await clearConnection(); connection = null
    } else if (connection) {
      connectionError.textContent = 'The local tester is unavailable. Your connection is saved; restart the tester and reopen this panel.'
      connectionError.hidden = false
    }
  }
  renderConnection()
}

connectButton.addEventListener('click', async () => {
  if (connecting) return
  connecting = true; connectionError.hidden = true; renderConnection()
  try {
    const origin = testerOrigin(originInput.value.trim())
    if (!origin.startsWith('http://127.0.0.1:')) throw new Error('Local pairing is available only for the loopback tester.')
    connection = await connect(origin)
    await saveConnection(connection)
  } catch (error) {
    connectionError.textContent = error instanceof Error ? error.message : 'Could not connect to the local tester.'
    connectionError.hidden = false
  } finally { connecting = false; renderConnection() }
})

retryButton?.addEventListener('click', () => {
  connectionError.hidden = true
  renderConnection()
  void restoreConnection()
})

disconnectButton.addEventListener('click', async () => {
  if (!connection) return
  connectionError.hidden = true
  try {
    if (guiSession) { await stopGuiSession({ origin: guiSession.origin, token: connection.token, id: guiSession.id }); guiSession = null; await rememberGuiSession() }
    await disconnect(connection.origin, connection.token)
    await clearConnection()
    connection = null
  } catch {
    connectionError.textContent = 'Could not revoke this connection. Start the local tester and try Disconnect again.'
    connectionError.hidden = false
  }
  renderConnection()
})

stopGuiButton.addEventListener('click', async () => {
  if (!guiSession || !connection) return
  const current = guiSession
  stopGuiButton.disabled = true
  try {
    await stopGuiSession({ origin: current.origin, token: connection.token, id: current.id })
    if (guiSession === current) { guiSession = null; await rememberGuiSession(); showGuiStatus('GUI session stopped.'); renderConnection() }
  } catch (error) {
    runError.textContent = error instanceof Error ? error.message : 'Could not stop the GUI session.'
    runError.hidden = false
    stopGuiButton.disabled = false
  }
})

originInput.addEventListener('change', () => { connection = null; connectionError.hidden = true; renderConnection(); void restoreConnection() })
void restoreConnection()
const elements = {
  filename: document.getElementById('filename'),
  size: document.getElementById('size'),
  sha256: document.getElementById('sha256'),
  source: document.getElementById('source'),
  provenance: document.getElementById('provenance')
}

function clearSelection() {
  selectionVersion++
  selection = null
  runButton.disabled = true
  executionPanel.hidden = true
  runError.hidden = true
  runStatus.textContent = ''
  resultPanel.hidden = true
  errorPanel.hidden = true
  errorPanel.textContent = ''
  for (const element of Object.values(elements)) element.textContent = ''
  document.getElementById('project-excluded').textContent = ''
}

modeInput.addEventListener('change', () => {
  clearSelection()
  const project = modeInput.value === 'project'
  document.getElementById('file-picker-area').hidden = project
  document.getElementById('project-picker-area').hidden = !project
  document.getElementById('main-class-area').hidden = !project
  picker.value = ''
  folderPicker.value = ''
  mainInput.value = ''
  runModeInput.value = 'console'
  renderConnection()
})
mainInput.addEventListener('input', renderConnection)
runModeInput.addEventListener('change', () => { runError.hidden = true; executionPanel.hidden = true; renderConnection() })

async function inspectSelection(project) {
  clearSelection()
  const version = selectionVersion
  try {
    const inspected = project ? await inspectProjectFolder(folderPicker.files) : await inspectJavaFiles(picker.files)
    if (version !== selectionVersion) return
    selection = inspected
    if (project) renderProjectSelection(selection, { ...elements, excluded: document.getElementById('project-excluded') })
    else renderSelection(selection, elements)
    document.getElementById('project-excluded').hidden = !project
    document.getElementById('filename-heading').textContent = project ? 'Project folder' : 'Filename'
    document.getElementById('sha-heading').textContent = project ? 'Project manifest SHA-256' : 'SHA-256'
    document.getElementById('source-heading').textContent = project ? 'Included Java source files' : 'Read-only Java source'
    document.getElementById('execution-heading').textContent = project ? 'Result for the selected project' : 'Result for the selected file'
    resultPanel.hidden = false
    renderConnection()
  } catch (error) {
    if (version !== selectionVersion) return
    errorPanel.textContent = error instanceof Error ? error.message : 'Could not inspect the selected Java work.'
    errorPanel.hidden = false
  }
}
picker.addEventListener('change', () => inspectSelection(false))
folderPicker.addEventListener('change', () => inspectSelection(true))

runButton.addEventListener('click', async () => {
  if (!selection || running) return
  const selected = selection
  const origin = originInput.value.trim()
  const token = connection?.token
  const selectedGui = guiMode()
  const stdin = selectedGui ? '' : document.getElementById('stdin').value
  const mainClass = mainInput.value.trim()
  runError.hidden = true
  executionPanel.hidden = true
  running = true
  runButton.disabled = true
  runButton.textContent = selectedGui ? 'Compiling & launching…' : 'Compiling…'
  runStatus.textContent = 'Connecting to the Java tester…'
  try {
    const target = testerOrigin(origin)
    if (!await requestTesterPermission(target)) throw new Error('Allow access to the selected tester address to continue.')
    runStatus.textContent = selectedGui ? 'Compiling the selected project and validating its Main class…' :
      'Compiling and running in the isolated Java tester…'
    const output = selectedGui ?
      await runGuiProjectTester({ origin: target, token, selection: selected, mainClass }) : selected.kind === 'project' ?
      await runProjectTester({ origin: target, token, selection: selected, mainClass, stdin }) :
      await runTester({ origin: target, token, selection: selected, stdin })
    if (selection !== selected) {
      if (selectedGui && output.session) await stopGuiSession({ origin: target, token, id: output.session.id })
      return
    }
    renderTesterResult(selectedGui ? { ...output, runtimeStatus: output.session ? 'GUI session active' : 'NOT_RUN', stdout: '', stderr: '' } : output, {
      compileStatus: document.getElementById('compile-status'),
      compilerDiagnostics: document.getElementById('compiler-diagnostics'),
      runtimeStatus: document.getElementById('runtime-status'),
      stdout: document.getElementById('stdout'), stderr: document.getElementById('stderr'),
    })
    const statusLabels = { SUCCESS: 'Success', ERROR: 'Error', TIMEOUT: 'Timed out', OUTPUT_LIMIT: 'Output limit',
      RESOURCE_LIMIT: 'Resource limit', NOT_RUN: 'Not run', 'GUI session active': 'GUI active' }
    for (const [id, value] of [['compile-status', output.compileStatus],
      ['runtime-status', selectedGui && output.session ? 'GUI session active' : output.runtimeStatus]]) {
      const badge = document.getElementById(id)
      badge.textContent = statusLabels[value] || value || 'Not run'
      badge.title = value || 'NOT_RUN'
      if (badge.dataset) badge.dataset.state = value === 'SUCCESS' || value === 'GUI session active' ? 'success' :
        value === 'ERROR' ? 'error' : value === 'NOT_RUN' || !value ? 'neutral' : 'warning'
    }
    document.getElementById('entry-label').hidden = selected.kind !== 'project'
    document.getElementById('entry-status').hidden = selected.kind !== 'project'
    const entryResult = document.getElementById('entry-result')
    if (entryResult) entryResult.hidden = selected.kind !== 'project'
    document.getElementById('entry-status').textContent = selected.kind === 'project' ?
      (output.entryMessage || (output.entryStatus === 'VALID' ? `${output.mainClass} is runnable.` : 'Not checked because compilation did not succeed.')) : ''
    const entryBadge = document.getElementById('entry-status')
    if (entryBadge.dataset) entryBadge.dataset.state = output.entryStatus === 'VALID' ? 'success' :
      output.entryStatus === 'NOT_CHECKED' ? 'neutral' : 'error'
    executionPanel.hidden = false
    if (selectedGui && output.session) {
      runStatus.textContent = 'Starting isolated GUI viewer…'
      try {
        await openGuiViewer(output.session.viewerUrl, target, output.session.id)
        guiSession = { id: output.session.id, origin: target }
        await rememberGuiSession()
      } catch (error) {
        await stopGuiSession({ origin: target, token, id: output.session.id }).catch(() => undefined)
        guiSession = null; await rememberGuiSession().catch(() => undefined)
        throw error
      }
      showGuiStatus('Viewer opened. GUI session active.')
      pollGuiSession()
      runStatus.textContent = 'Viewer opened in a separate browser tab.'
    } else if (selectedGui) {
      runStatus.textContent = output.compileStatus !== 'SUCCESS' ? 'Project compilation failed; no GUI session was started.' :
        output.entryMessage || 'The selected Main class could not start a GUI session.'
    } else runStatus.textContent = 'Java tester finished.'
  } catch (error) {
    if (selection !== selected) return
    runError.textContent = error instanceof Error ? error.message : 'The Java tester could not finish.'
    runError.hidden = false
    runStatus.textContent = ''
  } finally {
    running = false
    renderConnection()
  }
})
