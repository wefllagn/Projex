import { afterAll, beforeAll, expect, it } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { createJavaRunner } from '../../src/infrastructure/java/java-runner.js'
import { verifyJavaContainerHost } from '../../src/infrastructure/java/java-container.js'
import { verifyJavaContainerBoundaries } from '../../src/infrastructure/java/java-isolation-verifier.js'
import { createTesterServer, type TesterConfig } from '../../src/classroom-tester/tester-server.js'
import { manifestHash } from '../../src/classroom-tester/project-contract.js'

const extensionOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'
const pairingSecret = 'synthetic-integration-pairing-code-1234567890'
let server: Server
let jobRoot: string
let endpoint: string
let projectEndpoint: string
let token: string

const request = (source: string, stdin = '') => ({ filename: 'Main.java', sourceBase64: Buffer.from(source).toString('base64'),
  sha256: createHash('sha256').update(source).digest('hex'), stdin })

function projectRequest(rows: { relativePath: string; source: string }[], mainClass: string, stdin = '') {
  const files = rows.map(row => { const bytes = Buffer.from(row.source); return { relativePath: row.relativePath,
    sourceBase64: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length } })
  return { files: files.map(({ size: _size, ...rest }) => rest), manifestSha256: manifestHash(files), mainClass, stdin }
}

async function post(body: unknown) {
  return fetch(endpoint, { method: 'POST', headers: { Origin: extensionOrigin, Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

beforeAll(async () => {
  // This dedicated process has no database configuration or academic service imports.
  expect(process.env.DATABASE_URL).toBeUndefined()
  const image = process.env.JAVA_DOCKER_IMAGE!
  const container = { executable: '/usr/bin/docker', image }
  await verifyJavaContainerHost(container)
  jobRoot = await mkdtemp(path.join(tmpdir(), 'origin-classroom-tester-'))
  const runner = createJavaRunner({ container, javaExecutable: 'java', javacExecutable: 'javac', release: 17,
    jobRoot, compileTimeoutMs: 10_000, testTimeoutMs: 3_000, outputLimitBytes: 65_536, memoryLimitMb: 64 })
  await verifyJavaContainerBoundaries(runner)
  const config: TesterConfig = { port: 4317, extensionOrigin, pairingSecret, stateDir: jobRoot,
    dockerExecutable: container.executable, image, jobRoot }
  server = createTesterServer(config, runner, { openApproval: async () => {} })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  config.port = (server.address() as AddressInfo).port
  endpoint = `http://127.0.0.1:${config.port}/v1/classroom-java-tester/run`
  projectEndpoint = `http://127.0.0.1:${config.port}/v1/classroom-java-tester/run-project`
  const base = `http://127.0.0.1:${config.port}/v1/classroom-java-tester`
  const started = await fetch(`${base}/pair/start`, { method: 'POST', headers: { Origin: extensionOrigin } })
  const id = (await started.json()).id
  const approved = await fetch(`${base}/pair/decision`, { method: 'POST', headers: {
    Origin: `http://127.0.0.1:${config.port}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ id, secret: pairingSecret, decision: 'approve' }) })
  expect(approved.status).toBe(200)
  token = (await (await fetch(`${base}/pair/status`, { method: 'POST', headers: { Origin: extensionOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }) })).json()).token
}, 30_000)

async function postProject(body: unknown) {
  return fetch(projectEndpoint, { method: 'POST', headers: { Origin: extensionOrigin, Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()))
  if (jobRoot) await rm(jobRoot, { recursive: true, force: true })
})

it('runs a valid standalone Java file through authenticated loopback HTTP and Docker', async () => {
  const response = await post(request('public class Main { public static void main(String[] a) { System.out.println("hello"); } }'))
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ compileStatus: 'SUCCESS', runtimeStatus: 'SUCCESS', stdout: 'hello\n' })
}, 20_000)

it('returns compiler diagnostics and does not execute a compilation error', async () => {
  const response = await post(request('public class Main { public static void main(String[] a) { System.out.println( } }'))
  const result = await response.json()
  expect(result.compileStatus).toBe('ERROR')
  expect(result.runtimeStatus).toBe('NOT_RUN')
  expect(result.compilerDiagnostics).toContain('error:')
}, 20_000)

it('returns bounded stderr for a runtime error', async () => {
  const response = await post(request('public class Main { public static void main(String[] a) { throw new RuntimeException("synthetic"); } }'))
  const result = await response.json()
  expect(result.compileStatus).toBe('SUCCESS')
  expect(result.runtimeStatus).toBe('ERROR')
  expect(result.stderr).toContain('synthetic')
}, 20_000)

it('passes optional stdin to Scanner', async () => {
  const response = await post(request('import java.util.Scanner; public class Main { public static void main(String[] a) { Scanner s = new Scanner(System.in); System.out.println(s.nextInt() + s.nextInt()); } }', '8 5\n'))
  expect(await response.json()).toMatchObject({ compileStatus: 'SUCCESS', runtimeStatus: 'SUCCESS', stdout: '13\n' })
}, 20_000)

it('enforces the three-second runtime limit', async () => {
  const response = await post(request('public class Main { public static void main(String[] a) { while (true) { Thread.onSpinWait(); } } }'))
  expect(await response.json()).toMatchObject({ compileStatus: 'SUCCESS', runtimeStatus: 'TIMEOUT' })
}, 20_000)

it('bounds excessive standard output', async () => {
  const response = await post(request('public class Main { public static void main(String[] a) { while (true) { System.out.println("OUTPUT_LIMIT_PROBE_0123456789"); } } }'))
  expect(await response.json()).toMatchObject({ compileStatus: 'SUCCESS', runtimeStatus: 'OUTPUT_LIMIT' })
}, 20_000)

it('rejects oversize, mismatch, and malformed requests without academic records', async () => {
  expect((await post(request('x'.repeat(102_401)))).status).toBe(422)
  expect((await post(request('public class Main {}', 'x'.repeat(20_001)))).status).toBe(422)
  expect((await post({ ...request('public class Main {}'), sha256: '0'.repeat(64) })).status).toBe(422)
  expect((await post({ invalid: true })).status).toBe(400)
  expect(process.env.DATABASE_URL).toBeUndefined()
}, 20_000)

it('bounds concurrent execution to one active request', async () => {
  const first = post(request('public class Main { public static void main(String[] a) { while (true) { Thread.onSpinWait(); } } }'))
  await new Promise(resolve => setTimeout(resolve, 500))
  expect((await post(request('public class Main {}'))).status).toBe(429)
  expect((await first).status).toBe(200)
}, 20_000)

it('compiles a nested default-package project and runs only the selected Main class', async () => {
  const response = await postProject(projectRequest([
    { relativePath: 'src/Main.java', source: 'public class Main { public static void main(String[] a) { System.out.println(Helper.value()); } }' },
    { relativePath: 'src/Helper.java', source: 'class Helper { static String value() { return "project-ok"; } }' },
    { relativePath: 'src/Other.java', source: 'class Other { public static void main(String[] a) { System.out.println("wrong"); } }' },
  ], 'Main'))
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ compileStatus: 'SUCCESS', entryStatus: 'VALID', runtimeStatus: 'SUCCESS', stdout: 'project-ok\n' })
}, 30_000)

it('compiles named packages and duplicate filenames in different packages with stdin', async () => {
  const response = await postProject(projectRequest([
    { relativePath: 'src/main/java/com/student/Main.java', source: 'package com.student; import java.util.Scanner; public class Main { public static void main(String[] a) { System.out.println(new Scanner(System.in).nextInt() + Helper.number()); } }' },
    { relativePath: 'src/main/java/com/student/Helper.java', source: 'package com.student; class Helper { static int number() { return 5; } }' },
    { relativePath: 'src/main/java/com/other/Main.java', source: 'package com.other; public class Main { public static void main(String[] a) { System.out.println("wrong"); } }' },
  ], 'com.student.Main', '8\n'))
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ compileStatus: 'SUCCESS', entryStatus: 'VALID', runtimeStatus: 'SUCCESS', stdout: '13\n' })
}, 30_000)

it('distinguishes missing class, no valid main, and compile errors elsewhere', async () => {
  const rows = [{ relativePath: 'Main.java', source: 'public class Main {}' }]
  expect(await (await postProject(projectRequest(rows, 'Missing'))).json()).toMatchObject({ entryStatus: 'NOT_FOUND', runtimeStatus: 'NOT_RUN' })
  expect(await (await postProject(projectRequest(rows, 'Main'))).json()).toMatchObject({ entryStatus: 'NO_MAIN', runtimeStatus: 'NOT_RUN' })
  const error = await (await postProject(projectRequest([
    { relativePath: 'Main.java', source: 'public class Main { public static void main(String[] a) {} }' },
    { relativePath: 'Broken.java', source: 'class Broken { this is invalid }' },
  ], 'Main'))).json()
  expect(error).toMatchObject({ compileStatus: 'ERROR', entryStatus: 'NOT_CHECKED', runtimeStatus: 'NOT_RUN' })
}, 60_000)

it('keeps project errors, time and output bounded without academic database access', async () => {
  const runtimeError = await (await postProject(projectRequest([{ relativePath: 'Main.java',
    source: 'public class Main { public static void main(String[] a) { throw new RuntimeException("synthetic-project"); } }' }], 'Main'))).json()
  expect(runtimeError).toMatchObject({ runtimeStatus: 'ERROR' })
  const timeout = await (await postProject(projectRequest([{ relativePath: 'Main.java',
    source: 'public class Main { public static void main(String[] a) { while(true) Thread.onSpinWait(); } }' }], 'Main'))).json()
  expect(timeout).toMatchObject({ runtimeStatus: 'TIMEOUT' })
  const output = await (await postProject(projectRequest([{ relativePath: 'Main.java',
    source: 'public class Main { public static void main(String[] a) { while(true) System.out.println("OUTPUT_LIMIT_PROBE_0123456789"); } }' }], 'Main'))).json()
  expect(output).toMatchObject({ runtimeStatus: 'OUTPUT_LIMIT' })
  expect(process.env.DATABASE_URL).toBeUndefined()
}, 90_000)

it('starts the dedicated tester entrypoint with its isolation gate before serving loopback requests', async () => {
  const portServer = createNetServer()
  await new Promise<void>(resolve => portServer.listen(0, '127.0.0.1', resolve))
  const port = (portServer.address() as AddressInfo).port
  await new Promise<void>(resolve => portServer.close(() => resolve()))
  const approvalSecret = randomBytes(32).toString('hex')
  const child = spawn(path.resolve('node_modules/.bin/tsx'), ['src/scripts/start-classroom-tester.ts'], {
    cwd: process.cwd(), env: { ...process.env, CLASSROOM_TESTER_PORT: String(port),
      CLASSROOM_TESTER_EXTENSION_ORIGIN: extensionOrigin, CLASSROOM_TESTER_PAIRING_SECRET: approvalSecret,
      CLASSROOM_TESTER_STATE_DIR: jobRoot,
      JAVA_DOCKER_EXECUTABLE: '/usr/bin/docker', JAVA_JOB_ROOT: jobRoot, JAVA_DOCKER_IMAGE: process.env.JAVA_DOCKER_IMAGE! },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Tester startup timed out')), 15_000)
      child.stdout.on('data', data => {
        if (String(data).includes('Classroom Java tester ready on 127.0.0.1')) { clearTimeout(timeout); resolve() }
      })
      child.once('error', reject)
      child.once('exit', code => reject(new Error(`Tester exited before ready: ${code}`)))
    })
    const response = await fetch(`http://127.0.0.1:${port}/v1/classroom-java-tester/run`, {
      method: 'POST', headers: { Origin: extensionOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify(request('public class Main { public static void main(String[] a) { System.out.println("entrypoint"); } }')),
    })
    expect(response.status).toBe(401)
  } finally {
    child.kill('SIGTERM')
    await new Promise<void>(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', () => resolve()) })
  }
}, 30_000)
