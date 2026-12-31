export interface ProcessResult {
  exitCode: number
  stdout: string
  stderr: string
}

export async function runProcess(
  command: string,
  args: string[],
  onStdout?: (text: string) => void,
): Promise<ProcessResult> {
  const child = Bun.spawn([command, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, exitCode] = await Promise.all([
    readText(child.stdout, onStdout),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { exitCode, stdout, stderr }
}

async function readText(stream: ReadableStream<Uint8Array>, onText?: (text: string) => void): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  for await (const chunk of stream) {
    const part = decoder.decode(chunk, { stream: true })
    text += part
    onText?.(part)
  }
  return text + decoder.decode()
}
