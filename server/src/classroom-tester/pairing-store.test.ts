import { afterEach, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createPairingStore } from './pairing-store.js'

let directory: string | undefined
afterEach(async () => { if (directory) await rm(directory, { recursive: true, force: true }); directory = undefined })

it.skipIf(process.platform === 'win32')('persists only an owner-readable verifier across tester restart and supports trusted reset', async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'origin-pairing-state-'))
  const token = 'a'.repeat(64)
  const first = createPairingStore(directory)
  await first.save(token)
  const file = path.join(directory, 'pairing.json')
  const state = await readFile(file, 'utf8')
  expect(state).not.toContain(token)
  expect((await stat(file)).mode & 0o077).toBe(0)
  const restarted = createPairingStore(directory)
  expect(await restarted.matches(token)).toBe(true)
  expect(await restarted.matches('b'.repeat(64))).toBe(false)
  await restarted.clear()
  expect(await first.matches(token)).toBe(false)
})
