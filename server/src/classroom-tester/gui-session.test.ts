import { describe, expect, it } from 'vitest'
import { guiContainerArgs } from './gui-session.js'

const image = `sha256:${'a'.repeat(64)}`
describe('Gate 2 containers retain Gate 1 isolation', () => {
  it('gives Student Java only read-only work and private X11 mounts', () => {
    const args = guiContainerArgs('origin-gui-00000000-0000-4000-8000-000000000000', image, 1000, '/tmp/gui-test', 'java')
    for (const flag of ['--network=none', '--ipc=none', '--cgroupns=private', '--read-only', '--cap-drop=ALL',
      '--security-opt=no-new-privileges', '--security-opt=apparmor=docker-default', '--pids-limit=64',
      '--memory=256m', '--memory-swap=256m', '--cpus=1']) expect(args).toContain(flag)
    const mounts = args.filter(value => value.startsWith('type=bind'))
    expect(mounts).toEqual(['/tmp/gui-test/x11,dst=/tmp/.X11-unix,readonly', '/tmp/gui-test/work,dst=/work,readonly']
      .map(value => `type=bind,src=${value}`))
    expect(args.join(' ')).not.toContain('/viewer')
    expect(args.join(' ')).not.toContain('docker.sock')
  })
  it('keeps VNC socket only in the separate display container', () => {
    const args = guiContainerArgs('origin-gui-00000000-0000-4000-8000-000000000000', image, 1000, '/tmp/gui-test', 'display')
    expect(args.join(' ')).toContain('dst=/viewer')
    expect(args.join(' ')).not.toContain('dst=/work')
    expect(() => guiContainerArgs('origin-gui-00000000-0000-4000-8000-000000000000', 'origin-java:latest', 1000, '/tmp/gui-test', 'java')).toThrow()
  })
})
