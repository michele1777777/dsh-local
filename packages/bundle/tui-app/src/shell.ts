/**
 * Shell commands the person runs from the composer with `!`. A command runs in the person's own shell, in the session's
 * working directory and outside the agent's sandbox, because the person typed it. Its output is staged as text for the
 * next prompt, so the model reads it in the user message, which the session log records.
 * @module @deepseek-ai/dsh-tui-app/shell
 */
import { spawn } from 'node:child_process'

/** How a shell command ended. */
export interface ShellOutcome {
  /** Exit code; null when a signal ended the command or it could not start. */
  readonly exitCode: number | null
  /** Signal that ended the command, if any. */
  readonly signal: string | null
  /** Captured standard output. */
  readonly stdout: string
  /** Captured standard error, including a start failure. */
  readonly stderr: string
}

/** A running shell command. */
export interface ShellRun {
  /** Settles when the command and its pipes end; never rejects. */
  readonly done: Promise<ShellOutcome>
  /**
   * Stop the command's whole process group: the first call sends SIGINT, as Ctrl+C in a terminal does, and later calls send SIGKILL.
   * @returns the signal sent.
   */
  stop(): 'SIGINT' | 'SIGKILL'
}

/**
 * Start `bash -c <command>` in its own process group with no standard input.
 * @param command - the command line as typed, without the leading `!`.
 * @param cwd - working directory.
 * @param onOutput - receives every stdout and stderr chunk as it arrives, in arrival order.
 * @param env - environment; the terminal's own by default.
 * @returns the running command.
 */
export function startShell(command: string, cwd: string, onOutput: (chunk: string) => void,
  env: NodeJS.ProcessEnv = process.env): ShellRun {
  const child = spawn('bash', ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let stdout = '', stderr = '', stops = 0
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; onOutput(chunk) })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; onOutput(chunk) })
  const done = new Promise<ShellOutcome>((resolve) => {
    child.once('error', (error) => {
      const text = `${error.message}\n`
      onOutput(text)
      resolve({ exitCode: null, signal: null, stdout, stderr: stderr + text })
    })
    child.once('close', (exitCode, signal) => { resolve({ exitCode, signal, stdout, stderr }) })
  })
  return {
    done,
    stop() {
      const signal = stops++ === 0 ? 'SIGINT' : 'SIGKILL'
      // A negative pid signals the group `detached` created, so the command's own children stop too.
      try { if (child.pid !== undefined) process.kill(-child.pid, signal) }
      catch { /* ESRCH: the group has already exited; `done` settles from the close event. */ }
      return signal
    },
  }
}

/**
 * Keep the end of a long text: the newest output is what a command prints last.
 * @param text - the full text.
 * @param maxChars - most characters kept.
 * @returns the text, or its last `maxChars` characters after a line naming how many were left out.
 */
function tail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `[${text.length - maxChars} earlier characters omitted]\n${text.slice(text.length - maxChars)}`
}

/** Opening tag of a staged command; also how a sent message is recognised when shown again. */
const INPUT_OPEN = '<bash-input>'
const INPUT_CLOSE = '</bash-input>'
/** Line before each command, in the person's voice: the user message carries it. */
const LEAD = 'I ran this command in my terminal, outside your sandbox:'

/**
 * The text the model reads for one command, in the tags Claude Code uses for its `!` commands. It starts on a new paragraph,
 * because the user message joins its text parts without a separator.
 * @param command - the command line.
 * @param outcome - how it ended.
 * @param maxChars - most characters of stdout and of stderr kept, each from its end.
 * @returns the prompt text part.
 */
export function shellPromptText(command: string, outcome: ShellOutcome, maxChars: number): string {
  const ending = outcome.signal !== null ? `stopped by ${outcome.signal}` : outcome.exitCode === null ? 'did not start' : `exit code ${outcome.exitCode}`
  return [
    '',
    '',
    LEAD,
    `${INPUT_OPEN}${command}${INPUT_CLOSE}`,
    `<bash-stdout>${tail(outcome.stdout.trimEnd(), maxChars)}</bash-stdout>`,
    `<bash-stderr>${tail(outcome.stderr.trimEnd(), maxChars)}</bash-stderr>`,
    `<bash-exit>${ending}</bash-exit>`,
  ].join('\n')
}

/** One staged command inside a sent message, from its lead line to its closing `bash-exit` tag. */
const SENT_COMMAND = new RegExp(String.raw`\n\n${LEAD}\n${INPUT_OPEN}([\s\S]*?)${INPUT_CLOSE}\n[\s\S]*?</bash-exit>`, 'gu')

/**
 * A sent message as the transcript shows it: the typed text, with each staged command's output replaced by its command line.
 * @param text - the user message's joined text.
 * @returns the typed text and the commands whose output went with it.
 */
export function splitShellText(text: string): { text: string; commands: string[] } {
  const commands: string[] = []
  const typed = text.replace(SENT_COMMAND, (_match, command: string) => { commands.push(command); return '' })
  return { text: typed, commands }
}

/**
 * How a finished command reads in its transcript title.
 * @param outcome - how it ended; undefined while it runs.
 * @returns `running`, `exit <code>`, `stopped by <signal>` or `did not start`.
 */
export function shellState(outcome: Pick<ShellOutcome, 'exitCode' | 'signal'> | undefined): string {
  if (outcome === undefined) return 'running'
  if (outcome.signal !== null) return `stopped by ${outcome.signal}`
  return outcome.exitCode === null ? 'did not start' : `exit ${outcome.exitCode}`
}
