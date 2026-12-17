import type { JavaRunner, ProcessResult } from '../infrastructure/java/java-runner.js'
import type { TesterRequest } from './contract.js'
import type { ProjectRequest } from './project-contract.js'
import type { GuiSessionManager, GuiSession } from './gui-session.js'

export class TesterBusyError extends Error {}

function processStatus(result: ProcessResult | null, project = false): 'SUCCESS' | 'ERROR' | 'TIMEOUT' | 'OUTPUT_LIMIT' | 'RESOURCE_LIMIT' | 'NOT_RUN' {
  if (!result) return 'NOT_RUN'
  if (result.timedOut) return 'TIMEOUT'
  if (result.outputLimited) return 'OUTPUT_LIMIT'
  if (project && result.resourceLimited) return 'RESOURCE_LIMIT'
  return result.exitCode === 0 ? 'SUCCESS' : 'ERROR'
}

export function createTesterService(runner: Pick<JavaRunner, 'executeInteractive'> & Partial<Pick<JavaRunner, 'executeProjectInteractive'>>) {
  let active = false
  return {
    async run(input: TesterRequest, signal: AbortSignal) {
      if (active) throw new TesterBusyError('A Java test is already running. Try again shortly.')
      active = true
      try {
        const result = await runner.executeInteractive({ sourceCode: input.source, entryClassName: input.entryClassName }, {
          signal,
          timeoutMs: 3_000,
          onPhase: async () => undefined,
          onStart: (stdin) => stdin.end(input.stdin),
        })
        return {
          filename: input.filename,
          sha256: input.sha256,
          compileStatus: processStatus(result.compilation),
          compilerDiagnostics: [result.compilation.stdout, result.compilation.stderr].filter(Boolean).join('\n'),
          compileTimeMs: result.compilation.durationMs,
          runtimeStatus: processStatus(result.execution),
          stdout: result.execution?.stdout ?? '',
          stderr: result.execution?.stderr ?? '',
          runtimeTimeMs: result.execution?.durationMs ?? null,
        }
      } finally {
        active = false
      }
    },
    async runProject(input: ProjectRequest, signal: AbortSignal) {
      if (active) throw new TesterBusyError('A Java test is already running. Try again shortly.')
      if (!runner.executeProjectInteractive) throw new Error('Project runner unavailable')
      active = true
      try {
        const result = await runner.executeProjectInteractive({ files: input.files, mainClass: input.mainClass }, {
          signal, timeoutMs: 3_000, onPhase: async () => undefined,
          onStart: stdin => stdin.end(input.stdin),
        })
        const entryMessage = result.entryStatus === 'NOT_FOUND' ? 'The selected Main class was not found in the compiled project.' :
          result.entryStatus === 'NO_MAIN' ? 'The selected class has no valid public static void main(String[] args).' :
            result.entryStatus === 'INVALID_CLASS' ? 'The selected class could not be loaded from the compiled project.' : ''
        return {
          manifestSha256: input.manifestSha256, mainClass: input.mainClass,
          compileStatus: processStatus(result.compilation, true),
          compilerDiagnostics: [result.compilation.stdout, result.compilation.stderr].filter(Boolean).join('\n'),
          compileTimeMs: result.compilation.durationMs,
          entryStatus: result.entryStatus,
          entryMessage,
          runtimeStatus: processStatus(result.execution, true),
          stdout: result.execution?.stdout ?? '', stderr: result.execution?.stderr ?? '',
          runtimeTimeMs: result.execution?.durationMs ?? null,
        }
      } finally { active = false }
    },
    async runGuiProject(input: ProjectRequest, signal: AbortSignal, gui: GuiSessionManager) {
      if (active) throw new TesterBusyError('A Java test is already running. Try again shortly.')
      if (!runner.executeProjectInteractive) throw new Error('Project runner unavailable')
      active = true
      const created: { session: GuiSession | null } = { session: null }
      try {
        const result = await runner.executeProjectInteractive({ files: input.files, mainClass: input.mainClass }, {
          signal,
          onPhase: async () => undefined,
          onStart: stdin => stdin.end(),
          onPrepared: async classesDirectory => {
            created.session = await gui.create({ classesDirectory, mainClass: input.mainClass })
            if (signal.aborted) { await gui.stop(created.session.id); created.session = null; throw new Error('GUI_REQUEST_CANCELLED') }
          },
        })
        const entryMessage = result.entryStatus === 'NOT_FOUND' ? 'The selected Main class was not found in the compiled project.' :
          result.entryStatus === 'NO_MAIN' ? 'The selected class has no valid public static void main(String[] args).' :
            result.entryStatus === 'INVALID_CLASS' ? 'The selected class could not be loaded from the compiled project.' : ''
        return {
          manifestSha256: input.manifestSha256, mainClass: input.mainClass,
          compileStatus: processStatus(result.compilation, true),
          compilerDiagnostics: [result.compilation.stdout, result.compilation.stderr].filter(Boolean).join('\n'),
          entryStatus: result.entryStatus, entryMessage,
          session: created.session,
        }
      } catch (error) {
        if (created.session) await gui.stop(created.session.id)
        throw error
      } finally { active = false }
    },
  }
}
