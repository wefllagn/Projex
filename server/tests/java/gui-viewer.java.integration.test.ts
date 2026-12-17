import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { type Server } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { WebSocket } from 'ws'
import { createGuiSessionManager } from '../../src/classroom-tester/gui-session.js'
import { createTesterServer, type TesterConfig } from '../../src/classroom-tester/tester-server.js'
import { manifestHash } from '../../src/classroom-tester/project-contract.js'
import { createJavaRunner } from '../../src/infrastructure/java/java-runner.js'

const exec = promisify(execFile)
const extensionOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'
const credential = 'c'.repeat(64)
const javaImage = process.env.CLASSROOM_GUI_JAVA_IMAGE
const displayImage = process.env.CLASSROOM_GUI_DISPLAY_IMAGE
let server: Server
let jobRoot: string
let port: number
let base: string
let manager: ReturnType<typeof createGuiSessionManager>

beforeAll(async () => {
  if (!javaImage || !displayImage) return
  expect(process.platform).toBe('linux')
  expect(process.getuid?.()).not.toBe(0)
  expect(process.env.DATABASE_URL).toBeUndefined()
  jobRoot = await mkdtemp(path.join(tmpdir(), 'origin-gui-viewer-real-'))
  const reservation = createNetServer()
  await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
  port = (reservation.address() as { port: number }).port
  await new Promise<void>(resolve => reservation.close(() => resolve()))
  manager = createGuiSessionManager({ dockerExecutable: '/usr/bin/docker', javaImage, displayImage,
    jobRoot, port, sessionLimitMs: 12_000, idleLimitMs: 20_000 })
  const config: TesterConfig = { port, extensionOrigin, pairingSecret: 'synthetic-gui-test-pairing-secret-1234567890',
    stateDir: jobRoot, dockerExecutable: '/usr/bin/docker', image: javaImage, jobRoot }
  const projectRunner = createJavaRunner({ container: { executable: '/usr/bin/docker', image: javaImage },
    javaExecutable: 'java', javacExecutable: 'javac', release: 17, jobRoot, compileTimeoutMs: 10_000,
    testTimeoutMs: 3_000, outputLimitBytes: 65_536, memoryLimitMb: 64 })
  server = createTesterServer(config, { executeInteractive: async () => { throw new Error('console execution must not run') },
    executeProjectInteractive: projectRunner.executeProjectInteractive }, {
    gui: manager, store: { matches: async token => token === credential, save: async () => {}, clear: async () => {} },
  })
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${port}/v1/classroom-java-tester/gui`
}, 30_000)

afterAll(async () => {
  if (manager) await manager.stop()
  if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
  if (jobRoot) await rm(jobRoot, { recursive: true, force: true })
})

async function create() {
  const response = await fetch(`${base}/sessions`, { method: 'POST', headers: { Origin: extensionOrigin,
    Authorization: `Bearer ${credential}` } })
  expect(response.status).toBe(201)
  return response.json() as Promise<{ id: string; viewerUrl: string; expiresAt: number }>
}
async function waitForClean() {
  for (let index = 0; index < 40; index++) {
    const { stdout } = await exec('/usr/bin/docker', ['ps', '-a', '--filter', 'label=origin.managed=java-gui', '--format', '{{.Names}}'])
    if (!stdout.trim() && !(await readdir(jobRoot)).length) return true
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return false
}

it.skipIf(!javaImage || !displayImage)('relays a private real-container RFB display through authenticated loopback WebSocket, then cleans on disconnect', async () => {
  const session = await create()
  expect((await fetch(`${base}/sessions`, { method: 'POST', headers: { Origin: extensionOrigin,
    Authorization: `Bearer ${credential}` } })).status).toBe(429)
  const { stdout } = await exec('/usr/bin/docker', ['ps', '--filter', 'label=origin.managed=java-gui', '--format', '{{.ID}}'])
  const containers = stdout.trim().split('\n').filter(Boolean)
  expect(containers.length).toBe(2)
  for (const container of containers) {
    const inspected = JSON.parse((await exec('/usr/bin/docker', ['inspect', container, '--format', '{{json .}}'])).stdout)
    expect(inspected.State.Running).toBe(true)
    expect(inspected.HostConfig.NetworkMode).toBe('none')
    expect(inspected.HostConfig.ReadonlyRootfs).toBe(true)
    expect(inspected.HostConfig.CapDrop).toContain('ALL')
    expect(inspected.HostConfig.SecurityOpt).toContain('apparmor=docker-default')
    expect(inspected.HostConfig.Memory).toBe(268435456)
    expect(inspected.HostConfig.PidsLimit).toBe(64)
    if (inspected.Config.Image === javaImage) expect(inspected.Mounts.map((row: { Destination: string }) => row.Destination)).not.toContain('/viewer')
    if (inspected.Config.Image === displayImage) {
      expect(inspected.Config.Cmd).toContain('-rfbport')
      expect(inspected.Config.Cmd[inspected.Config.Cmd.indexOf('-rfbport') + 1]).toBe('-1')
      expect(inspected.Config.Cmd).toContain('-noclipboard')
      expect(inspected.Config.Cmd).toContain('-SendCutText=0')
      expect(inspected.Config.Cmd).toContain('-AcceptCutText=0')
    }
  }
  const first = await fetch(session.viewerUrl, { redirect: 'manual' })
  expect(first.status).toBe(200)
  const cookie = first.headers.get('set-cookie')?.split(';')[0]
  expect(cookie).toContain('OriginGuiViewer=')
  expect(await first.text()).toContain('Origin isolated GUI')
  const page = await fetch(`${base}/view?session=${session.id}`, { headers: { Cookie: cookie! } })
  expect(page.status).toBe(200)
  expect(await page.text()).toContain('Origin isolated GUI')
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/classroom-java-tester/gui/ws?session=${session.id}`, {
    headers: { Origin: `http://127.0.0.1:${port}`, Cookie: cookie! },
  })
  let pending = Buffer.alloc(0)
  let wake: (() => void) | null = null
  ws.on('message', data => { pending = Buffer.concat([pending, Buffer.from(data as ArrayBuffer)]); wake?.(); wake = null })
  async function take(length: number) {
    while (pending.length < length) {
      await Promise.race([new Promise<void>(resolve => { wake = resolve }),
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('RFB_FRAME_TIMEOUT')), 3000))])
    }
    const value = pending.subarray(0, length)
    pending = pending.subarray(length)
    return value
  }
  const greeting = await take(12)
  expect(greeting.toString()).toBe('RFB 003.008\n')
  ws.send(greeting)
  expect(await take(2)).toEqual(Buffer.from([1, 1]))
  ws.send(Buffer.from([1]))
  expect((await take(4)).readUInt32BE()).toBe(0)
  ws.send(Buffer.from([1]))
  const serverInit = await take(24)
  expect(serverInit.readUInt16BE(0)).toBe(1024)
  expect(serverInit.readUInt16BE(2)).toBe(768)
  ws.close()
  expect(await waitForClean()).toBe(true)
}, 30_000)

it.skipIf(!javaImage || !displayImage)('stops a real isolated session at its shorter test-only timeout and revokes the unused viewer link', async () => {
  const session = await create()
  for (let index = 0; index < 140; index++) {
    if (await waitForClean()) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  expect(await waitForClean()).toBe(true)
  expect((await fetch(session.viewerUrl)).status).toBe(403)
}, 30_000)

function projectRequest(rows: { relativePath: string; source: string }[], mainClass: string) {
  const files = rows.map(row => { const bytes = Buffer.from(row.source); return { relativePath: row.relativePath,
    sourceBase64: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length } })
  return { files: files.map(({ size: _size, ...rest }) => rest), manifestSha256: manifestHash(files), mainClass }
}

it.skipIf(!javaImage || !displayImage)('compiles real multi-file Swing project, validates explicit Main, then starts and stops only its isolated GUI', async () => {
  const sources = [
    { relativePath: 'src/demo/Main.java', source: `package demo;
import javax.swing.*;
public class Main { public static void main(String[] args) {
  SwingUtilities.invokeLater(() -> { JFrame frame = new JFrame("Project GUI");
    frame.add(new JLabel(Helper.message())); frame.setSize(350, 160); frame.setVisible(true); });
} }` },
    { relativePath: 'src/demo/Helper.java', source: 'package demo; class Helper { static String message() { return "Gate 3 project"; } }' },
  ]
  const post = (body: unknown) => fetch(`${base}/run-project`, { method: 'POST', headers: { Origin: extensionOrigin,
    Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const broken = await post(projectRequest([{ relativePath: 'Main.java', source: 'public class Main { broken }' }], 'Main'))
  expect(await broken.json()).toMatchObject({ compileStatus: 'ERROR', entryStatus: 'NOT_CHECKED', session: null })
  const missing = await post(projectRequest(sources, 'demo.Other'))
  expect(await missing.json()).toMatchObject({ compileStatus: 'SUCCESS', entryStatus: 'NOT_FOUND', session: null })
  expect(await waitForClean()).toBe(true)
  const launched = await post(projectRequest(sources, 'demo.Main'))
  expect(launched.status).toBe(200)
  const output = await launched.json() as { compileStatus: string; entryStatus: string; session: { id: string; viewerUrl: string } }
  expect(output).toMatchObject({ compileStatus: 'SUCCESS', entryStatus: 'VALID', session: { id: expect.any(String) } })
  expect(output.session.viewerUrl).toContain('/gui/view?session=')
  const { stdout } = await exec('/usr/bin/docker', ['ps', '--filter', 'label=origin.managed=java-gui', '--format', '{{.ID}}'])
  const containers = stdout.trim().split('\n').filter(Boolean)
  expect(containers).toHaveLength(2)
  for (const name of containers) {
    const item = JSON.parse((await exec('/usr/bin/docker', ['inspect', name, '--format', '{{json .}}'])).stdout)
    expect(item.HostConfig.NetworkMode).toBe('none')
    expect(item.HostConfig.SecurityOpt).toContain('apparmor=docker-default')
    if (item.Config.Image === javaImage) expect(item.Config.Cmd).toContain('demo.Main')
  }
  expect((await fetch(`${base}/sessions/${output.session.id}/status`, { method: 'POST', headers: { Origin: extensionOrigin,
    Authorization: `Bearer ${credential}` } })).status).toBe(200)
  const stopped = await fetch(`${base}/sessions/${output.session.id}/stop`, { method: 'POST', headers: { Origin: extensionOrigin,
    Authorization: `Bearer ${credential}` } })
  expect(await stopped.json()).toEqual({ status: 'ENDED' })
  expect(await waitForClean()).toBe(true)
  expect((await fetch(output.session.viewerUrl)).status).toBe(403)
}, 70_000)
