/**
 * Keep listed workspace files in the model's context. A file such as a project's architecture map is
 * added as durable context at the start of a session, and again whenever it is no longer visible:
 * after compaction replaced the history with a summary, or after the history that held it was
 * dropped. The model does not know when it lost its context, so a rule asking it to read the file
 * again cannot work; this plugin puts the file back instead.
 *
 * A file that changed while its copy is still visible is added again at the start of the next turn,
 * not at every step: the model that changed it already knows the change. The new copy takes the place of the
 * older one, so the history holds one copy of the files, the latest.
 *
 * With `mode: 'pointer'` the files' text stays out of the context: a short fixed note names them and tells the
 * model to read them, at the start of a session and again after compaction. The note does not change when a file
 * does, so the history before it is never rewritten and the model server can keep the conversation it holds (a
 * hybrid model such as Qwen4 reads the whole prompt again when an earlier message changes). `snapshot` files enter
 * with the note as text, as they are when the note is added, and are not replaced while it is visible: a file that a
 * program rewrites with what the current work needs (the guides of a task, say) comes back after compaction as it is
 * then, at no cost to the conversation the server keeps.
 *
 * @module @deepseek-ai/dsh-context-files
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-fs'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, UserMessage } from '@deepseek-ai/dsh-session'
// Type-only: the `compaction/prune` SessionEventMap merge (shadow price of a replacement).
import type {} from '@deepseek-ai/dsh-compaction'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-working-directory'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'context-files': { kind: 'context-files' } & ContextFormed
  }
}

/** Cordis plugin name used by loader diagnostics. */
export const name = 'context-files'

/** Services the plugin reads: agents for the pre-step hook, projections for its copy, the working directory for paths. */
export const inject = ['agents', 'sessionProjections', 'workingDirectory']

/** Plugin configuration. */
export interface Config {
  /**
   * Files kept in the model's context, relative to the session's working directory or absolute, such as
   * `docs/architecture.md`. A file that does not exist in a workspace is left out there. An empty list
   * adds nothing.
   */
  files: string[]
  /**
   * Paths that mark the workspaces where the files are added, such as `.studio/state.json`: when the list is not empty,
   * a workspace with none of them gets nothing, even when it has a listed file. Relative to the session's working
   * directory or absolute. An empty list adds the files in every workspace that has them.
   */
  onlyIn?: string[]
  /** Most bytes of one file that enter the context; a longer file is cut there, with a note. Defaults to 32768. */
  maxBytes?: number
  /**
   * `content` (the default): the files' text enters the context, and a changed file takes the place of the older
   * copy at the next turn. `pointer`: only a fixed note that names the files and asks the model to read them, added
   * at the start of a session and after compaction, never replaced while it is visible.
   */
  mode?: 'content' | 'pointer'
  /** Lines added to the pointer note, such as who keeps which file up to date. Pointer mode only. */
  note?: string
  /**
   * Files whose text enters with the pointer note, as they are when the note is added (start of a session, after
   * compaction), and is not replaced while the note is visible. In `content` mode they are kept like `files`.
   */
  snapshot?: string[]
}

/** Runtime schema for {@link Config}. */
export const Config: z<Config> = z.object({
  files: z.array(z.string().min(1)).default([]),
  onlyIn: z.array(z.string().min(1)).default([]),
  maxBytes: z.natural().default(32768),
  mode: z.union(['content', 'pointer'] as const).default('content'),
  note: z.string().default(''),
  snapshot: z.array(z.string().min(1)).default([]),
})

/** One file as it enters the context. */
export interface ContextFile {
  /** The path as configured. */
  path: string
  /** Its text, cut at the byte limit. */
  text: string
  /** Whether the text was cut. */
  truncated: boolean
}

/**
 * Cut a text at a byte limit without splitting a character.
 * @param text - the text.
 * @param maxBytes - most bytes kept.
 * @returns the text, and whether it was cut.
 */
export function clip(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= maxBytes) return { text, truncated: false }
  // A partial character at the cut decodes to U+FFFD: drop it.
  return { text: bytes.subarray(0, maxBytes).toString('utf8').replace(/�$/u, ''), truncated: true }
}

/** Keep a file's text from closing the frame it is shown in. */
function escapeFrame(text: string): string {
  return text.replaceAll('</system-reminder', '<\\/system-reminder').replaceAll('</file', '<\\/file')
}

/**
 * The model-facing text for the files.
 * @param files - the files, in configured order.
 * @returns the reminder that carries them.
 */
export function render(files: readonly ContextFile[]): string {
  const blocks = fileBlocks(files)
  return [
    '<system-reminder>',
    'Project files kept in your context. They are added again after the conversation is compacted; the file on disk is the latest version.',
    '',
    ...blocks,
    '</system-reminder>',
  ].join('\n')
}

/**
 * The text blocks of some files, each framed by its path.
 * @param files - the files, in configured order.
 * @returns one block per file.
 */
function fileBlocks(files: readonly ContextFile[]): string[] {
  return files.map(file => [
    `<file path="${file.path.replaceAll('"', '&quot;')}">`,
    escapeFrame(file.text).trimEnd(),
    ...file.truncated ? [`[cut: the file is longer; read ${file.path} for the rest]`] : [],
    '</file>',
  ].join('\n'))
}

/**
 * The model-facing note of pointer mode: the files by path, without their text, then the snapshot files' text.
 * @param paths - the paths of the files that exist, in configured order.
 * @param note - extra lines from the configuration, or empty.
 * @param snapshot - the snapshot files that exist, with their text.
 * @returns the reminder.
 */
export function renderPointer(paths: readonly string[], note = '', snapshot: readonly ContextFile[] = []): string {
  return [
    '<system-reminder>',
    ...paths.length === 0 ? [] : [
      `Project files you must read: ${paths.map(path => `\`${path}\``).join(', ')}. Their text is not in your context.`,
      '- Read each of them now with your file tool, before you continue the work. This note comes back after the conversation is compacted: read them again then.',
      '- Read them again whenever you need what they hold. The file on disk is always the latest version.',
    ],
    ...note.trim() === '' ? [] : note.trim().split('\n').map(line => line.trimEnd()),
    ...snapshot.length === 0 ? [] : [
      '',
      'These files are added as they were when this note was written; it comes back with their text after the conversation is compacted. Read a file again when you need its latest version.',
      '',
      ...fileBlocks(snapshot),
    ],
    '</system-reminder>',
  ].join('\n')
}

/**
 * The plugin's latest copy: its seq and text, or null before the first one. Whether it is still visible is read from
 * the Session's surface: a copy put in place has a seq above messages that stand after it, so a seq range does not
 * say whether a replacement covered it.
 */
const copyStateSchema = zod.object({
  seq: zod.number(),
  text: zod.string(),
}).nullable()

/** The text of a message, block by block. */
function textOf(message: UserMessage): string {
  return message.content.map(block => (block.type === 'text' ? block.text : '')).join('')
}

/**
 * Put a new copy of the files in the place of the older one. The shadow price of the older copy goes first, as the
 * token meter requires of every replacement; a copy is one text block, so its text prices it.
 * @param session - the agent's Session.
 * @param older - the older copy: its seq and text.
 * @param copy - the new copy.
 */
function replaceCopy(session: Session, older: { seq: number; text: string }, copy: UserMessage): void {
  const priced = createUserMessage({ content: [{ type: 'text', text: older.text }], source: { kind: name } })
  const seq = SessionSeq(older.seq)
  session.append('compaction/prune', { shadowedRange: { start: seq, end: seq }, shadowedSeqs: [seq], shadowedTokenCount: estimateMessage(priced) })
  session.append('user/message', copy, { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })
}

/**
 * Register the copy projection and the pre-step listener for the lifetime of `ctx`.
 * @param ctx - plugin context; the listener is disposed with it.
 * @param config - the files, the markers of the workspaces that get them, and the byte limit.
 * @returns when the projection is ready.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const pointer = config.mode === 'pointer'
  const snapshot = config.snapshot ?? []
  // In content mode a snapshot file is kept up to date like the others.
  const files = pointer ? config.files : [...config.files, ...snapshot.filter(path => !config.files.includes(path))]
  const onlyIn = config.onlyIn ?? []
  const maxBytes = config.maxBytes ?? 32768
  if (files.length === 0 && (!pointer || snapshot.length === 0)) return

  const projectionReady = ctx.sessionProjections.register({
    key: 'contextFiles',
    stateVersion: 2,
    stateSchema: copyStateSchema,
    init: () => null,
    apply: (state, event) => {
      if (event.type === 'user/message' && event.data.source.kind === name) {
        return { seq: event.seq, text: textOf(event.data) }
      }
      return state
    },
  })

  /** Read the given files that exist in the agent's working directory, when it is a marked workspace. */
  const read = async (agent: Agent, signal: AbortSignal, paths: readonly string[]): Promise<ContextFile[]> => {
    const fileSystem = ctx.get('fs')
    if (fileSystem === undefined) return []
    const cwd = await ctx.workingDirectory.ensure(agent, signal)
    const present = async (path: string): Promise<boolean> => {
      try {
        return await fileSystem.stat(await fileSystem.resolve(path, { cwd, signal }), signal) !== undefined
      } catch {
        signal.throwIfAborted()
        return false
      }
    }
    if (onlyIn.length > 0) {
      let marked = false
      for (const marker of onlyIn) {
        if (await present(marker)) {
          marked = true
          break
        }
      }
      if (!marked) return []
    }
    const found: ContextFile[] = []
    for (const path of paths) {
      try {
        const target = await fileSystem.resolve(path, { cwd, signal })
        const info = await fileSystem.stat(target, signal)
        if (info?.type !== 'file') continue
        found.push({ path, ...clip(await fileSystem.readText(target, signal), maxBytes) })
      } catch (error: unknown) {
        signal.throwIfAborted()
        ctx.logger.debug('context-files: cannot read %s: %o', path, error)
      }
    }
    return found
  }

  ctx.on('agent/pre-step', async ({ agent, step, signal }, next): Promise<PreStepDecision> => {
    const copies = await projectionReady
    ctx.fiber.assertActive()
    const decision = await next()
    // An empty first entry owns a no-step turn: nothing is sent, so nothing is added.
    if (decision.kind === 'reject' || signal.aborted || (step === 1 && decision.messages.length === 0)) return decision
    const latest = copies.stateOf(agent.session)
    const visible = latest !== null && agent.session.surface.nodes.includes(SessionSeq(latest.seq)) ? latest : null
    // Pointer mode: a visible note (or an older copy of the files) stays as it is until compaction drops it.
    if (pointer && visible !== null) return decision
    // A visible copy is refreshed only at the start of a turn.
    if (visible !== null && step !== 1) return decision
    const found = await read(agent, signal, files)
    const snapped = pointer && snapshot.length > 0 ? await read(agent, signal, snapshot) : []
    if (found.length === 0 && snapped.length === 0) return decision
    const text = pointer ? renderPointer(found.map(file => file.path), config.note, snapped) : render(found)
    if (visible !== null && visible.text === text) return decision
    const copy = createUserMessage({
      content: [{ type: 'text', text }],
      source: pointer
        ? { kind: name, form: 'notice', summary: [
          ...found.length === 0 ? [] : [`Project files to read: ${found.map(file => file.path).join(', ')}`],
          ...snapped.length === 0 ? [] : [`Files added as text: ${snapped.map(file => file.path).join(', ')}`],
        ].join('; ') }
        : { kind: name, form: 'snapshot', sections: found.map(file => ({ name: file.path, text: file.text })) },
    })
    // Changed files take the place of the older copy: one copy stays in the history.
    if (visible !== null) {
      replaceCopy(agent.session, visible, copy)
      return decision
    }
    return { ...decision, messages: [...decision.messages, copy] }
  })
  await projectionReady
}
