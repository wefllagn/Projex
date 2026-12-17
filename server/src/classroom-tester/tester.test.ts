import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { type AddressInfo } from 'node:net'
import { request as httpRequest, type Server } from 'node:http'
import { parseTesterRequest, TesterInputError, MAX_SOURCE_BYTES, MAX_STDIN_BYTES } from './contract.js'
import { createTesterServer, loadTesterConfig, type TesterConfig } from './tester-server.js'
import type { PairingStore } from './pairing-store.js'
import type { JavaRunner } from '../infrastructure/java/java-runner.js'

const source = 'public class Main { public static void main(String[] args) { System.out.println("ok"); } }'
const origin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'
const secret = 'synthetic-test-pairing-code-1234567890'
const request = (text = source) => ({ filename: 'Main.java', sourceBase64: Buffer.from(text).toString('base64'),
  sha256: createHash('sha256').update(text).digest('hex'), stdin: '' })

function processResult(overrides: Record<string, unknown> = {}) {
  return { exitCode: 0, stdout: '', stderr: '', timedOut: false, outputLimited: false, durationMs: 12, ...overrides }
}

describe('Classroom tester request contract', () => {
  it('requires an exact extension origin, private pairing code, pinned image and absolute Linux paths', () => {
    const environment = { CLASSROOM_TESTER_EXTENSION_ORIGIN: origin, CLASSROOM_TESTER_PAIRING_SECRET: secret,
      JAVA_DOCKER_EXECUTABLE: '/usr/bin/docker', JAVA_DOCKER_IMAGE: `sha256:${'a'.repeat(64)}`, JAVA_JOB_ROOT: '/tmp/jobs' }
    expect(loadTesterConfig(environment)).toMatchObject({ port: 4317, extensionOrigin: origin })
    const generated = loadTesterConfig({ ...environment, CLASSROOM_TESTER_PAIRING_SECRET: undefined }).pairingSecret
    expect(generated).toMatch(/^[a-f0-9]{64}$/)
    expect(() => loadTesterConfig({ ...environment, CLASSROOM_TESTER_PAIRING_SECRET: 'short' })).toThrow()
    expect(() => loadTesterConfig({ ...environment, CLASSROOM_TESTER_EXTENSION_ORIGIN: 'https://classroom.google.com' })).toThrow()
    expect(() => loadTesterConfig({ ...environment, JAVA_DOCKER_IMAGE: 'origin-java:pilot' })).toThrow()
  })
  it('binds the exact bytes, hash, filename, and stdin', () => {
    expect(parseTesterRequest({ ...request(), stdin: '8 5\n' })).toMatchObject({ filename: 'Main.java', source, entryClassName: 'Main', stdin: '8 5\n' })
    const unicode = 'public class Main { String greeting = "kumusta é"; }\r\n'
    expect(Buffer.from(parseTesterRequest(request(unicode)).source, 'utf8')).toEqual(Buffer.from(unicode, 'utf8'))
  })
  it('rejects oversized source and stdin, hash mismatch, malformed body and unsupported structures', () => {
    expect(() => parseTesterRequest(request('x'.repeat(MAX_SOURCE_BYTES + 1)))).toThrow(TesterInputError)
    expect(() => parseTesterRequest({ ...request(), stdin: '😀'.repeat(MAX_STDIN_BYTES / 2) })).toThrow(/20,000/)
    expect(() => parseTesterRequest({ ...request(), sha256: '0'.repeat(64) })).toThrow(/changed/)
    expect(() => parseTesterRequest({ ...request(), extra: true })).toThrow(TesterInputError)
    expect(() => parseTesterRequest(request('package example; public class Main {}'))).toThrow(/Package/)
    expect(() => parseTesterRequest(request('public class Other {}'))).toThrow(/matching/)
    expect(() => parseTesterRequest(request('public class Main { String text = "\\u0070ackage"; }'))).toThrow(/Unicode/)
    expect(() => parseTesterRequest(request('// package example\npublic class Main {}'))).not.toThrow()
    expect(() => parseTesterRequest({ ...request(), filename: '../Main.java' })).toThrow(TesterInputError)
  })
})

describe('dedicated loopback HTTP tester', () => {
  let server: Server | undefined
  afterEach(async () => { if (server) await new Promise<void>(resolve => server!.close(() => resolve())); server = undefined })

  async function start(executeInteractive: JavaRunner['executeInteractive']) {
    const config: TesterConfig = { port: 4317, extensionOrigin: origin, pairingSecret: secret, stateDir: '/tmp/test-only',
      dockerExecutable: '/usr/bin/docker', image: `sha256:${'a'.repeat(64)}`, jobRoot: '/tmp/unused' }
    let saved = ''
    const store: PairingStore = { matches: async token => token === saved, save: async token => { saved = token }, clear: async () => { saved = '' } }
    let approvalUrl = ''
    server = createTesterServer(config, { executeInteractive }, { store, openApproval: async url => { approvalUrl = url } })
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
    config.port = (server.address() as AddressInfo).port
    const endpoint = `http://127.0.0.1:${config.port}/v1/classroom-java-tester/run`
    const root = `http://127.0.0.1:${config.port}/v1/classroom-java-tester`
    const begin = async () => fetch(`${root}/pair/start`, { method: 'POST', headers: { Origin: origin } })
    const decision = async (id: string, choice: 'approve' | 'deny' = 'approve', usedSecret = secret) =>
      fetch(`${root}/pair/decision`, { method: 'POST', headers: { Origin: `http://127.0.0.1:${config.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, secret: usedSecret, decision: choice }) })
    const started = await begin()
    expect(started.status).toBe(202)
    const id = (await started.json()).id as string
    expect(approvalUrl).toContain(id)
    expect((await decision(id)).status).toBe(200)
    const paired = await fetch(`${root}/pair/status`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })
    const token = (await paired.json()).token as string
    expect(token).toMatch(/^[a-f0-9]{64}$/)
    const post = (body: unknown, headers: Record<string, string> = {}) => fetch(endpoint, { method: 'POST',
      headers: { Origin: origin, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
    return { endpoint, post, root, token, config, begin, decision, id, approvalUrl }
  }

  it('requires exact extension origin and pairing code before accepting source', async () => {
    const { endpoint, post, root, token, id } = await start(async () => ({ compilation: processResult(), execution: processResult() }))
    expect((await fetch(endpoint, { method: 'POST', headers: { Origin: 'https://classroom.google.com', Authorization: `Bearer ${secret}` } })).status).toBe(403)
    expect((await fetch(`${root}/pair/start`, { method: 'POST', headers: { Origin: 'https://classroom.google.com' } })).status).toBe(403)
    expect((await fetch(`${root}/connection`, { method: 'POST', headers: { Origin: 'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', Authorization: `Bearer ${token}` } })).status).toBe(403)
    expect((await fetch(`${root}/pair/decision`, { method: 'POST', headers: { Origin: 'https://classroom.google.com', 'Content-Type': 'application/json' }, body: JSON.stringify({ id, secret, decision: 'approve' }) })).status).toBe(403)
    expect((await fetch(endpoint, { method: 'POST', headers: { Origin: origin } })).status).toBe(401)
    expect((await fetch(`${root}/pair/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })).status).toBe(403)
    expect((await fetch(`${root}/connection`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })).status).toBe(403)
    expect((await post(request(), { Authorization: 'Bearer wrong' })).status).toBe(401)
    const wrongHostStatus = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(endpoint, { method: 'POST', headers: { Origin: origin, Host: 'host.example.test', Authorization: `Bearer ${secret}` } }, response => {
        response.resume(); resolve(response.statusCode)
      })
      request.once('error', reject)
      request.end()
    })
    expect(wrongHostStatus).toBe(403)
    expect((await post(request())).status).toBe(200)
  })

  it('redeems an approved request only through origin-checked POST, then authenticates the connection', async () => {
    const config: TesterConfig = { port: 4317, extensionOrigin: origin, pairingSecret: secret, stateDir: '/tmp/test-only',
      dockerExecutable: '/usr/bin/docker', image: `sha256:${'a'.repeat(64)}`, jobRoot: '/tmp/unused' }
    let saved = ''
    const store: PairingStore = { matches: async token => token === saved, save: async token => { saved = token }, clear: async () => { saved = '' } }
    server = createTesterServer(config, { executeInteractive: async () => ({ compilation: processResult(), execution: processResult() }) },
      { store, openApproval: async () => {} })
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
    config.port = (server.address() as AddressInfo).port
    const base = `http://127.0.0.1:${config.port}/v1/classroom-java-tester`
    const started = await fetch(`${base}/pair/start`, { method: 'POST', headers: { Origin: origin } })
    const id = (await started.json()).id as string
    expect(started.status).toBe(202)
    const statusBody = JSON.stringify({ id })
    expect((await fetch(`${base}/pair/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: statusBody })).status).toBe(403)
    expect((await fetch(`${base}/pair/decision`, { method: 'POST', headers: { Origin: `http://127.0.0.1:${config.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, secret, decision: 'approve' }) })).status).toBe(200)
    expect((await fetch(`${base}/pair/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: statusBody })).status).toBe(403)
    const redeemed = await fetch(`${base}/pair/status`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: statusBody })
    const credential = (await redeemed.json()).token as string
    expect(credential).toMatch(/^[a-f0-9]{64}$/)
    expect((await fetch(`${base}/connection`, { method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${credential}` } })).status).toBe(200)
    expect((await fetch(`${base}/pair/status`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: statusBody })).status).toBe(404)
  })

  it('rejects replay and old credentials after revoke, then re-pairs', async () => {
    const { root, token, begin, decision, id } = await start(async () => ({ compilation: processResult(), execution: processResult() }))
    const auth = { Origin: origin, Authorization: `Bearer ${token}` }
    expect((await fetch(`${root}/connection`, { method: 'POST', headers: auth })).status).toBe(200)
    expect((await fetch(`${root}/pair/status`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })).status).toBe(404)
    expect((await decision(id)).status).toBe(410)
    expect((await fetch(`${root}/disconnect`, { method: 'POST', headers: auth })).status).toBe(200)
    expect((await fetch(`${root}/connection`, { method: 'POST', headers: auth })).status).toBe(401)
    const next = await begin()
    expect(next.status).toBe(202)
    const nextId = (await next.json()).id as string
    expect((await decision(nextId)).status).toBe(200)
    const nextToken = (await (await fetch(`${root}/pair/status`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: nextId }) })).json()).token
    expect(nextToken).not.toBe(token)
    expect((await fetch(`${root}/connection`, { method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${nextToken}` } })).status).toBe(200)
  })

  it('returns bounded structured compilation and runtime output without using academic services', async () => {
    const { post } = await start(async () => ({ compilation: processResult({ stderr: 'warning' }), execution: processResult({ stdout: 'ok\n' }) }))
    const response = await post(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ filename: 'Main.java', sha256: request().sha256,
      compileStatus: 'SUCCESS', compilerDiagnostics: 'warning', runtimeStatus: 'SUCCESS', stdout: 'ok\n' })
  })

  it('rejects malformed and mismatched requests without invoking the runner', async () => {
    let called = 0
    const { post } = await start(async () => { called++; return { compilation: processResult(), execution: processResult() } })
    expect((await post({ ...request(), sha256: '0'.repeat(64) })).status).toBe(422)
    expect((await post({ ...request(), unexpected: true })).status).toBe(400)
    expect(called).toBe(0)
  })

  it('rejects a second execution while the first is active', async () => {
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    let started!: () => void
    const running = new Promise<void>(resolve => { started = resolve })
    const { post } = await start(async () => { started(); await wait; return { compilation: processResult(), execution: processResult() } })
    const first = post(request())
    await running
    expect((await post(request())).status).toBe(429)
    release()
    expect((await first).status).toBe(200)
  })
})
