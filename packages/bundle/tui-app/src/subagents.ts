/**
 * The subagents of the shown Session as the terminal lists them: one row each under the status line, and the banner over a
 * subagent's conversation while it is open. Pure presentation over the parent's `subagentCatalog` projection and the
 * children's own logged events; no subagent is started, prompted or stopped here.
 * @module @deepseek-ai/dsh-tui-app/subagents
 */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionProjectionValues } from '@deepseek-ai/dsh-api-session-controller'
import { duration } from './metrics.ts'
import { fitRow, row, span, type Row, type Span } from './rich-text.ts'
import { safeText, tokens } from './terminal.ts'
import type { UiAction } from './actions.ts'

/** One child from the parent's catalog: its Session id, model-facing name, creation label and creation time. */
export interface SubagentEntry {
  readonly id: string
  readonly name: string
  readonly label: string
  readonly createdAt: number
}

/** What a child's own events say about its work so far. */
export interface SubagentActivity {
  /** `running` while a turn is open, `failed` when the latest turn ended other than completed, otherwise `done`. */
  readonly state: 'running' | 'done' | 'failed'
  /** Tool calls the child made. */
  readonly tools: number
  /** Input plus output tokens of the child's latest model response. */
  readonly tokens: number
  /** Start of the child's first turn. */
  readonly startedAt?: number
  /** End of the child's latest turn, absent while one is open. */
  readonly endedAt?: number
  /** Title of the child's latest tool call, the work in progress. */
  readonly lastTool?: string
}

/** One listed child: its catalog entry and its activity. */
export type SubagentRow = SubagentEntry & SubagentActivity

/** The child conversation shown in place of the parent's, with what its banner names. */
export interface SubagentHeading {
  readonly name: string
  readonly label: string
  readonly state: SubagentActivity['state']
}

/** Most child rows under the status line; more children are counted on one extra row. */
export const SUBAGENT_ROWS = 5

/**
 * The children the parent's `subagentCatalog` projection records, oldest first. External and malformed entries are
 * skipped: they have no local Session to show.
 * @param projections - the parent Session's projection values.
 * @returns the local children.
 */
export function catalogEntries(projections: SessionProjectionValues): SubagentEntry[] {
  const catalog = projections.subagentCatalog
  if (!Array.isArray(catalog)) return []
  return catalog.flatMap((value: unknown) => {
    if (value === null || typeof value !== 'object') return []
    const entry = value as { id?: unknown; createdAt?: unknown; mode?: unknown; name?: unknown; label?: unknown }
    if (typeof entry.id !== 'string' || entry.mode === 'external') return []
    const label = typeof entry.label === 'string' ? entry.label : ''
    const name = typeof entry.name === 'string' && entry.name !== '' ? entry.name : entry.id.slice(0, 8)
    return [{ id: entry.id, name, label, createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : 0 }]
  })
}

/**
 * Fold a child's events into its activity. A fork's inherited events belong to its parent and are skipped by the caller.
 * @param events - the child's own events, in log order.
 * @param running - whether the child's Agent is running now; a live status outranks the log.
 * @returns the child's activity.
 */
export function activityOf(events: Iterable<SessionEvent>, running: boolean): SubagentActivity {
  let tools = 0, used = 0, open = false, failed = false
  let startedAt: number | undefined, endedAt: number | undefined, lastTool: string | undefined
  for (const event of events) {
    switch (event.type) {
      case 'turn/start':
        startedAt ??= event.time
        open = true
        endedAt = undefined
        break
      case 'turn/end':
        open = false
        endedAt = event.time
        failed = event.data.reason.kind !== 'completed'
        break
      case 'tool/call':
        tools++
        lastTool = event.data.name
        break
      case 'assistant/message':
        if (event.data.usage !== undefined) used = event.data.usage.inputTokens + event.data.usage.outputTokens
        break
      default:
        break
    }
  }
  const state = running || open ? 'running' : failed ? 'failed' : 'done'
  return {
    state, tools, tokens: used,
    ...startedAt === undefined ? {} : { startedAt },
    ...state === 'running' || endedAt === undefined ? {} : { endedAt },
    ...lastTool === undefined ? {} : { lastTool },
  }
}

/**
 * The children listed under the status line: every running child, and every child created since the latest prompt the
 * person sent. A finished child stays listed until that next prompt.
 * @param rows - all children, oldest first.
 * @param since - time of the latest prompt the person sent.
 * @returns the listed children, oldest first.
 */
export function listedSubagents(rows: readonly SubagentRow[], since: number): SubagentRow[] {
  return rows.filter(value => value.state === 'running' || value.createdAt >= since)
}

/** `tool uses · tokens · time` of a child, the parts it has so far. */
function summary(value: SubagentRow, now: number): string {
  const parts = [`${value.tools} tool use${value.tools === 1 ? '' : 's'}`]
  if (value.tokens > 0) parts.push(`${tokens(value.tokens)} tokens`)
  if (value.startedAt !== undefined) parts.push(duration((value.endedAt ?? now) - value.startedAt))
  return parts.join(' · ')
}

/**
 * The rows under the status line, one a listed child: a spinner while it runs, `✓` when it is done and `✗` when its latest
 * turn failed, its name in bold, its label, and its tool uses, tokens and time (`Done (…)` once it has finished). Each row
 * opens the child's conversation when clicked. Past {@link SUBAGENT_ROWS} children, the newest rows stay and one row counts
 * the rest and names `/subagents`.
 * @param rows - the listed children, oldest first.
 * @param width - cells available.
 * @param spinner - the spinner glyph of the current frame.
 * @param now - current time in ms, for the running children's time.
 * @param selected - index into `rows` of the child the keyboard selects, if any.
 * @returns the rows, empty when no child is listed.
 */
export function subagentRows(rows: readonly SubagentRow[], width: number, spinner: string, now: number, selected?: number): Row[] {
  const hidden = Math.max(0, rows.length - SUBAGENT_ROWS)
  const out: Row[] = []
  if (hidden > 0) out.push(fitRow(row(span(`  +${hidden} more subagent${hidden === 1 ? '' : 's'} · /subagents lists them`, 'comment')), width))
  rows.forEach((value, index) => {
    if (index < hidden) return
    const open: UiAction = { kind: 'open-subagent', id: value.id }
    const glyph = value.state === 'running' ? span(spinner, 'accent', true) : value.state === 'done' ? span('✓', 'success', true) : span('✗', 'error', true)
    const pointer = index === selected ? span('› ', 'accent', true) : span('  ')
    const detail = value.state === 'running'
      ? `${value.lastTool === undefined ? '' : `${safeText(value.lastTool)} · `}${summary(value, now)}`
      : `${value.state === 'done' ? 'Done' : 'Failed'} (${summary(value, now)})`
    const parts: Span[] = [pointer, glyph, span(' '), span(safeText(value.name), 'text', true),
      ...value.label === '' ? [] : [span(` · ${safeText(value.label).replaceAll(/\s+/gu, ' ')}`, 'muted')], span(` · ${detail}`, 'comment')]
    const line = fitRow(row(...parts.map(part => ({ ...part, action: open }))), width)
    out.push(index === selected ? { spans: line.spans.map(part => ({ ...part, inverse: part.text.trim() !== '' })) } : line)
  })
  return out
}

/**
 * The banner over an open child conversation: `← main` to return, the child's name and label, and its state.
 * @param heading - the child shown.
 * @param width - cells available.
 * @returns the banner row.
 */
export function subagentBanner(heading: SubagentHeading, width: number): Row {
  const back: UiAction = { kind: 'close-subagent' }
  const state = heading.state === 'running' ? span('running', 'accent') : heading.state === 'done' ? span('done', 'success') : span('failed', 'error')
  return fitRow(row({ ...span('← main', 'accent', true), action: back }, span('   subagent ', 'muted'), span(safeText(heading.name), 'text', true),
    ...heading.label === '' ? [] : [span(` · ${safeText(heading.label).replaceAll(/\s+/gu, ' ')}`, 'muted')], span(' · ', 'muted'), state,
    { ...span('   Esc returns to the main conversation', 'comment'), action: back }), width)
}
