import { mkdir } from 'node:fs/promises'
import { createJavaRunner } from '../infrastructure/java/java-runner.js'
import { verifyJavaContainerHost } from '../infrastructure/java/java-container.js'
import { verifyJavaContainerBoundaries } from '../infrastructure/java/java-isolation-verifier.js'
import { createTesterServer, loadTesterConfig } from '../classroom-tester/tester-server.js'
import { createPairingStore } from '../classroom-tester/pairing-store.js'
import { openLocalApproval } from '../classroom-tester/approval-launcher.js'
import { createGuiSessionManager } from '../classroom-tester/gui-session.js'
import path from 'node:path'

async function main() {
  if (process.platform !== 'linux' || process.getuid?.() === 0) throw new Error('LOCAL_TESTER_REQUIRES_NONROOT_LINUX')
  const config = loadTesterConfig()
  if (process.argv.includes('--reset-pairings')) {
    await createPairingStore(config.stateDir).clear()
    console.log('Local tester pairing reset. Restart the tester before connecting again.')
    return
  }
  const container = { executable: config.dockerExecutable, image: config.image }
  await verifyJavaContainerHost(container)
  await mkdir(config.jobRoot, { recursive: true, mode: 0o700 })
  const runner = createJavaRunner({ container, javaExecutable: 'java', javacExecutable: 'javac', release: 17,
    jobRoot: config.jobRoot, compileTimeoutMs: 10_000, testTimeoutMs: 3_000,
    outputLimitBytes: 65_536, memoryLimitMb: 64 })
  await verifyJavaContainerBoundaries(runner)
  const guiJava = process.env.CLASSROOM_GUI_JAVA_IMAGE
  const guiDisplay = process.env.CLASSROOM_GUI_DISPLAY_IMAGE
  if (!!guiJava !== !!guiDisplay) throw new Error('GUI_IMAGES_INCOMPLETE')
  const gui = guiJava && guiDisplay ? createGuiSessionManager({ dockerExecutable: config.dockerExecutable,
    javaImage: guiJava, displayImage: guiDisplay, jobRoot: path.join(config.jobRoot, 'gui'), port: config.port }) : undefined
  const server = createTesterServer(config, runner, { openApproval: openLocalApproval, gui })
  server.listen(config.port, '127.0.0.1', () => console.log('Classroom Java tester ready on 127.0.0.1'))
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
    void (async () => { await gui?.stop(); server.close() })()
  })
}

main().catch(() => { console.error('Classroom Java tester could not start. Check container isolation and local configuration.'); process.exitCode = 1 })
