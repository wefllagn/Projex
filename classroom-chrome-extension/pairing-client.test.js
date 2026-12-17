import test from 'node:test'
import assert from 'node:assert/strict'
import { checkConnection, clearConnection, connect, disconnect, loadConnection, saveConnection } from './pairing-client.js'

test('extension remembers approved connection locally across panel loads and clears it on revoke', async () => {
  let data = {}
  let accessLevel
  const storage = {
    setAccessLevel: async value => { accessLevel = value.accessLevel },
    get: async () => data,
    set: async value => { data = { ...data, ...value } },
    remove: async key => { delete data[key] },
  }
  const origin = 'http://127.0.0.1:4317'
  const connection = { origin, token: 'a'.repeat(64) }
  await saveConnection(connection, storage)
  assert.equal(accessLevel, 'TRUSTED_CONTEXTS')
  assert.deepEqual(await loadConnection(origin, storage), connection)
  assert.equal(await loadConnection('https://other.example', storage), null)
  assert.deepEqual(await checkConnection(origin, connection.token, async (url, options) => {
    assert.equal(url, `${origin}/v1/classroom-java-tester/connection`)
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.Authorization, `Bearer ${connection.token}`)
    return { ok: true, json: async () => ({ connected: true }) }
  }), { connected: true })
  await disconnect(origin, connection.token, async () => ({ ok: true, json: async () => ({ connected: false }) }))
  await clearConnection(storage)
  assert.equal(await loadConnection(origin, storage), null)
})

test('first connection polls for explicit approval and exposes safe denial', async () => {
  const origin = 'http://127.0.0.1:4317'
  let polls = 0
  const approved = await connect(origin, { wait: async () => {}, fetcher: async (url, options) => {
    if (url.endsWith('/start')) return { ok: true, json: async () => ({ id: 'request' }) }
    assert.equal(url, `${origin}/v1/classroom-java-tester/pair/status`)
    assert.equal(options.method, 'POST')
    assert.equal(options.headers['Content-Type'], 'application/json')
    assert.deepEqual(JSON.parse(options.body), { id: 'request' })
    polls++
    return { ok: true, json: async () => polls === 1 ? ({ state: 'PENDING' }) : ({ state: 'CONNECTED', token: 'b'.repeat(64) }) }
  } })
  assert.deepEqual(approved, { origin, token: 'b'.repeat(64) })
  await assert.rejects(connect(origin, { wait: async () => {}, fetcher: async url =>
    url.endsWith('/start') ? ({ ok: true, json: async () => ({ id: 'request' }) }) :
      ({ ok: false, json: async () => ({ error: { message: 'Connection was denied.' } }) }) }), /denied/)
})
