import { afterEach, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createTesterServer, type TesterConfig } from './tester-server.js'
import { manifestHash } from './project-contract.js'
import type { GuiSessionManager } from './gui-session.js'
import type { JavaRunner } from '../infrastructure/java/java-runner.js'

const extensionOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'
const credential = 'c'.repeat(64)
const id = 'a'.repeat(32)
const source = 'public class Main { public static void main(String[] a) {} }'
const result = (exitCode = 0) => ({ exitCode, stdout: '', stderr: exitCode ? 'synthetic compile error' : '',
  timedOut: false, outputLimited: false, durationMs: 1 })
function request(code = source, mainClass = 'Main') {
  const file = { relativePath: 'src/Main.java', sourceBase64: Buffer.from(code).toString('base64'),
    sha256: createHash('sha256').update(code).digest('hex'), size: Buffer.byteLength(code) }
  return { files: [{ relativePath: file.relativePath, sourceBase64: file.sourceBase64, sha256: file.sha256 }],
    manifestSha256: manifestHash([file]), mainClass }
}

let server: Server | undefined
afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())) }
  server = undefined
})

it('requires pairing, validates the project, and creates a GUI only after successful compile and Main validation', async () => {
  let created = 0
  let active = false
  const gui = {
    isBusy: () => active,
    create: async () => { created++; active = true; return { id, viewerUrl: `http://127.0.0.1:4317/v1/classroom-java-tester/gui/view?session=${id}&ticket=${'b'.repeat(64)}`, expiresAt: Date.now() + 120_000 } },
    status: (value: string) => active && value === id ? 'ACTIVE' : 'ENDED',
    stop: async (value?: string) => { if (!value || value === id) active = false; return true },
  } as unknown as GuiSessionManager
  const runner = {
    executeInteractive: async () => ({ compilation: result(), execution: result() }),
    executeProjectInteractive: async (input: Parameters<JavaRunner['executeProjectInteractive']>[0],
      hooks: Parameters<JavaRunner['executeProjectInteractive']>[1]) => {
      if (input.files[0]?.source.includes('BROKEN')) return { compilation: result(1), entryStatus: 'NOT_CHECKED', execution: null }
      if (input.mainClass === 'Other') return { compilation: result(), entryStatus: 'NOT_FOUND', execution: null }
      await hooks.onPrepared?.('/tmp/synthetic-classes')
      return { compilation: result(), entryStatus: 'VALID', execution: null }
    },
  } as unknown as Pick<JavaRunner, 'executeInteractive' | 'executeProjectInteractive'>
  const config: TesterConfig = { port: 4317, extensionOrigin, pairingSecret: 'x'.repeat(32), stateDir: '/tmp/unused',
    dockerExecutable: '/usr/bin/docker', image: `sha256:${'d'.repeat(64)}`, jobRoot: '/tmp/unused' }
  server = createTesterServer(config, runner, { gui, store: { matches: async value => value === credential,
    save: async () => {}, clear: async () => {} } })
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
  config.port = (server.address() as AddressInfo).port
  const root = `http://127.0.0.1:${config.port}/v1/classroom-java-tester/gui`
  const post = (code: string, mainClass = 'Main', headers: Record<string, string> = {}) => fetch(`${root}/run-project`, {
    method: 'POST', headers: { Origin: extensionOrigin, Authorization: `Bearer ${credential}`,
      'Content-Type': 'application/json', ...headers }, body: JSON.stringify(request(code, mainClass)) })
  expect((await post(source, 'Main', { Authorization: 'Bearer invalid' })).status).toBe(401)
  expect((await post(source, 'Main', { Origin: 'https://classroom.google.com' })).status).toBe(403)
  expect((await post(source.replace('a) {}', 'a) { BROKEN }'))).status).toBe(200)
  expect(created).toBe(0)
  const missing = await post(source, 'Other')
  expect(await missing.json()).toMatchObject({ compileStatus: 'SUCCESS', entryStatus: 'NOT_FOUND', session: null })
  expect(created).toBe(0)
  const launched = await post(source)
  expect(launched.status).toBe(200)
  expect(await launched.json()).toMatchObject({ compileStatus: 'SUCCESS', entryStatus: 'VALID', session: { id } })
  expect(created).toBe(1)
  expect((await post(source)).status).toBe(429)
  const headers = { Origin: extensionOrigin, Authorization: `Bearer ${credential}` }
  expect(await (await fetch(`${root}/sessions/${id}/status`, { method: 'POST', headers })).json()).toEqual({ status: 'ACTIVE' })
  expect(await (await fetch(`${root}/sessions/${id}/stop`, { method: 'POST', headers })).json()).toEqual({ status: 'ENDED' })
  expect((await post(source)).status).toBe(200)
})
