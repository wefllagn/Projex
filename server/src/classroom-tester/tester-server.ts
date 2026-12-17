import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { MAX_REQUEST_BYTES, parseTesterRequest, TesterInputError } from './contract.js'
import { MAX_PROJECT_REQUEST_BYTES, parseProjectRequest } from './project-contract.js'
import { createTesterService, TesterBusyError } from './tester-service.js'
import { createPairingStore, type PairingStore } from './pairing-store.js'
import { APPROVAL_HTML, APPROVAL_JS, createPairing, PAIR_BASE } from './pairing.js'
import { attachGuiViewer, GUI_BASE } from './gui-viewer.js'
import type { GuiSessionManager } from './gui-session.js'
import type { JavaRunner } from '../infrastructure/java/java-runner.js'

const configSchema = z.object({
  CLASSROOM_TESTER_PORT: z.coerce.number().int().min(1024).max(65535).default(4317),
  CLASSROOM_TESTER_EXTENSION_ORIGIN: z.string().regex(/^chrome-extension:\/\/[a-p]{32}$/),
  CLASSROOM_TESTER_PAIRING_SECRET: z.string().min(32).max(1024).optional(),
  CLASSROOM_TESTER_STATE_DIR: z.string().refine(path.isAbsolute).optional(),
  JAVA_DOCKER_EXECUTABLE: z.string().refine(path.isAbsolute),
  JAVA_DOCKER_IMAGE: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  JAVA_JOB_ROOT: z.string().refine(path.isAbsolute),
})

export type TesterConfig = {
  port: number
  extensionOrigin: string
  pairingSecret: string
  stateDir: string
  dockerExecutable: string
  image: string
  jobRoot: string
}

export function loadTesterConfig(env: NodeJS.ProcessEnv = process.env): TesterConfig {
  const value = configSchema.parse(env)
  return { port: value.CLASSROOM_TESTER_PORT, extensionOrigin: value.CLASSROOM_TESTER_EXTENSION_ORIGIN,
    pairingSecret: value.CLASSROOM_TESTER_PAIRING_SECRET ?? randomBytes(32).toString('hex'),
    stateDir: value.CLASSROOM_TESTER_STATE_DIR ?? path.join(homedir(), '.local', 'state', 'origin-classroom-tester'),
    dockerExecutable: value.JAVA_DOCKER_EXECUTABLE,
    image: value.JAVA_DOCKER_IMAGE, jobRoot: value.JAVA_JOB_ROOT }
}

function reply(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" })
  res.end(JSON.stringify(body))
}

async function readBody(req: IncomingMessage, limit = MAX_REQUEST_BYTES): Promise<unknown> {
  const length = Number(req.headers['content-length'])
  if (Number.isFinite(length) && length > limit) throw new TesterInputError('REQUEST_TOO_LARGE', 'The request is too large.')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new TesterInputError('REQUEST_TOO_LARGE', 'The request is too large.')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new TesterInputError('INVALID_REQUEST', 'The request must contain valid JSON.') }
}

export function createTesterServer(config: TesterConfig, runner: Pick<JavaRunner, 'executeInteractive'> & Partial<Pick<JavaRunner, 'executeProjectInteractive'>>,
  options: { store?: PairingStore; openApproval?: (url: string) => Promise<void>; now?: () => number; gui?: GuiSessionManager } = {}) {
  const service = createTesterService(runner)
  const store = options.store ?? createPairingStore(config.stateDir)
  const pair = createPairing(store, config.pairingSecret, options.openApproval ?? (async () => { throw new Error('APPROVAL_UNAVAILABLE') }),
    `http://127.0.0.1:${config.port}`, options.now)
  let guiViewer: ReturnType<typeof attachGuiViewer> | undefined
  const server = createServer(async (req, res) => {
    if (req.headers.host !== `127.0.0.1:${config.port}`) { reply(res, 403, { error: { code: 'FORBIDDEN', message: 'This tester is available only on localhost.' } }); return }
    const localOrigin = `http://127.0.0.1:${config.port}`
    const url = new URL(req.url ?? '/', localOrigin)
    if (guiViewer && url.pathname.startsWith(GUI_BASE + '/')) {
      try { if (await guiViewer.http(req, res, url)) return }
      catch { reply(res, 503, { error: { code: 'GUI_UNAVAILABLE', message: 'The isolated GUI session could not finish safely.' } }); return }
    }
    if (url.pathname === `${PAIR_BASE}/approve` && req.method === 'GET') {
      if (!pair.approvalPage(url.searchParams.get('id'))) { reply(res, 410, { error: { code: 'PAIRING_EXPIRED', message: 'This approval expired.' } }); return }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff' })
      res.end(APPROVAL_HTML.replace('{{EXTENSION_ORIGIN}}', config.extensionOrigin)); return
    }
    if (url.pathname === `${PAIR_BASE}/approval.js` && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      res.end(APPROVAL_JS); return
    }
    if (url.pathname === `${PAIR_BASE}/decision` && req.method === 'POST') {
      if (req.headers.origin !== localOrigin || req.headers['content-type'] !== 'application/json') { reply(res, 403, { error: { code: 'FORBIDDEN', message: 'Open the trusted local approval page.' } }); return }
      try { const result = await pair.decide(await readBody(req, 2048)); reply(res, result.status, result.body) }
      catch { reply(res, 400, { error: { code: 'INVALID_REQUEST', message: 'This approval could not be processed.' } }) }
      return
    }
    if (req.headers.origin !== config.extensionOrigin) { reply(res, 403, { error: { code: 'FORBIDDEN', message: 'This extension is not authorized.' } }); return }
    res.setHeader('Access-Control-Allow-Origin', config.extensionOrigin)
    res.setHeader('Vary', 'Origin')
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '600', 'Cache-Control': 'no-store' })
      res.end(); return
    }
    if (url.pathname === `${PAIR_BASE}/start` && req.method === 'POST') {
      const result = await pair.start(); reply(res, result.status, result.body); return
    }
    if (url.pathname === `${PAIR_BASE}/status` && req.method === 'POST') {
      if (req.headers['content-type'] !== 'application/json') { reply(res, 415, { error: { code: 'INVALID_CONTENT_TYPE', message: 'Send a JSON pairing request.' } }); return }
      try {
        const body = await readBody(req, 512) as { id?: unknown }
        const result = pair.status(typeof body?.id === 'string' ? body.id : null)
        reply(res, result.status, result.body)
      } catch { reply(res, 400, { error: { code: 'INVALID_REQUEST', message: 'The pairing request is invalid.' } }) }
      return
    }
    const guiAction = url.pathname.match(/^\/v1\/classroom-java-tester\/gui\/sessions\/([a-f0-9]{32})\/(status|stop)$/)
    if (!['/v1/classroom-java-tester/run', '/v1/classroom-java-tester/run-project', '/v1/classroom-java-tester/connection', '/v1/classroom-java-tester/disconnect', `${GUI_BASE}/sessions`, `${GUI_BASE}/run-project`].includes(url.pathname) && !guiAction) {
      reply(res, 404, { error: { code: 'NOT_FOUND', message: 'Tester endpoint not found.' } }); return
    }
    const token = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : ''
    let authenticated = false
    try { authenticated = await store.matches(token) }
    catch { reply(res, 503, { error: { code: 'TESTER_UNAVAILABLE', message: 'The local tester pairing state is unavailable.' } }); return }
    if (!authenticated) { reply(res, 401, { error: { code: 'UNAUTHORIZED', message: 'Connect to the local tester.' } }); return }
    if (url.pathname === '/v1/classroom-java-tester/connection' && req.method === 'POST') { reply(res, 200, { connected: true }); return }
    if (url.pathname === '/v1/classroom-java-tester/disconnect' && req.method === 'POST') {
      try { await options.gui?.stop(); await store.clear(); pair.reset(); reply(res, 200, { connected: false }) }
      catch { reply(res, 503, { error: { code: 'TESTER_UNAVAILABLE', message: 'Could not revoke the local tester connection.' } }) }
      return
    }
    if (guiAction && req.method === 'POST' && options.gui) {
      try {
        const id = guiAction[1]!
        if (guiAction[2] === 'stop') await options.gui.stop(id)
        reply(res, 200, { status: options.gui.status(id) })
      } catch { reply(res, 503, { error: { code: 'GUI_UNAVAILABLE', message: 'The isolated GUI session could not finish safely.' } }) }
      return
    }
    if (url.pathname === `${GUI_BASE}/sessions` && req.method === 'POST' && options.gui) {
      try { reply(res, 201, await options.gui.create()) }
      catch (error) {
        if (error instanceof Error && error.message === 'GUI_BUSY') reply(res, 429, { error: { code: 'GUI_BUSY', message: 'An isolated GUI session is already running.' } })
        else reply(res, 503, { error: { code: 'GUI_UNAVAILABLE', message: 'The isolated GUI could not start safely.' } })
      }
      return
    }
    const guiProject = url.pathname === `${GUI_BASE}/run-project` && !!options.gui
    if (!['/v1/classroom-java-tester/run', '/v1/classroom-java-tester/run-project'].includes(url.pathname) && !guiProject || req.method !== 'POST') { reply(res, 404, { error: { code: 'NOT_FOUND', message: 'Tester endpoint not found.' } }); return }
    if (guiProject && options.gui!.isBusy()) { reply(res, 429, { error: { code: 'GUI_BUSY', message: 'An isolated GUI session is already running.' } }); return }
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
      reply(res, 415, { error: { code: 'INVALID_CONTENT_TYPE', message: 'Send a JSON tester request.' } }); return
    }
    const controller = new AbortController()
    res.once('close', () => { if (!res.writableEnded) controller.abort() })
    try {
      const project = url.pathname === '/v1/classroom-java-tester/run-project' || guiProject
      const body = await readBody(req, project ? MAX_PROJECT_REQUEST_BYTES : MAX_REQUEST_BYTES)
      const result = guiProject ? await service.runGuiProject(parseProjectRequest(body), controller.signal, options.gui!) :
        project ? await service.runProject(parseProjectRequest(body), controller.signal) :
        await service.run(parseTesterRequest(body), controller.signal)
      if (!res.destroyed) reply(res, 200, result)
    } catch (error) {
      if (res.destroyed) return
      if (error instanceof TesterBusyError) { reply(res, 429, { error: { code: 'TESTER_BUSY', message: error.message } }); return }
      if (error instanceof Error && error.message === 'GUI_BUSY') { reply(res, 429, { error: { code: 'GUI_BUSY', message: 'An isolated GUI session is already running.' } }); return }
      if (error instanceof TesterInputError) {
        reply(res, error.code === 'REQUEST_TOO_LARGE' ? 413 : error.code === 'INVALID_REQUEST' ? 400 : 422,
          { error: { code: error.code, message: error.message } }); return
      }
      reply(res, 503, { error: { code: 'TESTER_UNAVAILABLE', message: 'The Java tester could not finish safely. Check the local service and try again.' } })
    }
  })
  if (options.gui) guiViewer = attachGuiViewer(server, options.gui, () => config.port)
  return server
}
