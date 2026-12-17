const KEY = 'localTesterConnection'

export async function loadConnection(origin, storage = chrome.storage.local) {
  await storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  const value = (await storage.get(KEY))[KEY]
  if (!value || value.origin !== origin || !/^[a-f0-9]{64}$/.test(value.token)) return null
  return value
}

export async function saveConnection(connection, storage = chrome.storage.local) {
  await storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  await storage.set({ [KEY]: connection })
}

export async function clearConnection(storage = chrome.storage.local) { await storage.remove(KEY) }

async function json(response) {
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(body?.error?.message || 'The local tester could not complete the connection.')
  return body
}

export async function checkConnection(origin, token, fetcher = fetch) {
  const response = await fetcher(`${origin}/v1/classroom-java-tester/connection`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: '{}', cache: 'no-store', signal: AbortSignal.timeout(5000),
  })
  return json(response)
}

export async function connect(origin, { fetcher = fetch, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const started = await json(await fetcher(`${origin}/v1/classroom-java-tester/pair/start`, {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(10_000),
  }))
  for (let attempt = 0; attempt < 60; attempt++) {
    await wait(2000)
    const result = await json(await fetcher(`${origin}/v1/classroom-java-tester/pair/status`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: started.id }),
      cache: 'no-store', signal: AbortSignal.timeout(5000),
    }))
    if (result.state === 'CONNECTED' && /^[a-f0-9]{64}$/.test(result.token)) return { origin, token: result.token }
  }
  throw new Error('Connection approval expired. Click Connect to try again.')
}

export async function disconnect(origin, token, fetcher = fetch) {
  await json(await fetcher(`${origin}/v1/classroom-java-tester/disconnect`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(5000),
  }))
}
