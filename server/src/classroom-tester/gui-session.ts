import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import type { Socket } from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import { pinnedJavaImage, verifyJavaContainerHost } from '../infrastructure/java/java-container.js'
import { createViewerTicket, type ViewerTicket } from './gui-ticket.js'

const exec = promisify(execFile)
const MAX_SESSION_MS = 120_000
const IDLE_MS = 60_000
const BASE = '/v1/classroom-java-tester/gui'
const FIXTURE = `import javax.swing.*;
public final class GuiViewerFixture {
  public static void main(String[] args) throws Exception {
    SwingUtilities.invokeAndWait(() -> {
      JFrame frame = new JFrame("Origin trusted GUI fixture");
      frame.setDefaultCloseOperation(JFrame.DISPOSE_ON_CLOSE);
      frame.setLayout(null); frame.setBounds(100, 100, 480, 230);
      JTextField input = new JTextField(); input.setBounds(20, 25, 230, 36);
      JButton button = new JButton("Apply"); button.setBounds(270, 25, 120, 36);
      JLabel result = new JLabel("Waiting for input"); result.setBounds(20, 85, 390, 35);
      button.addActionListener(event -> result.setText("Accepted: " + input.getText()));
      frame.add(input); frame.add(button); frame.add(result); frame.setVisible(true);
    });
  }
}`

export type GuiConfig = { dockerExecutable: string; javaImage: string; displayImage: string; jobRoot: string; port: number;
  sessionLimitMs?: number; idleLimitMs?: number }
export type GuiSession = { id: string; viewerUrl: string; expiresAt: number }
export type PreparedGuiProject = { classesDirectory: string; mainClass: string }
type Active = { id: string; directory: string; xSocket: string; vncSocket: string; containers: string[];
  auth: ViewerTicket; wsClaimed: boolean;
  expiresAt: number; stopTimer: NodeJS.Timeout; idleTimer: NodeJS.Timeout | null; cleanup: Promise<void> | null;
  connection: Socket | null; onClose: (() => void) | null }

function safeImage(image: string) { if (!pinnedJavaImage(image)) throw new Error('GUI_IMAGE_NOT_PINNED') }
const mainClassName = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/

async function copyCompiledProject(source: string, target: string) {
  const origin = await lstat(source)
  if (!origin.isDirectory() || origin.isSymbolicLink()) throw new Error('GUI_CLASSES_UNSAFE')
  let count = 0
  let bytes = 0
  async function visit(from: string, to: string, depth: number) {
    if (depth > 16) throw new Error('GUI_CLASSES_UNSAFE')
    for (const entry of await readdir(from, { withFileTypes: true })) {
      if (!/^[A-Za-z0-9_$.-]+$/.test(entry.name) || entry.name.startsWith('.')) throw new Error('GUI_CLASSES_UNSAFE')
      const child = path.join(from, entry.name)
      const destination = path.join(to, entry.name)
      if (entry.isDirectory()) {
        await mkdir(destination, { mode: 0o700 })
        await visit(child, destination, depth + 1)
      } else if (entry.isFile() && entry.name.endsWith('.class')) {
        const detail = await lstat(child)
        count++
        bytes += detail.size
        if (!detail.isFile() || count > 512 || bytes > 16 * 1024 * 1024) throw new Error('GUI_CLASSES_UNSAFE')
        await copyFile(child, destination)
      } else throw new Error('GUI_CLASSES_UNSAFE')
    }
  }
  await visit(source, target, 0)
  if (count === 0) throw new Error('GUI_CLASSES_UNSAFE')
}

export function guiContainerArgs(name: string, image: string, uid: number, directory: string, kind: 'display' | 'java' | 'compile' | 'auth') {
  safeImage(image)
  if (uid <= 0 || !path.isAbsolute(directory) || !/^origin-gui-[a-f0-9-]{36}$/.test(name)) throw new Error('GUI_CONFIG_INVALID')
  const base = ['--name', name, '--hostname=origin-gui-session', '--label', 'origin.managed=java-gui',
    '--network=none', '--ipc=none', '--cgroupns=private', '--read-only', '--cap-drop=ALL',
    '--security-opt=no-new-privileges', '--security-opt=apparmor=docker-default', '--pids-limit=64',
    '--memory=256m', '--memory-swap=256m', '--cpus=1', '--ulimit=nofile=128:128',
    '--ulimit=fsize=16777216:16777216', '--ulimit=core=0:0',
    '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777', '--user', `${uid}:${uid}`,
    '--env=HOME=/tmp', '--env=LANG=C.UTF-8', '--log-driver=none']
  const mount = (source: string, destination: string, readonly = false) =>
    ['--mount', `type=bind,src=${source},dst=${destination}${readonly ? ',readonly' : ''}`]
  if (kind === 'display') base.push(...mount(path.join(directory, 'x11'), '/tmp/.X11-unix'), ...mount(path.join(directory, 'viewer'), '/viewer'))
  if (kind === 'java') base.push(...mount(path.join(directory, 'x11'), '/tmp/.X11-unix', true),
    ...mount(path.join(directory, 'work'), '/work', true), '--env=DISPLAY=:99', '--env=XAUTHORITY=/tmp/.X11-unix/.Xauthority')
  if (kind === 'compile') base.push(...mount(path.join(directory, 'work'), '/work'))
  if (kind === 'auth') base.push(...mount(path.join(directory, 'x11'), '/tmp/.X11-unix'))
  return [...base, image]
}

export function createGuiSessionManager(config: GuiConfig, now: () => number = Date.now) {
  if (process.platform !== 'linux' || !process.getuid || process.getuid() === 0 ||
    !path.isAbsolute(config.dockerExecutable) || !path.isAbsolute(config.jobRoot)) throw new Error('GUI_HOST_UNSAFE')
  const sessionLimitMs = config.sessionLimitMs ?? MAX_SESSION_MS
  const idleLimitMs = config.idleLimitMs ?? IDLE_MS
  if (sessionLimitMs < 5_000 || sessionLimitMs > MAX_SESSION_MS || idleLimitMs < 1_000 || idleLimitMs > IDLE_MS) throw new Error('GUI_LIMIT_INVALID')
  safeImage(config.javaImage); safeImage(config.displayImage)
  const uid = process.getuid()
  let active: Active | null = null
  let creating = false
  async function docker(args: string[], timeout = 15_000) {
    return exec(config.dockerExecutable, args, { timeout, maxBuffer: 65536, env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' } })
  }
  async function stop(sessionId?: string) {
    const session = active
    if (!session || (sessionId && session.id !== sessionId)) return false
    if (session.cleanup) { await session.cleanup; return true }
    session.cleanup = (async () => {
      clearTimeout(session.stopTimer)
      if (session.idleTimer) clearTimeout(session.idleTimer)
      session.auth.revoke()
      session.onClose?.()
      session.connection?.destroy()
      const cleanupFailures: string[] = []
      for (const name of [...session.containers].reverse()) {
        try { await docker(['rm', '--force', name]) }
        catch (error) {
          if (!(error instanceof Error) || !error.message.includes('No such container')) cleanupFailures.push(name)
        }
      }
      await rm(session.directory, { recursive: true, force: true })
      if (active === session) active = null
      if (cleanupFailures.length) throw new Error('GUI_CONTAINER_CLEANUP_FAILED')
    })()
    await session.cleanup
    return true
  }
  function armIdle(session: Active) {
    if (session.idleTimer) clearTimeout(session.idleTimer)
    session.idleTimer = setTimeout(() => { void stop(session.id).catch(() => console.error('GUI_CONTAINER_CLEANUP_FAILED')) }, Math.min(idleLimitMs, Math.max(1, session.expiresAt - now())))
    session.idleTimer.unref()
  }
  async function create(project?: PreparedGuiProject): Promise<GuiSession> {
    if (active || creating) throw new Error('GUI_BUSY')
    creating = true
    try { return await createLocked(project) }
    finally { creating = false }
  }
  async function createLocked(project?: PreparedGuiProject): Promise<GuiSession> {
    if (project && (!mainClassName.test(project.mainClass) || !path.isAbsolute(project.classesDirectory))) throw new Error('GUI_PROJECT_INVALID')
    await verifyJavaContainerHost({ executable: config.dockerExecutable, image: config.javaImage })
    await verifyJavaContainerHost({ executable: config.dockerExecutable, image: config.displayImage })
    await mkdir(config.jobRoot, { recursive: true, mode: 0o700 })
    const rootStat = await lstat(config.jobRoot)
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || rootStat.uid !== uid ||
      (rootStat.mode & 0o077) !== 0) throw new Error('GUI_JOB_ROOT_UNSAFE')
    const directory = await mkdtemp(path.join(config.jobRoot, 'origin-gui-'))
    const id = randomBytes(16).toString('hex')
    const auth = createViewerTicket(now)
    const session: Active = { id, directory, xSocket: path.join(directory, 'x11', 'X99'),
      vncSocket: path.join(directory, 'viewer', 'gui.sock'), containers: [], auth,
      wsClaimed: false, expiresAt: now() + sessionLimitMs,
      stopTimer: setTimeout(() => { void stop(id).catch(() => console.error('GUI_CONTAINER_CLEANUP_FAILED')) }, sessionLimitMs), idleTimer: null,
      cleanup: null, connection: null, onClose: null }
    session.stopTimer.unref()
    active = session
    try {
      for (const part of ['x11', 'viewer', 'work']) await mkdir(path.join(directory, part), { mode: 0o700 })
      if (project) await copyCompiledProject(project.classesDirectory, path.join(directory, 'work'))
      else await writeFile(path.join(directory, 'work', 'GuiViewerFixture.java'), FIXTURE, { mode: 0o600 })
      const command = async (kind: 'display' | 'java' | 'compile' | 'auth', image: string, mode: 'run' | 'run-detached', tail: string[]) => {
        const name = `origin-gui-${randomUUID()}`
        session.containers.push(name)
        const args = mode === 'run-detached' ? ['run', '-d'] : ['run', '--rm']
        await docker([...args, ...guiContainerArgs(name, image, uid, directory, kind), ...tail], kind === 'compile' ? 30_000 : 15_000)
      }
      if (!project) await command('compile', config.javaImage, 'run', ['javac', '-proc:none', '-d', '/work', '/work/GuiViewerFixture.java'])
      const cookie = randomBytes(16).toString('hex')
      await command('auth', config.displayImage, 'run', ['xauth', '-f', '/tmp/.X11-unix/.Xauthority', 'add', ':99', '.', cookie])
      await command('display', config.displayImage, 'run-detached', ['timeout', '--signal=KILL', '120s', 'Xvnc', ':99',
        '-geometry', '1024x768', '-depth', '24', '-rfbport', '-1', '-rfbunixpath', '/viewer/gui.sock',
        '-rfbunixmode', '0600', '-SecurityTypes', 'None', '-SendCutText=0', '-AcceptCutText=0',
        '-noclipboard', '-nolisten', 'tcp', '-auth', '/tmp/.X11-unix/.Xauthority'])
      let ready = false
      for (let i = 0; i < 40; i++) {
        try { ready = (await stat(session.xSocket)).isSocket() && (await stat(session.vncSocket)).isSocket() }
        catch { /* display is still starting */ }
        if (ready) break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      if (!ready) throw new Error('GUI_DISPLAY_UNAVAILABLE')
      await command('java', config.javaImage, 'run-detached', ['timeout', '--signal=KILL', '120s',
        'java', '-Xmx64m', '-XX:ActiveProcessorCount=1', '-cp', '/work', project?.mainClass ?? 'GuiViewerFixture'])
      await new Promise(resolve => setTimeout(resolve, 200))
      for (const name of session.containers.slice(-2)) {
        const state = JSON.parse((await docker(['inspect', '--format', '{{json .State}}', name])).stdout)
        if (!state.Running || state.OOMKilled || state.Error) throw new Error('GUI_CONTAINER_EXITED')
      }
      armIdle(session)
      return { id, viewerUrl: `http://127.0.0.1:${config.port}${BASE}/view?session=${id}&ticket=${auth.ticket}`,
        expiresAt: session.expiresAt }
    } catch (error) { await stop(id); throw error }
  }
  function sessionFor(id: string) { return active && active.id === id && !active.cleanup && now() < active.expiresAt ? active : null }
  function redeemTicket(id: string, ticket: string) {
    const session = sessionFor(id)
    return session?.auth.redeem(ticket) ?? null
  }
  function authorized(id: string, grant: string) {
    const session = sessionFor(id)
    return !!session && session.auth.authorized(grant)
  }
  function claimViewer(id: string, grant: string) {
    const session = sessionFor(id)
    if (!session || !session.auth.claim(grant)) return null
    session.wsClaimed = true
    armIdle(session)
    return session.vncSocket
  }
  function attach(id: string, connection: Socket, onClose: () => void) {
    const session = sessionFor(id)
    if (!session || !session.wsClaimed) { connection.destroy(); return false }
    session.connection = connection
    session.onClose = onClose
    armIdle(session)
    return true
  }
  return { create, stop, sessionFor, redeemTicket, authorized, claimViewer, attach,
    isBusy() { return !!active || creating },
    status(id: string) { return sessionFor(id) ? 'ACTIVE' as const : 'ENDED' as const },
    touch(id: string) { const session = sessionFor(id); if (session) armIdle(session) },
    async cleanupOnDisconnect(id: string) { await stop(id) } }
}

export type GuiSessionManager = ReturnType<typeof createGuiSessionManager>
