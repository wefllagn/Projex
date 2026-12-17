export const MAX_STDIN_BYTES = 20_000

export function testerOrigin(value) {
  let url
  try { url = new URL(value) } catch { throw new Error('Enter a valid local tester address.') }
  const loopback = url.protocol === 'http:' && url.hostname === '127.0.0.1'
  if ((!loopback && url.protocol !== 'https:') || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use an HTTPS tester origin, or http://127.0.0.1 for local development.')
  }
  return url.origin
}

function base64(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

export function buildTesterRequest(selection, stdin = '') {
  if (!selection || !(selection.bytes instanceof Uint8Array) || selection.bytes.length !== selection.size) {
    throw new Error('Choose the Java file again before running.')
  }
  if (new TextEncoder().encode(stdin).length > MAX_STDIN_BYTES) throw new Error('Input must be 20,000 UTF-8 bytes or smaller.')
  return { filename: selection.name, sourceBase64: base64(selection.bytes), sha256: selection.sha256, stdin }
}

export function buildProjectRequest(selection, mainClass, stdin = '') {
  if (!selection || selection.kind !== 'project' || !Array.isArray(selection.files) || !selection.files.length ||
    !/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/.test(mainClass)) {
    throw new Error('Enter the Main class to run, such as Main or com.student.project.Main.')
  }
  if (new TextEncoder().encode(stdin).length > MAX_STDIN_BYTES) throw new Error('Input must be 20,000 UTF-8 bytes or smaller.')
  return { files: selection.files.map(file => ({ relativePath: file.relativePath, sourceBase64: base64(file.bytes), sha256: file.sha256 })),
    manifestSha256: selection.manifestSha256, mainClass, stdin }
}

export async function requestTesterPermission(origin, permissions) {
  if (origin.startsWith('http://127.0.0.1:')) return true
  return (permissions ?? chrome.permissions).request({ origins: [`${origin}/*`] })
}

export async function runTester({ origin, token, selection, stdin, fetcher = fetch }) {
  const target = testerOrigin(origin)
  if (typeof token !== 'string' || token.length < 32) throw new Error('Connect to the local tester before running Java.')
  const body = buildTesterRequest(selection, stdin)
  let response
  try {
    response = await fetcher(`${target}/v1/classroom-java-tester/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30_000), cache: 'no-store',
    })
  } catch {
    throw new Error('Cannot reach the Java tester. Check its address and local service, then try again.')
  }
  let result
  try { result = await response.json() } catch { throw new Error('The Java tester returned an unreadable response.') }
  if (!response.ok) throw new Error(typeof result?.error?.message === 'string' ? result.error.message : 'The Java tester could not run this file.')
  if (result.filename !== selection.name || result.sha256 !== selection.sha256) throw new Error('The tester response does not match the selected Java file.')
  return result
}

export async function runProjectTester({ origin, token, selection, mainClass, stdin, fetcher = fetch }) {
  const target = testerOrigin(origin)
  if (typeof token !== 'string' || token.length < 32) throw new Error('Connect to the local tester before running Java.')
  const body = buildProjectRequest(selection, mainClass, stdin)
  let response
  try {
    response = await fetcher(`${target}/v1/classroom-java-tester/run-project`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30_000), cache: 'no-store',
    })
  } catch { throw new Error('Cannot reach the Java tester. Check its address and local service, then try again.') }
  let result
  try { result = await response.json() } catch { throw new Error('The Java tester returned an unreadable response.') }
  if (!response.ok) throw new Error(typeof result?.error?.message === 'string' ? result.error.message : 'The Java tester could not run this project.')
  if (result.manifestSha256 !== selection.manifestSha256 || result.mainClass !== mainClass) {
    throw new Error('The tester response does not match the selected Java project.')
  }
  return result
}

function guiSessionId(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) throw new Error('The GUI session response is invalid.')
  return value
}

export function validateGuiViewerUrl(value, origin, sessionId) {
  const target = testerOrigin(origin)
  let url
  try { url = new URL(value) } catch { throw new Error('The GUI viewer link is invalid.') }
  if (url.origin !== target || url.pathname !== '/v1/classroom-java-tester/gui/view' || url.username || url.password ||
    url.hash || [...url.searchParams.keys()].sort().join(',') !== 'session,ticket' ||
    url.searchParams.get('session') !== guiSessionId(sessionId) || !/^[a-f0-9]{64}$/.test(url.searchParams.get('ticket') || '')) {
    throw new Error('The GUI viewer link is invalid.')
  }
  return url.href
}

async function guiRequest({ origin, token, path, body, fetcher = fetch }) {
  const target = testerOrigin(origin)
  if (typeof token !== 'string' || token.length < 32) throw new Error('Connect to the local tester before running Java.')
  let response
  try {
    response = await fetcher(`${target}/v1/classroom-java-tester/gui/${path}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(45_000), cache: 'no-store',
    })
  } catch { throw new Error('Cannot reach the Java tester. Check its address and local service, then try again.') }
  let result
  try { result = await response.json() } catch { throw new Error('The Java tester returned an unreadable response.') }
  if (!response.ok) throw new Error(typeof result?.error?.message === 'string' ? result.error.message : 'The isolated GUI request failed.')
  return result
}

export async function runGuiProjectTester({ origin, token, selection, mainClass, fetcher = fetch }) {
  const body = buildProjectRequest(selection, mainClass, '')
  const result = await guiRequest({ origin, token, path: 'run-project', body, fetcher })
  if (result.manifestSha256 !== selection.manifestSha256 || result.mainClass !== mainClass) {
    if (/^[a-f0-9]{32}$/.test(result.session?.id || '')) {
      await stopGuiSession({ origin, token, id: result.session.id, fetcher }).catch(() => undefined)
    }
    throw new Error('The tester response does not match the selected Java project.')
  }
  if (result.session) {
    guiSessionId(result.session.id)
    try { result.session.viewerUrl = validateGuiViewerUrl(result.session.viewerUrl, origin, result.session.id) }
    catch (error) {
      await stopGuiSession({ origin, token, id: result.session.id, fetcher }).catch(() => undefined)
      throw error
    }
  }
  return result
}

export async function guiSessionStatus({ origin, token, id, fetcher = fetch }) {
  return guiRequest({ origin, token, path: `sessions/${guiSessionId(id)}/status`, fetcher })
}

export async function stopGuiSession({ origin, token, id, fetcher = fetch }) {
  return guiRequest({ origin, token, path: `sessions/${guiSessionId(id)}/stop`, fetcher })
}

export async function openGuiViewer(url, origin, id, tabs = chrome.tabs) {
  const viewer = validateGuiViewerUrl(url, origin, id)
  if (!tabs?.create) throw new Error('This browser could not open the isolated GUI viewer.')
  try { await tabs.create({ url: viewer, active: true }) }
  catch { throw new Error('This browser could not open the isolated GUI viewer.') }
}

export function renderTesterResult(result, elements) {
  elements.compileStatus.textContent = result.compileStatus
  elements.compilerDiagnostics.textContent = result.compilerDiagnostics || 'No compiler diagnostics.'
  elements.runtimeStatus.textContent = result.runtimeStatus
  elements.stdout.textContent = result.stdout || '(none)'
  elements.stderr.textContent = result.stderr || '(none)'
}
