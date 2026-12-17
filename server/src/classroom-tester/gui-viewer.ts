import { readFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import type { Duplex } from 'node:stream'
import { type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http'
import path from 'node:path'
import { WebSocket, WebSocketServer } from 'ws'
import type { GuiSessionManager } from './gui-session.js'

export const GUI_BASE = '/v1/classroom-java-tester/gui'
const COOKIE = 'OriginGuiViewer'
const COOKIE_PATH = GUI_BASE
const VENDOR_ROOT = path.resolve('node_modules', '@novnc', 'novnc')

const HTML = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Origin isolated Java GUI</title><style>body{font:16px system-ui;margin:0;background:#101820;color:#fff}header{display:flex;align-items:center;gap:1rem;padding:.7rem 1rem}button{font:inherit;padding:.5rem .9rem}#screen{height:calc(100vh - 5rem);width:100%;background:#25323f;overflow:hidden}#status{margin-left:auto}</style><header><strong>Origin isolated GUI</strong><button id="stop" type="button">Stop session</button><span id="status" role="status">Connecting…</span></header><div id="screen" aria-label="Isolated Student GUI display"></div><script type="module" src="${GUI_BASE}/viewer.js"></script></html>`
const JS = `const url = new URL(location.href);
const session = url.searchParams.get('session');
if (url.searchParams.has('ticket')) {
  url.searchParams.delete('ticket');
  history.replaceState(null, '', url.pathname + url.search);
}
const status = document.getElementById('status');
const stop = document.getElementById('stop');
if (!/^[a-f0-9]{32}$/.test(session || '')) { status.textContent = 'Invalid GUI session.'; stop.disabled = true; }
else {
  const { default: RFB } = await import('${GUI_BASE}/vendor/core/rfb.js');
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const rfb = new RFB(document.getElementById('screen'), protocol + '//' + location.host + '${GUI_BASE}/ws?session=' + session);
  rfb.viewOnly = false; rfb.scaleViewport = true; rfb.clipViewport = true;
  rfb.addEventListener('connect', () => { status.textContent = 'Connected to isolated GUI'; });
  rfb.addEventListener('disconnect', () => { status.textContent = 'GUI session ended'; stop.disabled = true; });
  stop.addEventListener('click', async () => {
    stop.disabled = true;
    try { await fetch('${GUI_BASE}/stop?session=' + session, { method: 'POST', credentials: 'same-origin' }); }
    finally { rfb.disconnect(); status.textContent = 'GUI session stopped'; }
  });
}`

function send(res: ServerResponse, status: number, body: string, contentType = 'text/plain; charset=utf-8', headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer', ...headers })
  res.end(body)
}
function grant(req: IncomingMessage, id: string) {
  const cookie = req.headers.cookie?.split(';').map(x => x.trim()).find(x => x.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1)
  if (!cookie) return ''
  const [cookieId, value] = cookie.split('.')
  return cookieId === id && /^[a-f0-9]{64}$/.test(value ?? '') ? value! : ''
}
function validId(id: string | null): id is string { return !!id && /^[a-f0-9]{32}$/.test(id) }

export function attachGuiViewer(server: HttpServer, manager: GuiSessionManager, getPort: () => number) {
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1_048_576 })
  async function http(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const port = getPort()
    const local = `http://127.0.0.1:${port}`
    if (!url.pathname.startsWith(GUI_BASE + '/')) return false
    if (url.pathname === `${GUI_BASE}/sessions` || url.pathname === `${GUI_BASE}/run-project` ||
      /^\/v1\/classroom-java-tester\/gui\/sessions\/[a-f0-9]{32}\/(?:status|stop)$/.test(url.pathname)) return false
    if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin && req.headers.origin !== local)) {
      send(res, 403, 'Viewer access denied.'); return true
    }
    if (url.pathname === `${GUI_BASE}/view` && req.method === 'GET') {
      const id = url.searchParams.get('session')
      if (!validId(id)) { send(res, 403, 'Viewer access denied.'); return true }
      const ticket = url.searchParams.get('ticket')
      if (ticket) {
        const viewerGrant = manager.redeemTicket(id, ticket)
        if (!viewerGrant) { send(res, 403, 'This viewer link expired or was already used.'); return true }
        send(res, 200, HTML, 'text/html; charset=utf-8', {
          'Set-Cookie': `${COOKIE}=${id}.${viewerGrant}; HttpOnly; SameSite=Strict; Path=${COOKIE_PATH}; Max-Age=120`,
          'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src ws://127.0.0.1:${port}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
        }); return true
      }
      if (!manager.authorized(id, grant(req, id))) { send(res, 403, 'Viewer access denied.'); return true }
      send(res, 200, HTML, 'text/html; charset=utf-8', {
        'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src ws://127.0.0.1:${port}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      }); return true
    }
    if (url.pathname === `${GUI_BASE}/viewer.js` && req.method === 'GET') {
      send(res, 200, JS, 'text/javascript; charset=utf-8', { 'Content-Security-Policy': "default-src 'none'" }); return true
    }
    if (url.pathname.startsWith(`${GUI_BASE}/vendor/`) && req.method === 'GET') {
      const relative = url.pathname.slice(`${GUI_BASE}/vendor/`.length)
      if (!/^(?:core|vendor)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.js$/.test(relative)) {
        send(res, 404, 'Viewer asset not found.'); return true
      }
      try { send(res, 200, await readFile(path.join(VENDOR_ROOT, relative), 'utf8'), 'text/javascript; charset=utf-8') }
      catch { send(res, 404, 'Viewer asset not found.') }
      return true
    }
    if (url.pathname === `${GUI_BASE}/stop` && req.method === 'POST') {
      const id = url.searchParams.get('session')
      if (!validId(id) || req.headers.origin !== local || !manager.authorized(id, grant(req, id))) {
        send(res, 403, 'Viewer access denied.'); return true
      }
      await manager.stop(id)
      send(res, 200, 'GUI session stopped.', 'text/plain; charset=utf-8', {
        'Set-Cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=${COOKIE_PATH}; Max-Age=0`,
      }); return true
    }
    send(res, 404, 'Viewer endpoint not found.'); return true
  }
  function deny(socket: Duplex, code = 403) {
    socket.end(`HTTP/1.1 ${code} Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  }
  server.on('upgrade', (req, socket, head) => {
    const port = getPort()
    const local = `http://127.0.0.1:${port}`
    let url: URL
    try { url = new URL(req.url ?? '/', local) }
    catch { deny(socket); return }
    const id = url.searchParams.get('session')
    if (req.headers.host !== `127.0.0.1:${port}` || req.headers.origin !== local ||
      url.pathname !== `${GUI_BASE}/ws` || !validId(id)) {
      deny(socket); return
    }
    const socketPath = manager.claimViewer(id, grant(req, id))
    if (!socketPath) { deny(socket); return }
    wss.handleUpgrade(req, socket, head, ws => {
      const unix = createConnection(socketPath)
      if (!manager.attach(id, unix, () => ws.close(1000, 'Session ended'))) { ws.close(); return }
      let closing = false
      const close = () => { if (closing) return; closing = true; unix.destroy(); ws.close(); void manager.cleanupOnDisconnect(id) }
      unix.on('data', chunk => {
        if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 16_777_216) { close(); return }
        ws.send(chunk, { binary: true }, error => { if (error) close() })
      })
      unix.on('error', close); unix.on('close', close)
      ws.on('message', data => {
        manager.touch(id)
        if (unix.writableLength > 1_048_576) { close(); return }
        unix.write(Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data))
      })
      ws.on('error', close); ws.on('close', close)
    })
  })
  server.on('close', () => { wss.close(); void manager.stop().catch(() => console.error('GUI_CONTAINER_CLEANUP_FAILED')) })
  return { http }
}
