import http from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { AddonError, createContentAttachment, exchangeCode, GOOGLE_SCOPES, readGoogleIdentity, verifyTeacherContext } from './google.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const file = name => path.join(root, 'public', name)
const randomToken = () => randomBytes(32).toString('base64url')
const errorText = error => error instanceof AddonError ? error.message : 'The request could not be completed.'

function send(res, status, content, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors https://classroom.google.com", ...extra })
  res.end(typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content))
}

function bodyJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let bytes = 0
    req.on('data', chunk => {
      bytes += chunk.length
      if (bytes > 8192) { reject(new AddonError('The request is too large.')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
      catch { reject(new AddonError('The request format is invalid.')) }
    })
    req.on('error', reject)
  })
}

export function createApp(config, { fetcher = fetch, now = () => Date.now() } = {}) {
  const origin = new URL(config.publicOrigin)
  if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search || origin.hash || !config.clientId || !config.clientSecret) throw new Error('Set an HTTPS ADDON_PUBLIC_ORIGIN and Google OAuth client credentials.')
  const states = new Map()
  const sessions = new Map()
  const redirectUri = `${origin.origin}/auth/callback`

  function sessionFor(req) {
    const match = /^Bearer ([A-Za-z0-9_-]{32,})$/.exec(req.headers.authorization ?? '')
    const session = match && sessions.get(match[1])
    if (!session || session.expiresAt <= now()) throw new AddonError('Sign in with Google to continue.')
    return session
  }

  return async (req, res) => {
    try {
      const url = new URL(req.url, origin)
      if (req.method === 'GET' && ['/classroom/attach', '/classroom/teacher', '/classroom/student'].includes(url.pathname)) {
        return send(res, 200, await readFile(file('index.html')), 'text/html; charset=utf-8')
      }
      if (req.method === 'GET' && ['/app.js', '/file-inspection.js', '/styles.css'].includes(url.pathname)) {
        return send(res, 200, await readFile(file(url.pathname.slice(1))), url.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8')
      }
      if (req.method === 'GET' && url.pathname === '/auth/start') {
        for (const [key, pending] of states) if (pending.expiresAt <= now()) states.delete(key)
        for (const [key, existing] of sessions) if (existing.expiresAt <= now()) sessions.delete(key)
        if (states.size > 1000) throw new AddonError('Too many pending sign-ins. Try again shortly.')
        const state = randomToken()
        const verifier = randomToken()
        states.set(state, { verifier, expiresAt: now() + 10 * 60_000 })
        const challenge = createHash('sha256').update(verifier).digest('base64url')
        const authorize = new URL('https://accounts.google.com/o/oauth2/v2/auth')
        for (const [key, value] of Object.entries({ client_id: config.clientId, redirect_uri: redirectUri, response_type: 'code', scope: GOOGLE_SCOPES.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'online' })) authorize.searchParams.set(key, value)
        const hint = url.searchParams.get('login_hint')
        if (hint && hint.length <= 256) authorize.searchParams.set('login_hint', hint)
        return send(res, 302, '', 'text/plain; charset=utf-8', { location: authorize.toString() })
      }
      if (req.method === 'GET' && url.pathname === '/auth/callback') {
        const state = url.searchParams.get('state')
        const pending = state && states.get(state)
        if (state) states.delete(state)
        if (!pending || pending.expiresAt <= now() || !url.searchParams.get('code')) throw new AddonError('Google sign-in expired or was declined. Please retry from Classroom.')
        const token = await exchangeCode({ code: url.searchParams.get('code'), verifier: pending.verifier, clientId: config.clientId, clientSecret: config.clientSecret, redirectUri, fetcher })
        const identity = await readGoogleIdentity(token.access_token, fetcher)
        const sessionId = randomToken()
        sessions.set(sessionId, { accessToken: token.access_token, identity, expiresAt: now() + Math.min(Number(token.expires_in) || 3600, 3600) * 1000 - 60_000 })
        const nonce = randomBytes(16).toString('base64')
        const html = `<!doctype html><meta charset="utf-8"><title>Google sign-in</title><p>Sign-in complete. Return to the Classroom add-on.</p><script nonce="${nonce}">if(window.opener){window.opener.postMessage({type:'classroom-addon-auth',session:${JSON.stringify(sessionId)}},${JSON.stringify(origin.origin)});window.close()}</script>`
        return send(res, 200, html, 'text/html; charset=utf-8', { 'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'` })
      }
      if (req.method === 'POST' && url.pathname === '/api/context') {
        const session = sessionFor(req)
        const input = await bodyJson(req)
        const discovery = input?.discovery === true
        await verifyTeacherContext(session.accessToken, input, discovery, fetcher)
        return send(res, 200, { email: session.identity.email, verified: true })
      }
      if (req.method === 'POST' && url.pathname === '/api/attachments') {
        const session = sessionFor(req)
        const input = await bodyJson(req)
        await verifyTeacherContext(session.accessToken, input, true, fetcher)
        return send(res, 200, await createContentAttachment(session.accessToken, input, origin.origin, fetcher))
      }
      return send(res, 404, { error: 'Page not found.' })
    } catch (error) {
      return send(res, 400, { error: errorText(error) })
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = {
    publicOrigin: process.env.ADDON_PUBLIC_ORIGIN,
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  }
  const host = process.env.ADDON_HOST || '127.0.0.1'
  const port = Number(process.env.ADDON_PORT || 5184)
  if (host !== '127.0.0.1' && host !== '::1') throw new Error('The prototype must listen only on loopback.')
  http.createServer(createApp(config)).listen(port, host, () => console.log(`Classroom add-on prototype listening on ${host}:${port}`))
}
