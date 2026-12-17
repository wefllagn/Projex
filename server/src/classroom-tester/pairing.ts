import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { PairingStore } from './pairing-store.js'

export const PAIR_BASE = '/v1/classroom-java-tester/pair'
type Pending = { id: string; expires: number; state: 'PENDING' | 'APPROVING' | 'APPROVED' | 'DENIED'; token?: string }

export function createPairing(store: PairingStore, approvalSecret: string, openApproval: (url: string) => Promise<void>,
  baseUrl: string, now: () => number = Date.now) {
  let pending: Pending | null = null
  const starts: number[] = []
  let badApprovals = 0
  return {
    async start() {
      while (starts.length && starts[0]! < now() - 300_000) starts.shift()
      if (starts.length >= 3 || (pending && pending.state !== 'DENIED' && now() < pending.expires)) return { status: 429, body: { error: { code: 'PAIRING_BUSY', message: 'A connection request is pending or too many were attempted. Try again shortly.' } } }
      starts.push(now())
      pending = { id: randomBytes(16).toString('hex'), expires: now() + 120_000, state: 'PENDING' }
      badApprovals = 0
      try { await openApproval(`${baseUrl}${PAIR_BASE}/approve?id=${pending.id}#${encodeURIComponent(approvalSecret)}`) }
      catch { pending = null; return { status: 503, body: { error: { code: 'APPROVAL_UNAVAILABLE', message: 'Could not open the trusted local approval window.' } } } }
      return { status: 202, body: { id: pending.id, expiresAt: pending.expires } }
    },
    status(id: string | null) {
      if (!pending || id !== pending.id) return { status: 404, body: { error: { code: 'PAIRING_UNKNOWN', message: 'Connection request not found.' } } }
      if (now() >= pending.expires) { pending = null; return { status: 410, body: { error: { code: 'PAIRING_EXPIRED', message: 'Connection request expired. Try Connect again.' } } } }
      if (pending.state === 'DENIED') { pending = null; return { status: 403, body: { error: { code: 'PAIRING_DENIED', message: 'Connection was denied.' } } } }
      if (pending.state === 'APPROVED') {
        const token = pending.token
        pending = null
        return { status: 200, body: { state: 'CONNECTED', token } }
      }
      return { status: 200, body: { state: 'PENDING' } }
    },
    async decide(input: unknown) {
      const value = input as { id?: unknown; secret?: unknown; decision?: unknown }
      const a = typeof value?.secret === 'string' ? Buffer.from(value.secret) : Buffer.alloc(0)
      const b = Buffer.from(approvalSecret)
      const matches = a.length === b.length && timingSafeEqual(a, b)
      if (!pending || now() >= pending.expires || pending.state !== 'PENDING' || value?.id !== pending.id ||
        !matches || !['approve', 'deny'].includes(String(value?.decision)) || badApprovals >= 5) {
        badApprovals++
        return { status: 410, body: { error: { code: 'PAIRING_EXPIRED', message: 'This approval is invalid or expired. Start again from the extension.' } } }
      }
      badApprovals = 0
      if (value.decision === 'deny') pending.state = 'DENIED'
      else {
        pending.state = 'APPROVING'
        const token = randomBytes(32).toString('hex')
        try { await store.save(token) }
        catch { pending.state = 'DENIED'; throw new Error('PAIRING_STATE_UNAVAILABLE') }
        pending.token = token
        pending.state = 'APPROVED'
      }
      return { status: 200, body: { state: pending.state } }
    },
    approvalPage(id: string | null) { return !!pending && id === pending.id && pending.state === 'PENDING' && now() < pending.expires },
    reset() { pending = null },
  }
}

export const APPROVAL_HTML = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Origin local tester approval</title><style>body{font:16px system-ui;max-width:34rem;margin:3rem auto;padding:1rem}button{padding:.8rem;margin:.4rem}p{line-height:1.5;overflow-wrap:anywhere}</style><h1>Connect Origin Java tester?</h1><p>Requesting extension: <strong>{{EXTENSION_ORIGIN}}</strong></p><p>Approve only if you just clicked Connect in this Origin extension. This authorizes local Java testing; it does not verify Google identity.</p><button id="approve">Approve connection</button><button id="deny">Deny</button><p id="result" role="status"></p><script src="/v1/classroom-java-tester/pair/approval.js"></script></html>`
export const APPROVAL_JS = `const id=new URL(location.href).searchParams.get('id');const secret=decodeURIComponent(location.hash.slice(1));history.replaceState(null,'',location.pathname+location.search);async function decide(decision){document.querySelectorAll('button').forEach(x=>x.disabled=true);try{const r=await fetch('/v1/classroom-java-tester/pair/decision',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,secret,decision})});document.getElementById('result').textContent=r.ok?(decision==='approve'?'Connection approved. Return to the extension.':'Connection denied. You may close this page.'):'This approval expired or was already used. Start again from the extension.'}catch{document.getElementById('result').textContent='Could not reach the local tester. Start again from the extension.'}}document.getElementById('approve').addEventListener('click',()=>decide('approve'));document.getElementById('deny').addEventListener('click',()=>decide('deny'));`
