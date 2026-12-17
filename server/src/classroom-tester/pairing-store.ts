import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

function verifier(token: string) { return createHash('sha256').update(token).digest('hex') }

export interface PairingStore {
  matches(token: string): Promise<boolean>
  save(token: string): Promise<void>
  clear(): Promise<void>
}

export function createPairingStore(directory: string): PairingStore {
  const file = path.join(directory, 'pairing.json')
  async function prepare() {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const dirStat = await lstat(directory)
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink() ||
      (process.platform !== 'win32' && ((dirStat.mode & 0o077) !== 0 || dirStat.uid !== process.getuid?.()))) {
      throw new Error('PAIRING_STATE_UNSAFE')
    }
  }
  async function readVerifier(): Promise<string | null> {
    await prepare()
    let stat
    try { stat = await lstat(file) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    if (!stat.isFile() || stat.isSymbolicLink() ||
      (process.platform !== 'win32' && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()))) {
      throw new Error('PAIRING_STATE_UNSAFE')
    }
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || !('verifier' in parsed) ||
      typeof parsed.verifier !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.verifier)) throw new Error('PAIRING_STATE_UNSAFE')
    return parsed.verifier
  }
  return {
    async matches(token) {
      if (!/^[a-f0-9]{64}$/.test(token)) return false
      const expected = await readVerifier()
      if (!expected) return false
      return timingSafeEqual(Buffer.from(verifier(token), 'hex'), Buffer.from(expected, 'hex'))
    },
    async save(token) {
      await prepare()
      const temp = path.join(directory, `.pairing-${randomBytes(12).toString('hex')}`)
      try {
        await writeFile(temp, JSON.stringify({ verifier: verifier(token) }), { mode: 0o600, flag: 'wx' })
        await rename(temp, file)
        await chmod(file, 0o600)
      } finally { await rm(temp, { force: true }) }
    },
    async clear() { await prepare(); await rm(file, { force: true }) },
  }
}
