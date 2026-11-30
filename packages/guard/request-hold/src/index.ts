/**
 * Hold model requests while another program has the hardware the model runs on.
 *
 * A program that lends the model server's GPU to other work (a game, an image generator) unloads the model, does
 * the work and loads it again. A model server that loads its model again on the next request undoes that as soon
 * as the agent sends one: a request from a step, a compaction summary, a title, a context-pruning pass. Such a
 * program marks the lend with a file it touches while the work runs; this plugin waits, before every request, until
 * no listed file has been touched recently. A program that dies stops touching its file, so the wait ends by itself.
 *
 * @module @deepseek-ai/dsh-request-hold
 */

import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-working-directory'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'request-hold'

/** Sessions name the request's owner; the working directory resolves relative paths. */
export const inject = ['sessions', 'workingDirectory']

/** Plugin configuration. */
export interface Config {
  /**
   * Files that hold model requests while they are fresh. A path is absolute, starts with `~/` for the home
   * directory, or is relative to the working directory of the Session that sends the request. An empty list holds
   * nothing.
   */
  files: string[]
  /** A file holds requests only while it was modified less than this many milliseconds ago. */
  freshMs: number
  /** Milliseconds between two looks at the files while a request is held. */
  pollMs: number
}

/** Runtime schema for {@link Config}. */
export const Config: z<Config> = z.object({
  files: z.array(z.string().min(1)).default([]),
  freshMs: z.natural().min(1).default(10_000),
  pollMs: z.natural().min(1).default(1_000),
})

/**
 * Where a configured path is for one Session.
 * @param file - configured path.
 * @param directory - the Session's working directory; undefined for a request no Session owns.
 * @returns the absolute path, or undefined for a relative path without a directory.
 */
function locate(file: string, directory: string | undefined): string | undefined {
  if (file === '~' || file.startsWith('~/')) return join(homedir(), file.slice(1))
  if (isAbsolute(file)) return file
  return directory === undefined ? undefined : resolve(directory, file)
}

/**
 * Register the hold before ordinary listeners, so context pruning and compaction, which can reach the model server
 * themselves, wait as well.
 * @param ctx - plugin context.
 * @param config - validated configuration.
 */
export function apply(ctx: Context, config: Config): void {
  if (config.files.length === 0) return

  /** The first listed file touched within `freshMs`, or undefined when none is. */
  const fresh = async (paths: readonly string[]): Promise<string | undefined> => {
    for (const path of paths) {
      const file = await stat(path).catch(() => undefined)
      if (file !== undefined && Date.now() - file.mtimeMs < config.freshMs) return path
    }
    return undefined
  }

  /** Wait until no file is fresh or the request is cancelled; a cancelled request goes on to fail as it would. */
  const hold = async (session: Session | undefined, signal: AbortSignal | undefined): Promise<void> => {
    const directory = session === undefined ? undefined : ctx.workingDirectory.get(session)
    const paths = [...new Set(config.files.map(file => locate(file, directory)).filter(path => path !== undefined))]
    let held = await fresh(paths)
    if (held === undefined) return
    ctx.logger.info(`model requests held while ${held} is in use`)
    while (held !== undefined && signal?.aborted !== true) {
      await sleep(config.pollMs, undefined, { signal }).catch(() => {})
      held = await fresh(paths)
    }
    ctx.logger.info('model requests released')
  }

  ctx.on('agent/pre-step', async ({ agent, signal }, next): Promise<PreStepDecision> => {
    await hold(agent.session, signal)
    return next()
  }, { prepend: true })

  ctx.on('llm/stream', (options, next): AsyncIterable<StreamChunk> => {
    const session = options.sessionId === undefined ? undefined : ctx.sessions.get(options.sessionId)
    return (async function* (): AsyncIterable<StreamChunk> {
      await hold(session, options.signal)
      yield* next()
    })()
  }, { prepend: true })
}
