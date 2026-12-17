import { afterEach, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createTesterServer, type TesterConfig } from './tester-server.js'
import { manifestHash } from './project-contract.js'
import type { JavaRunner } from '../infrastructure/java/java-runner.js'

const origin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'
const token = 't'.repeat(64)
const source = 'public class Main { public static void main(String[] a) {} }'
const file = { relativePath: 'src/Main.java', sourceBase64: Buffer.from(source).toString('base64'),
  sha256: createHash('sha256').update(source).digest('hex'), size: Buffer.byteLength(source) }
const request = () => ({ files: [{ relativePath: file.relativePath, sourceBase64: file.sourceBase64, sha256: file.sha256 }],
  manifestSha256: manifestHash([file]), mainClass: 'Main', stdin: '' })
const processResult = (extra = {}) => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, outputLimited: false, durationMs: 1, ...extra })
let server: Server | undefined
afterEach(async () => { if (server) await new Promise<void>(resolve => server!.close(() => resolve())); server = undefined })

it('authenticates project requests, rejects malformed input, and bounds concurrent project executions', async () => {
  let started!: () => void
  const active = new Promise<void>(resolve => { started = resolve })
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  let called = 0
  const runner = {
    executeInteractive: async () => ({ compilation: processResult(), execution: processResult() }),
    executeProjectInteractive: async () => { called++; started(); await wait
      return { compilation: processResult(), entryStatus: 'VALID', execution: processResult({ resourceLimited: true }) } },
  } as unknown as Pick<JavaRunner, 'executeInteractive' | 'executeProjectInteractive'>
  const config: TesterConfig = { port: 4317, extensionOrigin: origin, pairingSecret: 'x'.repeat(32),
    stateDir: '/tmp/unused', dockerExecutable: '/usr/bin/docker', image: `sha256:${'a'.repeat(64)}`, jobRoot: '/tmp/unused' }
  server = createTesterServer(config, runner, { store: { matches: async value => value === token, save: async () => {}, clear: async () => {} },
    openApproval: async () => {} })
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
  config.port = (server.address() as AddressInfo).port
  const url = `http://127.0.0.1:${config.port}/v1/classroom-java-tester/run-project`
  const post = (body: unknown, headers: Record<string, string> = {}) => fetch(url, { method: 'POST', headers: {
    Origin: origin, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
  expect((await post(request(), { Origin: 'https://classroom.google.com' })).status).toBe(403)
  expect((await post(request(), { Authorization: 'Bearer wrong' })).status).toBe(401)
  expect((await post({ ...request(), extra: true })).status).toBe(400)
  expect((await post({ ...request(), files: [{ ...request().files[0], relativePath: '../Main.java' }] })).status).toBe(422)
  expect(called).toBe(0)
  const first = post(request())
  await active
  expect((await post(request())).status).toBe(429)
  const single = { filename: 'Main.java', sourceBase64: Buffer.from(source).toString('base64'),
    sha256: createHash('sha256').update(source).digest('hex'), stdin: '' }
  expect((await fetch(`http://127.0.0.1:${config.port}/v1/classroom-java-tester/run`, { method: 'POST',
    headers: { Origin: origin, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(single) })).status).toBe(429)
  release()
  const response = await first
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ manifestSha256: request().manifestSha256,
    mainClass: 'Main', entryStatus: 'VALID', runtimeStatus: 'RESOURCE_LIMIT' })
})
