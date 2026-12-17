import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createApp } from './server.js'
import { GOOGLE_SCOPES } from './google.js'

test('serves Teacher View shell with file input and blocks anonymous context calls', async () => {
  const server = http.createServer(createApp({ publicOrigin: 'https://example.test', clientId: 'test-client', clientSecret: 'test-secret' }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    const page = await fetch(`${base}/classroom/teacher`)
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /type="file" accept="\.java"/)
    assert.match(html, /Read-only source preview/)
    const denied = await fetch(`${base}/api/context`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    assert.equal(denied.status, 400)
    assert.match((await denied.json()).error, /Sign in with Google/)
  } finally { await new Promise(resolve => server.close(resolve)) }
})

test('Google sign-in validates Teacher context before content attachment creation', async () => {
  const calls = []
  const fetcher = async (url, options) => {
    calls.push({ url: String(url), options })
    if (String(url).endsWith('/token')) return { ok: true, json: async () => ({ access_token: 'test-access', expires_in: 3600, scope: GOOGLE_SCOPES.join(' ') }) }
    if (String(url).endsWith('/userinfo')) return { ok: true, json: async () => ({ sub: 'teacher-id', email: 'teacher@example.test', email_verified: true }) }
    if (String(url).includes('/addOnContext')) return { ok: true, json: async () => ({ courseId: 'course1', itemId: 'assignment1', teacherContext: {} }) }
    if (String(url).includes('/addOnAttachments')) return { ok: true, json: async () => ({ id: 'attachment1', title: 'Java Submission Tester' }) }
    return { ok: false, json: async () => ({}) }
  }
  const server = http.createServer(createApp({ publicOrigin: 'https://example.test', clientId: 'test-client', clientSecret: 'test-secret' }, { fetcher }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    const start = await fetch(`${base}/auth/start`, { redirect: 'manual' })
    assert.equal(start.status, 302)
    const authorize = new URL(start.headers.get('location'))
    assert.equal(authorize.searchParams.get('redirect_uri'), 'https://example.test/auth/callback')
    const callback = await fetch(`${base}/auth/callback?code=test-code&state=${authorize.searchParams.get('state')}`)
    const callbackHtml = await callback.text()
    assert.equal(callback.status, 200)
    const session = /session:"([A-Za-z0-9_-]+)"/.exec(callbackHtml)?.[1]
    assert.ok(session)
    const input = { itemType: 'courseWork', courseId: 'course1', itemId: 'assignment1', addOnToken: 'discovery-token', discovery: true }
    const headers = { authorization: `Bearer ${session}`, 'content-type': 'application/json' }
    const context = await fetch(`${base}/api/context`, { method: 'POST', headers, body: JSON.stringify(input) })
    assert.equal(context.status, 200)
    assert.equal((await context.json()).email, 'teacher@example.test')
    const create = await fetch(`${base}/api/attachments`, { method: 'POST', headers, body: JSON.stringify(input) })
    assert.equal(create.status, 200)
    assert.equal((await create.json()).id, 'attachment1')
    assert.equal(calls.filter(call => call.url.includes('/addOnContext')).length, 2)
    assert.equal(calls.filter(call => call.url.includes('/addOnAttachments')).length, 1)
  } finally { await new Promise(resolve => server.close(resolve)) }
})
