import { describe, expect, it } from 'vitest'
import { createViewerTicket } from './gui-ticket.js'

describe('single-use GUI viewer authorization', () => {
  it('issues a separate short-lived ticket and one viewer grant', () => {
    let time = 100
    const auth = createViewerTicket(() => time)
    expect(auth.ticket).toMatch(/^[a-f0-9]{64}$/)
    expect(auth.redeem('0'.repeat(64))).toBeNull()
    const grant = auth.redeem(auth.ticket)
    expect(grant).toMatch(/^[a-f0-9]{64}$/)
    expect(grant).not.toBe(auth.ticket)
    expect(auth.redeem(auth.ticket)).toBeNull()
    expect(auth.authorized(auth.ticket)).toBe(false)
    expect(auth.authorized(grant!)).toBe(true)
    expect(auth.claim(grant!)).toBe(true)
    expect(auth.claim(grant!)).toBe(false)
    auth.revoke()
    expect(auth.authorized(grant!)).toBe(false)
    expect(auth.claim(grant!)).toBe(false)
    time += 1000
  })
  it('rejects an expired ticket without issuing a grant', () => {
    let time = 100
    const auth = createViewerTicket(() => time, 30_000)
    time += 30_000
    expect(auth.redeem(auth.ticket)).toBeNull()
  })
})
