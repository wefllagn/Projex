import { describe, expect, it } from 'vitest'
import { createPairing } from './pairing.js'
import type { PairingStore } from './pairing-store.js'

function fixture() {
  let time = 1000
  let saved = ''
  let approvalUrl = ''
  const store: PairingStore = { matches: async token => token === saved, save: async token => { saved = token }, clear: async () => { saved = '' } }
  const pair = createPairing(store, 'x'.repeat(32), async url => { approvalUrl = url }, 'http://127.0.0.1:4317', () => time)
  return { pair, store, get url() { return approvalUrl }, advance(ms: number) { time += ms } }
}

describe('one-time local approval', () => {
  it('requires explicit approval and cannot replay the challenge', async () => {
    const f = fixture()
    const started = await f.pair.start()
    const id = 'id' in started.body ? started.body.id as string : ''
    expect(started.status).toBe(202)
    expect(f.url).toContain(`${id}#`)
    expect(f.pair.status(id).body).toMatchObject({ state: 'PENDING' })
    expect((await f.pair.decide({ id, secret: 'wrong', decision: 'approve' })).status).toBe(410)
    expect((await f.pair.decide({ id, secret: 'x'.repeat(32), decision: 'approve' })).status).toBe(200)
    expect((await f.pair.decide({ id, secret: 'x'.repeat(32), decision: 'approve' })).status).toBe(410)
    const result = f.pair.status(id)
    expect(result.body).toMatchObject({ state: 'CONNECTED' })
    expect('token' in result.body && result.body.token).toMatch(/^[a-f0-9]{64}$/)
    expect(f.pair.status(id).status).toBe(404)
  })
  it('denies or expires without issuing a credential', async () => {
    const f = fixture()
    const start = await f.pair.start()
    const id = 'id' in start.body ? start.body.id as string : ''
    expect((await f.pair.decide({ id, secret: 'x'.repeat(32), decision: 'deny' })).status).toBe(200)
    expect(f.pair.status(id).status).toBe(403)
    const next = await f.pair.start()
    const nextId = 'id' in next.body ? next.body.id as string : ''
    f.advance(120_001)
    expect(f.pair.status(nextId).status).toBe(410)
    expect((await f.pair.decide({ id: nextId, secret: 'x'.repeat(32), decision: 'approve' })).status).toBe(410)
  })
  it('rate limits starts and invalid approval attempts', async () => {
    const f = fixture()
    for (let i = 0; i < 3; i++) {
      const start = await f.pair.start()
      const id = 'id' in start.body ? start.body.id as string : ''
      expect(start.status).toBe(202)
      expect((await f.pair.decide({ id, secret: 'x'.repeat(32), decision: 'deny' })).status).toBe(200)
      f.pair.status(id)
    }
    expect((await f.pair.start()).status).toBe(429)
  })
  it('allows only one approval while the credential is being stored', async () => {
    let release!: () => void
    const saving = new Promise<void>(resolve => { release = resolve })
    const store: PairingStore = { matches: async () => false, save: async () => { await saving }, clear: async () => {} }
    const pair = createPairing(store, 'x'.repeat(32), async () => {}, 'http://127.0.0.1:4317')
    const started = await pair.start()
    const id = 'id' in started.body ? started.body.id as string : ''
    const first = pair.decide({ id, secret: 'x'.repeat(32), decision: 'approve' })
    expect((await pair.decide({ id, secret: 'x'.repeat(32), decision: 'approve' })).status).toBe(410)
    expect((await pair.start()).status).toBe(429)
    release()
    expect((await first).status).toBe(200)
  })
})
