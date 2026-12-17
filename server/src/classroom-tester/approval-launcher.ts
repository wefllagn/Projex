import { spawn } from 'node:child_process'

export function approvalLaunchCommand(value: string, isWsl = Boolean(process.env.WSL_DISTRO_NAME)) {
  const url = new URL(value)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
    url.username || url.password || url.pathname !== '/v1/classroom-java-tester/pair/approve' ||
    !/^[a-f0-9]{32}$/.test(url.searchParams.get('id') ?? '') || !url.hash) {
    throw new Error('APPROVAL_URL_INVALID')
  }
  return isWsl
    ? { executable: '/mnt/c/Windows/System32/rundll32.exe', args: ['url.dll,FileProtocolHandler', value] }
    : { executable: 'xdg-open', args: [value] }
}

export async function openLocalApproval(value: string) {
  const { executable, args } = approvalLaunchCommand(value)
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, { stdio: 'ignore' })
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('APPROVAL_LAUNCH_FAILED')))
  })
}
