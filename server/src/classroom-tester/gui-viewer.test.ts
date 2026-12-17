import { afterEach, describe, expect, it } from 'vitest'
import { type AddressInfo, createServer as createSocketServer, type Server as SocketServer } from 'node:net'
import { request as httpRequest, type Server } from 'node:http'
import { WebSocket } from 'ws'
import { createTesterServer, type TesterConfig } from './tester-server.js'
import { createViewerTicket } from './gui-ticket.js'
import type { GuiSessionManager } from './gui-session.js'

const extensionOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'
const id = 'a'.repeat(32)
const paired = 'b'.repeat(64)

describe('trusted loopback GUI viewer', () => {
  let server: Server | undefined
  let socketServer: SocketServer | undefined
  afterEach(async () => {
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())) }
    if (socketServer) await new Promise<void>(resolve => socketServer!.close(() => resolve()))
    server = undefined; socketServer = undefined
  })
  async function setup() {
    const ticket = createViewerTicket()
    let stopped = 0
    let redemptions = 0
    let active = true
    let unixPath = ''
    const manager = {
      create: async () => ({ id, viewerUrl: `http://127.0.0.1:${config.port}/v1/classroom-java-tester/gui/view?session=${id}&ticket=${ticket.ticket}`, expiresAt: Date.now() + 120_000 }),
      redeemTicket: (target: string, value: string) => { redemptions++; return active && target === id ? ticket.redeem(value) : null },
      authorized: (target: string, value: string) => active && target === id && ticket.authorized(value),
      claimViewer: (target: string, value: string) => active && target === id && ticket.claim(value) ? unixPath : null,
      sessionFor: (target: string) => active && target === id ? { vncSocket: unixPath } : null,
      attach: () => true, touch: () => undefined,
      stop: async () => { if (active) { active = false; stopped++; ticket.revoke() } return true },
      cleanupOnDisconnect: async () => { await manager.stop() },
    } as unknown as GuiSessionManager
    const config: TesterConfig = { port: 0, extensionOrigin, pairingSecret: 'x'.repeat(32), stateDir: '/tmp/gui-viewer-unit',
      dockerExecutable: '/usr/bin/docker', image: `sha256:${'c'.repeat(64)}`, jobRoot: '/tmp/gui-viewer-unit' }
    server = createTesterServer(config, { executeInteractive: async () => { throw new Error('must not execute') } }, {
      store: { matches: async value => value === paired, save: async () => {}, clear: async () => {} }, gui: manager,
    })
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
    config.port = (server.address() as AddressInfo).port
    const origin = `http://127.0.0.1:${config.port}`
    const root = `${origin}/v1/classroom-java-tester/gui`
    async function create() {
      return fetch(`${root}/sessions`, { method: 'POST', headers: { Origin: extensionOrigin, Authorization: `Bearer ${paired}` } })
    }
    async function redeem() {
      const result = await fetch(`${root}/view?session=${id}&ticket=${ticket.ticket}`, { redirect: 'manual' })
      return { result, cookie: result.headers.get('set-cookie')?.split(';')[0] ?? '' }
    }
    return { config, origin, root, ticket, manager, create, redeem, get stopped() { return stopped }, get redemptions() { return redemptions },
      async listenSocket(file: string) {
        unixPath = file
        socketServer = createSocketServer(socket => {
          socket.write('RFB 003.008\n')
          socket.on('data', data => socket.write(data))
        })
        await new Promise<void>(resolve => socketServer!.listen(file, resolve))
      } }
  }

  it('requires pairing for session creation and rejects a viewer cookie at execution endpoints', async () => {
    const f = await setup()
    expect((await fetch(`${f.root}/sessions`, { method: 'POST', headers: { Origin: extensionOrigin } })).status).toBe(401)
    expect((await fetch(`${f.root}/sessions`, { method: 'POST', headers: { Origin: 'https://classroom.google.com', Authorization: `Bearer ${paired}` } })).status).toBe(403)
    expect((await f.create()).status).toBe(201)
    const { cookie } = await f.redeem()
    expect((await fetch(`${f.origin}/v1/classroom-java-tester/run`, { method: 'POST', headers: { Origin: extensionOrigin, Cookie: cookie } })).status).toBe(401)
  })

  it('rejects missing, invalid, wrong-session, wrong-Host, wrong-Origin and replayed viewer links', async () => {
    const f = await setup()
    expect((await fetch(`${f.root}/view?session=${id}`)).status).toBe(403)
    expect((await fetch(`${f.root}/view?session=${id}&ticket=${'0'.repeat(64)}`)).status).toBe(403)
    expect((await fetch(`${f.root}/view?session=${'f'.repeat(32)}&ticket=${f.ticket.ticket}`)).status).toBe(403)
    expect((await fetch(`${f.root}/view?session=${id}&ticket=${f.ticket.ticket}`, { headers: { Origin: 'https://evil.invalid' } })).status).toBe(403)
    expect(f.redemptions, 'wrong Origin must not redeem').toBe(2)
    const wrongHost = await new Promise<number>((resolve, reject) => {
      httpRequest(`${f.root}/view?session=${id}&ticket=${f.ticket.ticket}`, { headers: { Host: 'evil.invalid' } }, response => {
        resolve(response.statusCode ?? 0); response.resume()
      }).on('error', reject).end()
    })
    expect(wrongHost).toBe(403)
    expect(f.redemptions, 'wrong Host must not redeem').toBe(2)
    const { result, cookie } = await f.redeem()
    expect(result.status, await result.text()).toBe(200)
    expect(cookie).toContain('OriginGuiViewer=')
    expect(result.headers.get('set-cookie')).toContain('HttpOnly; SameSite=Strict')
    expect(result.headers.get('referrer-policy')).toBe('no-referrer')
    const viewerCode = await fetch(`${f.root}/viewer.js`)
    expect(viewerCode.status).toBe(200)
    expect(await viewerCode.text()).toContain('history.replaceState')
    const vncCode = await fetch(`${f.root}/vendor/core/rfb.js`)
    expect(vncCode.status).toBe(200)
    expect(await vncCode.text()).toContain('class RFB')
    expect((await fetch(`${f.root}/view?session=${id}&ticket=${f.ticket.ticket}`)).status).toBe(403)
    expect((await fetch(`${f.root}/view?session=${id}`)).status).toBe(403)
    expect((await fetch(`${f.root}/view?session=${id}`, { headers: { Cookie: cookie } })).status).toBe(200)
    expect((await fetch(`${f.root}/stop?session=${id}`, { method: 'POST', headers: { Cookie: cookie, Origin: 'https://evil.invalid' } })).status).toBe(403)
    expect((await fetch(`${f.root}/stop?session=${id}`, { method: 'POST', headers: { Cookie: cookie, Origin: f.origin } })).status).toBe(200)
    expect(f.stopped).toBe(1)
  })

  it('rejects direct and cross-session WebSocket attempts, relays only the selected Unix socket, then cleans on disconnect', async () => {
    const f = await setup()
    const file = `/tmp/origin-gui-viewer-unit-${process.pid}-${Date.now()}.sock`
    await f.listenSocket(file)
    const endpoint = f.root.replace('http:', 'ws:') + `/ws?session=${id}`
    const refused = (url: string, headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(url, { headers })
      ws.once('unexpected-response', (_req, response) => { resolve(response.statusCode ?? 0); response.resume() })
      ws.once('error', reject)
    })
    expect(await refused(endpoint, { Origin: f.origin })).toBe(403)
    const { cookie } = await f.redeem()
    expect(await refused(endpoint, { Origin: 'https://evil.invalid', Cookie: cookie })).toBe(403)
    expect(await refused(endpoint, { Origin: f.origin, Host: 'evil.invalid', Cookie: cookie })).toBe(403)
    expect(await refused(endpoint.replace(id, 'f'.repeat(32)), { Origin: f.origin, Cookie: cookie })).toBe(403)
    const ws = new WebSocket(endpoint, { headers: { Origin: f.origin, Cookie: cookie } })
    const greeting = await new Promise<Buffer>((resolve, reject) => {
      ws.once('message', data => resolve(Buffer.from(data as ArrayBuffer)))
      ws.once('error', reject)
    })
    expect(greeting.toString()).toBe('RFB 003.008\n')
    expect(await refused(endpoint, { Origin: f.origin, Cookie: cookie })).toBe(403)
    ws.close()
    await new Promise<void>(resolve => setTimeout(resolve, 50))
    expect(f.stopped).toBe(1)
    expect(await refused(endpoint, { Origin: f.origin, Cookie: cookie })).toBe(403)
  })
})
