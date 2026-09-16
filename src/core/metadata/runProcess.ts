export interface ProcessResult {
  exitCode: number
  stdout: string
  stderr: string
}

export async function runProcess(command: string, args: string[]): Promise<ProcessResult> {
  const child = Bun.spawn([command, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { exitCode, stdout, stderr }
}
