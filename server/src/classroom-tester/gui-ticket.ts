import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

function digest(value: string) { return createHash('sha256').update(value).digest() }
function equal(expected: Buffer | null, value: string) {
  if (!expected || !/^[a-f0-9]{64}$/.test(value)) return false
  const actual = digest(value)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function createViewerTicket(now: () => number = Date.now, ttlMs = 30_000) {
  const ticket = randomBytes(32).toString('hex')
  let ticketHash: Buffer | null = digest(ticket)
  let grantHash: Buffer | null = null
  let claimed = false
  let revoked = false
  const expiresAt = now() + ttlMs
  return {
    ticket,
    expiresAt,
    redeem(value: string) {
      if (revoked || now() >= expiresAt || !equal(ticketHash, value)) return null
      ticketHash = null
      const grant = randomBytes(32).toString('hex')
      grantHash = digest(grant)
      return grant
    },
    authorized(value: string) { return !revoked && equal(grantHash, value) },
    claim(value: string) {
      if (claimed || revoked || !equal(grantHash, value)) return false
      claimed = true
      return true
    },
    revoke() { revoked = true; ticketHash = null; grantHash = null },
  }
}

export type ViewerTicket = ReturnType<typeof createViewerTicket>
