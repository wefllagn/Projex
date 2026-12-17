import { expect, it } from 'vitest'
import { createTesterService } from './tester-service.js'
import type { JavaRunner } from '../infrastructure/java/java-runner.js'
import type { ProjectRequest } from './project-contract.js'

const input: ProjectRequest = { files: [{ relativePath: 'Main.java', source: 'class Main {}', sha256: '0'.repeat(64), size: 13 }],
  manifestSha256: '1'.repeat(64), mainClass: 'Main', stdin: '' }
const result = (extra = {}) => ({ exitCode: 1, stdout: '', stderr: '', timedOut: false,
  outputLimited: false, durationMs: 10, ...extra })

it('reports a project compile timeout without checking or running the Main class', async () => {
  const runner = { executeProjectInteractive: async () => ({ compilation: result({ timedOut: true }),
    entryStatus: 'NOT_CHECKED', execution: null }) } as unknown as Pick<JavaRunner, 'executeInteractive' | 'executeProjectInteractive'>
  expect(await createTesterService(runner).runProject(input, new AbortController().signal)).toMatchObject({
    compileStatus: 'TIMEOUT', entryStatus: 'NOT_CHECKED', runtimeStatus: 'NOT_RUN' })
})
