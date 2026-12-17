import { describe, expect, it } from 'vitest'
import { approvalLaunchCommand } from './approval-launcher.js'

const approvalUrl = `http://127.0.0.1:4317/v1/classroom-java-tester/pair/approve?id=${'a'.repeat(32)}#${'b'.repeat(64)}`

describe('trusted local approval launcher', () => {
  it('uses the Windows URL handler from WSL without a shell or losing the one-time fragment', () => {
    expect(approvalLaunchCommand(approvalUrl, true)).toEqual({
      executable: '/mnt/c/Windows/System32/rundll32.exe',
      args: ['url.dll,FileProtocolHandler', approvalUrl],
    })
  })
  it('uses the Linux desktop URL handler outside WSL', () => {
    expect(approvalLaunchCommand(approvalUrl, false)).toEqual({ executable: 'xdg-open', args: [approvalUrl] })
  })
  it('rejects non-loopback, wrong path, and malformed requests', () => {
    for (const value of [
      approvalUrl.replace('127.0.0.1', 'example.com'),
      approvalUrl.replace('/pair/approve', '/run'),
      approvalUrl.replace(`id=${'a'.repeat(32)}`, 'id=bad'),
      approvalUrl.replace(`#${'b'.repeat(64)}`, ''),
    ]) expect(() => approvalLaunchCommand(value, true)).toThrow('APPROVAL_URL_INVALID')
  })
})
