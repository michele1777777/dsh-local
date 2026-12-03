/**
 * Keep listed commands in the foreground: a model call that asks to start one of them as a background job is refused
 * with the way to run it instead.
 *
 * Some commands must not run behind the agent's back. A command that waits for the user (a playtest, a review page)
 * or lends the model server's GPU to other work (an image generator) unloads the model that runs the agent; started
 * in the background, it returns at once, and the agent's next request reaches a model server that is going away. In
 * the foreground the call waits until the command ends, the human writes a message (the wait moves to the background
 * then), or the timeout passes. The list belongs to the deployment, so each user names their own commands in the
 * user patch.
 *
 * @module @deepseek-ai/dsh-foreground-commands
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'foreground-commands'

/** Plugin configuration. */
export interface Config {
  /**
   * Commands that never start in the background. An entry is the start of a command, one or more words, such as
   * `studio play` or `studio`: it matches where a command of the shell line starts (at the beginning, or after `;`,
   * `&&`, `||`, `|`, `(` or a newline), also behind variable assignments, `env`, `exec`, `command`, `nohup`, `time`,
   * `timeout <duration>` and a directory path. An empty list keeps nothing in the foreground.
   */
  commands: string[]
}

/** Runtime schema for {@link Config}. */
export const Config: z<Config> = z.object({
  commands: z.array(z.string().min(1)).default([]),
})

/** Code of the refusal, for clients and logs. */
export const FOREGROUND_ONLY = 'FOREGROUND_ONLY'

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What may stand before the command's own name: assignments, wrappers that run it, a directory. */
const LEAD = String.raw`(?:^|[;&|(\n\`]|\$\()\s*`
  + String.raw`(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+|env\s+|exec\s+|command\s+|nohup\s+|time\s+|timeout\s+(?:-\S+\s+)*\S+\s+)*`
  + String.raw`(?:\S*/)?`

/**
 * Turn one list entry into a pattern for a shell line.
 * @param entry - the start of a command, one or more words.
 * @returns a pattern that finds the entry where a command starts, or undefined for an entry with no words.
 */
function pattern(entry: string): RegExp | undefined {
  const words = entry.trim().split(/\s+/).filter(word => word !== '')
  if (words.length === 0) return undefined
  return new RegExp(String.raw`${LEAD}${words.map(escape).join(String.raw`\s+`)}(?=$|[\s;&|)\`])`)
}

/**
 * The first list entry a shell line runs.
 * @param command - the shell line of the call.
 * @param entries - the configured entries.
 * @returns the entry as configured, or undefined when the line runs none of them.
 */
export function listedCommand(command: string, entries: readonly string[]): string | undefined {
  return entries.find(entry => pattern(entry)?.test(command) === true)
}

/**
 * Refuse a background start of a listed command before it runs, for every tool whose arguments carry a `command`
 * string and `run_in_background: true` (`bash`, `pwsh`). A foreground call of the same command goes on unchanged.
 * @param ctx - plugin context.
 * @param config - validated configuration.
 */
export function apply(ctx: Context, config: Config): void {
  if (config.commands.length === 0) return
  ctx.on('tools/pre-execute', (exec, next): Promise<PreToolDecision> => {
    const args = exec.arguments as { command?: unknown; run_in_background?: unknown } | null | undefined
    if (args?.run_in_background !== true || typeof args.command !== 'string') return next()
    const entry = listedCommand(args.command, config.commands)
    if (entry === undefined) return next()
    return Promise.resolve({
      kind: 'deny',
      reason: `\`${entry}\` must run in the foreground: call ${exec.name} again with the same command and without `
        + 'run_in_background. The call returns when the command ends; if the user writes meanwhile, the command '
        + 'moves to the background and you are told when it finishes.',
      info: { name: 'ForegroundOnly', code: FOREGROUND_ONLY },
    })
  })
}
