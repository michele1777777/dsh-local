/**
 * Terminal surface over the Web's SessionController and per-session presets.
 * The terminal never assembles LLM requests, replaces history or restores model
 * configuration itself. Those operations belong to the shared business API.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { createElement } from 'react'
import { render, type Instance } from 'ink'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { parseCommand } from '@deepseek-ai/dsh-commands'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionControlFrame, SessionProjectionValues, SkillEntry } from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-api-job-controller'
import type {} from '@deepseek-ai/dsh-jobs'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-smart-approval'
import type {} from '@deepseek-ai/dsh-local-model-readiness'
import type {} from '@deepseek-ai/dsh-permission-presets'
import { foldPermissionAudit } from './permission-audit.ts'
import { AUTO_PERMISSION } from './screen.ts'
import type { AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-cmdline'
import type {} from '@deepseek-ai/dsh-token-meter'
import type {} from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-goal'
import type {} from '@deepseek-ai/dsh-session-title'
import { copyText, readClipboardImage } from './clipboard.ts'
import { editDraft } from './external-editor.ts'
import { claimTerminal } from './terminal-guard.ts'
import { codeBlocks } from './code-blocks.ts'
import { composerError, UsageError } from './composer-error.ts'
import { createSessionBrowser } from './session-browser.ts'
import { followJob } from './job-observer.ts'
import { App, type Controller } from './app.tsx'
import { TerminalBackend } from './backend.ts'
import { mergeCommands } from './commands.ts'
import { once, type Pending } from './interaction.ts'
import { formatItem, runPlain } from './plain.ts'
import { formatCandidates, listCandidates, mostRecent, resolveCandidate, type Candidate } from './sessions.ts'
import { backgroundWaits, InterruptRecovery, submitMode, wakeParked } from './queue.ts'
import { createStore, projectionsAfter, queueOf, type Picker, type Store } from './store.ts'
import { activityOf, catalogEntries, type SubagentActivity, type SubagentRow } from './subagents.ts'
import { addNotice, addShell, applyChunk, applyEvent, emptyTranscript, endStream, splitSettled, type Presenters, type ShellItem } from './transcript.ts'
import { shellPromptText, startShell, type ShellRun } from './shell.ts'
import { themeName } from './theme.ts'
import { safeText } from './terminal.ts'
import { ANIMATION_ASSETS, SceneAnimations, type SceneAssetError } from './animation.ts'

export const name = 'tui-runner'
export const inject = ['agentDefaultModel', 'agents', 'attachments', 'sessionController', 'sessionQuery', 'sessionProjections', 'sessions']
/** Startup request for the terminal chat, normally supplied by `tui-startup`. */
export interface Config {
  /** Opening prompt submitted to the new session at startup. */
  task?: string
  /** Exact saved-session ID to resume. */
  resumeId?: string
  /** Open the searchable saved-session picker at startup. */
  pick?: boolean
  /** Resume the latest active session in this directory. */
  continueLast?: boolean
  /** Include sessions from other directories in the picker. */
  all?: boolean
  /** Provider/model selection applied to the opened session. */
  model?: string
  /** Model-supported reasoning effort applied to the opened session. */
  effort?: string
  /** Agent preset name for a new session. */
  preset?: string
  /** Most characters of a `!` command's stdout, and of its stderr, staged for the model; longer output keeps its end. */
  shellOutputMaxChars: number
}
export const Config: z<Config> = z.object({
  task: z.string(), resumeId: z.string(), pick: z.boolean(), continueLast: z.boolean(),
  all: z.boolean(), model: z.string(), effort: z.string(), preset: z.string(),
  shellOutputMaxChars: z.natural().min(1).default(30_000),
})
/** Process output and exit hooks used by the line-oriented fallback and shutdown. */
export interface TuiIo { write: (text: string) => void; exit: (code: number) => void }
function* events(agent: Agent): Generator<SessionEvent> {
  for (let seq = 0; seq < agent.session.seq; seq++) {
    // oxlint-disable-next-line typescript/no-deprecated -- Full transcript replay, not model history assembly.
    const event = agent.session.eventAt(SessionSeq(seq))
    if (event !== undefined) yield event
  }
}
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)
/** Delay that folds a burst of subagent events into one refresh of the subagent rows. */
const SUBAGENT_REFRESH_MS = 250

/**
 * Open or resume a session and run the chat until exit: the Ink UI when stdin and stdout are terminals, otherwise the line-oriented
 * loop. Returns without effect when the session services are absent.
 * @param ctx - Cordis context providing the injected session services.
 * @param config - startup request.
 * @param io - output sink and exit hook.
 * @throws Error when `continueLast` finds no saved session, or `pick` runs without a terminal.
 */
export async function run(ctx: Context, config: Config, io: TuiIo): Promise<void> {
  await ctx.get('loader')?.await()
  const sessions = ctx.get('sessions')
  if (sessions === undefined || ctx.get('sessionController') === undefined) return
  const tty = process.stdin.isTTY && process.stdout.isTTY
  const backend = new TerminalBackend(ctx, Intl.DateTimeFormat().resolvedOptions().timeZone)
  const launchCwd = process.cwd()
  const browser = createSessionBrowser(backend.api, ctx.sessionQuery)
  const store: Store = createStore({
    transcript: emptyTranscript(), status: 'idle', pending: [], selection: ctx.agentDefaultModel.currentSelection(),
    sessionId: '', cwd: launchCwd, title: '', preset: undefined, theme: process.env.NO_COLOR === undefined ? themeName(process.env.DSH_TUI_THEME) : 'mono',
    mouse: process.env.DSH_TUI_MOUSE !== 'off',
    layout: process.env.DSH_TUI_LAYOUT === 'single' ? 'single' : process.env.DSH_TUI_LAYOUT === 'split' ? 'split' : 'auto',
    links: process.env.DSH_TUI_LINKS !== 'off' && process.env.TERM !== 'dumb',
    notifications: process.env.DSH_TUI_NOTIFY === 'off' ? 'off' : process.env.DSH_TUI_NOTIFY === 'desktop' ? 'desktop' : 'bell',
    terminalTitle: process.env.DSH_TUI_TITLE !== 'off', motion: process.env.DSH_TUI_MOTION !== 'off',
    expandedTools: false, hint: undefined, exiting: false, busy: undefined, picker: undefined,
    queue: [], jobs: [], projections: {}, attachments: [], viewEpoch: 0, hiddenBefore: 0, recoveredInput: undefined, skills: [],
  })
  let current: Agent | undefined
  let ink: Instance | undefined
  let commandAbort: AbortController | undefined
  let shellRun: ShellRun | undefined
  let controlAbort: AbortController | undefined
  let controlTask: Promise<void> | undefined
  let shutdownTask: Promise<void> | undefined
  let commandDrain: Promise<void> | undefined
  let creating: Promise<void> | undefined
  let requestedExitCode = 0
  let startupSelectionPending = config.model !== undefined || config.effort !== undefined
  let lastListed: Candidate[] = []
  let pendingOpeningPrompt = config.pick === true ? config.task : undefined
  let viewingId: string | undefined
  let subagentTimer: ReturnType<typeof setTimeout> | undefined
  const coldActivity = new Map<string, SubagentActivity>()
  const lifetime = new AbortController()
  const owned = new Set<Agent>()
  const notice = (text: string, level: 'info' | 'error' | 'success' = 'info'): void => {
    store.update((state) => { addNotice(state.transcript, text, level) })
  }
  const plural = (count: number): string => `${count} queued message${count === 1 ? '' : 's'}`
  // The shared cancel keeps queued and steering input (`keepInbox`) but wakes
  // nothing, so without this it would wait for another prompt.
  const recovery = new InterruptRecovery({
    active: agent => agent === current && !lifetime.signal.aborted,
    sending: (count) => { notice(`Interrupted · sending ${plural(count)} · interrupt again to keep the rest queued.`) },
    kept: (count) => { notice(`Interrupted · ${plural(count)} kept · Enter on an empty prompt sends ${count === 1 ? 'it' : 'them'}.`) },
    failed: (error) => { notice(`Queued messages were kept: ${errorText(error)}`, 'error') },
  })
  const present: Presenters = {
    call(toolName, args) {
      try { return ctx.get('tools')?.get(toolName, current)?.presentCall?.(args) ?? { card: 'generic', title: toolName, rawInput: args } }
      catch { return { card: 'generic', title: toolName, rawInput: args } }
    },
    result(toolName, args, result) {
      try { return ctx.get('tools')?.get(toolName, current)?.presentResult?.(args, result) }
      catch { return undefined }
    },
  }
  const defaultPermission = (): string | undefined => {
    // An unknown configured default throws when read; the status line then names every preset.
    try { return ctx.get('permissionPresets')?.defaultPreset }
    catch { return undefined }
  }
  const goalActivation = (agent: Agent): 'armed' | 'disarmed' | undefined => {
    // Same read used by the Web goal surface; activation is process-local,
    // not inferred from the persisted goal phase on resume.
    try { return ctx.get('goals')?.get(agent)?.activation }
    catch { return undefined }
  }
  ctx.on('goal/activation-changed', (event) => {
    if (event.sessionId === current?.id) store.update((state) => { state.goalActivation = event.goal?.activation })
  })
  const applyControl = (frame: SessionControlFrame): void => {
    if (current === undefined || lifetime.signal.aborted) return
    const id = current.id
    if (frame.type !== 'baseline' && frame.sessionId !== id) return
    store.update((state) => {
      state.projections = projectionsAfter(state.projections, frame, id)
      // The pending queue is the shared `inbox` projection (Web QueueDock reads the same value).
      state.queue = queueOf(state.projections)
      if (current !== undefined) { state.selection = backend.selection(current); state.goalActivation = goalActivation(current) }
      state.defaultPermission = defaultPermission()
      const title = state.projections.title
      if (typeof title === 'string') state.title = title
      const preset = state.projections.agentPreset
      if (typeof preset === 'string') state.preset = preset
    })
    scheduleSubagents()
  }
  const attach = async (agent: Agent): Promise<void> => {
    controlAbort?.abort()
    await controlTask
    current = agent
    owned.add(agent)
    store.update((state) => {
      state.transcript = emptyTranscript()
      state.permissionAudit = []
      state.reviewingApprovals = 0
      state.approvalPolicy = ctx.get('approval') === undefined ? undefined : ctx.get('approval')?.config.policy ?? 'ask'
      for (const event of events(agent)) {
        applyEvent(state.transcript, event, present, true)
        if (event.type === 'approval/asked' || event.type === 'approval/decided') {
          state.permissionAudit = foldPermissionAudit(state.permissionAudit ?? [], event, String(agent.id))
        }
        if (event.type === 'approval/policy') state.approvalPolicy = event.data.policy
      }
      state.goalActivation = goalActivation(agent)
      state.defaultPermission = defaultPermission()
      state.panel = undefined
      state.sessionId = String(agent.id)
      state.cwd = agent.session.header.cwd ?? launchCwd
      state.status = agent.status
      state.selection = backend.selection(agent)
      state.modelReadiness = ctx.get('modelReadiness')?.get(agent)
      state.projections = ctx.sessionProjections.snapshot(agent.session).values as SessionProjectionValues
      state.title = typeof state.projections.title === 'string' ? state.projections.title : ''
      state.preset = typeof state.projections.agentPreset === 'string' ? state.projections.agentPreset : undefined
      state.queue = queueOf(state.projections)
      state.pending = []; state.jobs = []; state.selectedJob = undefined; state.jobDetail = undefined; state.attachments = []
      state.picker = undefined; state.hiddenBefore = 0; state.viewEpoch++; state.skills = []
      state.subagents = []; state.subagentsSince = Date.now(); state.viewing = undefined
    })
    viewingId = undefined
    coldActivity.clear()
    refreshSubagents()
    void listSkills(lifetime.signal).catch((error: unknown) => { if (!lifetime.signal.aborted) notice(`Skills: ${errorText(error)}`, 'error') })
    // The exact baseline + live replacement stream used by Web, not a TUI queue mirror.
    const controller = new AbortController()
    controlAbort = controller
    const control = (async () => {
      for await (const frame of backend.api.control(controller.signal)) applyControl(frame)
    })().catch((error: unknown) => { if (!controller.signal.aborted) notice(`Session control: ${errorText(error)}`, 'error') })
    // Background jobs ride the job Remote's whole-set roster stream, as on Web.
    const jobController = ctx.get('jobController')
    const roster = jobController === undefined ? Promise.resolve() : (async () => {
      for await (const frame of jobController.list({ sessionId: agent.id }, controller.signal)) {
        if (current !== agent || lifetime.signal.aborted) return
        store.update((state) => { state.jobs = frame.jobs })
      }
    })().catch((error: unknown) => { if (!controller.signal.aborted) notice(`Background jobs: ${errorText(error)}`, 'error') })
    controlTask = Promise.all([control, roster]).then(() => undefined)
  }
  const requireAgent = (): Agent => {
    if (current === undefined) throw new Error('Choose a session with /resume, or create one with /new.')
    return current
  }
  const requireSwitchable = (): void => {
    if (current?.status === 'running' || store.getState().pending.length > 0) {
      throw new Error('Stop the current turn with Esc before switching sessions. No work has been discarded.')
    }
    if (store.getState().attachments.length > 0) throw new Error('Send staged attachments, or remove them with ×, before switching sessions.')
  }
  const belongsToCurrent = (agent: Agent): boolean => {
    let candidate: Agent | undefined = agent
    const visited = new Set<string>()
    while (candidate !== undefined && !visited.has(String(candidate.id))) {
      if (candidate === current) return true
      visited.add(String(candidate.id))
      const parent: SessionId | undefined = candidate.session.header.parentSession
      candidate = parent === undefined ? undefined : ctx.agents.get(parent)
    }
    return false
  }
  // Subagents of the shown Session: their rows under the status line, and one child's conversation shown in place of the
  // main one. Rows read the parent's catalog projection and each child's own events; a fork's inherited prefix is skipped.
  const ownEvents = (agent: Agent): SessionEvent[] => [...events(agent)].slice(Number(agent.session.inheritedEventCount))
  const childOf = (session: { id: SessionId }): Agent | undefined => {
    const child = ctx.agents.get(session.id)
    return child !== undefined && child !== current && belongsToCurrent(child) ? child : undefined
  }
  const refreshSubagents = (): void => {
    if (current === undefined || lifetime.signal.aborted) return
    const entries = catalogEntries(store.getState().projections)
    const rows: SubagentRow[] = entries.map((entry) => {
      const child = ctx.agents.get(brandString<SessionId>(entry.id))
      if (child !== undefined) return { ...entry, ...activityOf(ownEvents(child), child.status === 'running') }
      const cold = coldActivity.get(entry.id)
      if (cold === undefined) void readCold(entry.id)
      return { ...entry, ...cold ?? { state: 'done', tools: 0, tokens: 0 } }
    })
    store.update((state) => {
      state.subagents = rows
      const shown = state.viewing === undefined ? undefined : rows.find(value => value.id === state.viewing?.id)
      if (state.viewing !== undefined && shown !== undefined) state.viewing = { ...state.viewing, state: shown.state }
    })
  }
  /** A child without a live Agent is read once from its log; nothing is resumed. */
  const readCold = async (id: string): Promise<void> => {
    coldActivity.set(id, { state: 'done', tools: 0, tokens: 0 })
    try {
      using observed = await ctx.sessionQuery.observeSession(brandString<SessionId>(id), { signal: lifetime.signal })
      coldActivity.set(id, activityOf(observed.events.slice(Number(observed.inheritedEventCount)), false))
    } catch (error) {
      if (!lifetime.signal.aborted) notice(`Subagent ${id}: ${errorText(error)}`, 'error')
      return
    }
    scheduleSubagents()
  }
  const scheduleSubagents = (): void => {
    if (subagentTimer !== undefined) return
    subagentTimer = setTimeout(() => { subagentTimer = undefined; refreshSubagents() }, SUBAGENT_REFRESH_MS).unref()
  }
  const openSubagent = async (spec: string, signal: AbortSignal): Promise<void> => {
    const entries = catalogEntries(store.getState().projections)
    const entry = entries.find(value => value.id === spec) ?? entries.find(value => value.name === spec)
    if (entry === undefined) throw new UsageError(`No subagent named ${spec} in this session`, '/subagent <name | id> · /subagents lists them')
    const id = brandString<SessionId>(entry.id)
    const live = ctx.agents.get(id)
    let list: SessionEvent[]
    if (live === undefined) {
      using observed = await ctx.sessionQuery.observeSession(id, { signal })
      list = observed.events.slice(Number(observed.inheritedEventCount))
    } else list = ownEvents(live)
    const transcript = emptyTranscript()
    for (const event of list) applyEvent(transcript, event, present, true)
    const activity: SubagentActivity = live === undefined ? coldActivity.get(entry.id) ?? activityOf(list, false) : activityOf(list, live.status === 'running')
    viewingId = entry.id
    store.update((state) => {
      state.viewing = { id: entry.id, name: entry.name, label: entry.label, state: activity.state, transcript }
      state.picker = undefined; state.panel = undefined; state.viewEpoch++
    })
  }
  const closeSubagent = (): void => {
    if (viewingId === undefined) return
    viewingId = undefined
    store.update((state) => { state.viewing = undefined; state.viewEpoch++ })
  }
  const pickSubagents = (): void => {
    const rows = store.getState().subagents ?? []
    if (rows.length === 0) { notice('No subagents in this session yet.'); return }
    if (!tty) { notice(rows.map(value => `${value.name} [${value.state}] ${value.label}`).join('\n')); return }
    openPicker({ kind: 'subagents', title: `Subagents · ${rows.length}`, rows: [...rows].reverse().map(value => ({
      id: value.id, label: value.name, current: value.id === viewingId,
      detail: `${value.state === 'running' ? 'running' : value.state === 'done' ? 'done' : 'failed'} · ${value.tools} tool use${value.tools === 1 ? '' : 's'}${value.label === '' ? '' : ` · ${value.label.replaceAll(/\s+/gu, ' ')}`}`,
      command: `/subagent ${value.id}` })) })
  }
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (viewingId !== undefined && String(agent.id) === viewingId) {
      store.update((state) => {
        if (state.viewing === undefined) return
        if (frame.type === 'end') endStream(state.viewing.transcript)
        else if (frame.type === 'chunk') applyChunk(state.viewing.transcript, frame.chunk, frame.time)
      }, frame.type === 'chunk')
      return
    }
    if (agent !== current) return
    // Tokens arrive faster than a terminal can repaint a long transcript.
    // Folding them is immediate; announcing the result waits for a frame.
    store.update((state) => {
      if (frame.type === 'end') endStream(state.transcript)
      else if (frame.type === 'chunk') applyChunk(state.transcript, frame.chunk, frame.time)
    }, frame.type === 'chunk')
  })
  ctx.on('smart-approval/status', ({ agent, reviewing }) => {
    if (!belongsToCurrent(agent)) return
    store.update((state) => { state.reviewingApprovals = Math.max(0, (state.reviewingApprovals ?? 0) + (reviewing ? 1 : -1)) })
  })
  ctx.on('model-readiness/changed', ({ sessionId, readiness }) => {
    if (sessionId === current?.session.id) store.update((state) => { state.modelReadiness = readiness ?? undefined })
  })
  ctx.on('session/event', (session, event) => {
    const own = session === current?.session
    if (!own && childOf(session) !== undefined) {
      scheduleSubagents()
      if (String(session.id) === viewingId) {
        store.update((state) => { if (state.viewing !== undefined) applyEvent(state.viewing.transcript, event, present, false) })
      }
    }
    if (!own) {
      if (event.type !== 'approval/asked' && event.type !== 'approval/decided') return
      const child = ctx.agents.get(session.id)
      if (child === undefined || !belongsToCurrent(child)) return
    }
    store.update((state) => {
      if (event.type === 'approval/asked' || event.type === 'approval/decided') {
        state.permissionAudit = foldPermissionAudit(state.permissionAudit ?? [], event, String(session.id))
      }
      if (!own) return
      applyEvent(state.transcript, event, present, false)
      if (event.type === 'session/title') state.title = event.data.title
      if (event.type === 'approval/policy') state.approvalPolicy = event.data.policy
      if (event.type === 'request/header' || event.type === 'model/selection') state.selection = backend.selection(requireAgent())
    })
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (agent === current) store.update((state) => { state.status = status })
    else if (childOf(agent.session) !== undefined) scheduleSubagents()
    recovery.status(agent, status)
    if (status === 'idle' && owned.has(agent)) {
      void sessions.flush(agent.session).catch((error: unknown) => { notice(`Save failed: ${errorText(error)}`, 'error') })
    }
  })
  ctx.on('agent/error', ({ agent, error }) => {
    if (agent === current) notice(errorText(error), 'error')
  })
  const removePending = (id: string): void => {
    store.update((state) => { state.pending = state.pending.filter(entry => entry.id !== id) })
  }
  ctx.on('approval/request', (request, next) => {
    if (!belongsToCurrent(request.agent)) return next()
    if (!tty) { notice(`Approval for ${request.toolName} requires a terminal; denied.`, 'error'); return Promise.resolve<ApprovalOutcome>('unavailable') }
    if (request.signal?.aborted || lifetime.signal.aborted) return Promise.resolve<ApprovalOutcome>('cancelled')
    return new Promise<ApprovalOutcome>((resolveApproval) => {
      const id = randomUUID()
      const abort = (): void => { settle('cancelled') }
      const settle = once((outcome: ApprovalOutcome) => {
        request.signal?.removeEventListener('abort', abort)
        lifetime.signal.removeEventListener('abort', abort)
        removePending(id); resolveApproval(outcome)
      })
      request.signal?.addEventListener('abort', abort, { once: true })
      lifetime.signal.addEventListener('abort', abort, { once: true })
      const call = request.callId === undefined ? undefined : store.getState().transcript.items.find(item => item.kind === 'tool' && item.id === request.callId)
      // The approving human must be able to inspect the complete arguments,
      // including calls made by an owned subagent, not just a shortened title.
      let detail = call?.kind === 'tool' ? `${call.call.title}\n${JSON.stringify(call.args, null, 2)}` : undefined
      if (request.callId !== undefined) {
        for (const event of events(request.agent)) {
          if (event.type === 'tool/call' && event.data.callId === request.callId) detail = event.data.arguments
        }
      }
      const pending: Pending = {
        kind: 'approval', id, toolName: request.toolName, reason: request.reason,
        detail, owner: String(request.agent.id), cwd: request.agent.session.header.cwd, resolve: settle,
      }
      store.update((state) => { state.pending.push(pending) })
    })
  })
  ctx.on('user-questions/request', (request, next) => {
    if (!tty || current === undefined || (request.agent !== undefined && !belongsToCurrent(request.agent))) return next()
    if (request.signal?.aborted || lifetime.signal.aborted) return Promise.reject(new Error('Question withdrawn'))
    return new Promise<AskUserQuestionAnswer>((resolveQuestion, rejectQuestion) => {
      const id = randomUUID()
      const abort = (): void => { settle(undefined, new Error('Question withdrawn')) }
      const settle = once((answer: AskUserQuestionAnswer | undefined, error?: unknown) => {
        request.signal?.removeEventListener('abort', abort)
        lifetime.signal.removeEventListener('abort', abort)
        removePending(id)
        if (answer === undefined) rejectQuestion(error instanceof Error ? error : new Error('Question cancelled'))
        else resolveQuestion(answer)
      })
      request.signal?.addEventListener('abort', abort, { once: true })
      lifetime.signal.addEventListener('abort', abort, { once: true })
      store.update((state) => { state.pending.push({ kind: 'question', id, questions: request.questions, resolve: (answer) => { settle(answer) }, reject: (error) => { settle(undefined, error) } }) })
    })
  })

  const openPicker = (picker: Picker): void => { store.update((state) => { state.picker = picker }) }
  const browseSessions = async (all = false): Promise<void> => {
    browser.clear()
    lastListed = await listCandidates(ctx, launchCwd, all, commandAbort?.signal ?? lifetime.signal)
    if (!tty) { notice(lastListed.length === 0 ? 'No saved sessions.' : formatCandidates(lastListed).join('\n')); return }
    // Without a session behind it (`dsh resume`), the picker has no chat to return to.
    openPicker({ kind: 'sessions', title: all ? 'Resume · all directories' : 'Resume · this directory', all, quitOnClose: current === undefined,
      rows: lastListed.map(row => ({ id: String(row.id), label: row.label, current: row.id === current?.id,
        detail: `${new Date(row.updatedAt).toLocaleString()} · ${row.cwd}${row.running ? ' · running' : ''}`,
        command: `/resume ${row.id}` })) })
  }
  const resume = async (spec: string): Promise<void> => {
    requireSwitchable()
    if (spec === '' || spec === '--all') { await browseSessions(spec === '--all'); return }
    const matches = await listCandidates(ctx, launchCwd, true)
    const candidate = spec === '--last' ? (await listCandidates(ctx, launchCwd))[0]
      : /^\d+$/u.test(spec) ? lastListed[Number(spec) - 1] : resolveCandidate(matches, spec)
    if (spec === '--last' && candidate === undefined) throw new Error('No saved session in this directory. Use /new to start one.')
    if (/^\d+$/u.test(spec) && candidate === undefined) throw new Error('No session with that number. Open /resume again.')
    const id = candidate?.id ?? brandString<SessionId>(spec)
    if (id === current?.id) { store.update((state) => { state.picker = undefined }); return }
    if (current !== undefined) await sessions.flush(current.session)
    await attach(await backend.resume(id))
    notice(`Resumed ${id}`, 'success')
  }
  const pickModel = async (): Promise<void> => {
    const catalog = await backend.api.modelCatalog()
    const rows = catalog.groups.flatMap(group => group.models.map(model => ({ id: `${group.id}/${model.id}`, label: model.name, current: `${group.id}/${model.id}` === `${store.getState().selection.provider}/${store.getState().selection.model}`,
      detail: `${group.id}/${model.id}${model.description === undefined ? '' : ` · ${model.description}`}`, command: `/model ${group.id}/${model.id}` })))
    for (const failure of catalog.failures) notice(`${failure.name}: ${failure.message}`, 'error')
    if (tty) openPicker({ kind: 'models', title: 'Select model', rows })
    else notice(rows.map(row => `${row.id}  ${row.label}`).join('\n') || 'No models available.')
  }
  /** Read the current session's user-invocable skills and publish them to the `/` popup. */
  const listSkills = async (signal: AbortSignal): Promise<readonly SkillEntry[]> => {
    const catalog = ctx.get('sessionSkillCatalog')
    if (catalog === undefined) throw new Error('The skill catalog is not mounted in this composition.')
    const agent = requireAgent()
    const { skills } = await catalog.list({ sessionId: agent.id }, signal)
    if (current === agent) store.update((state) => { state.skills = skills })
    return skills
  }
  const pickSkills = async (signal: AbortSignal): Promise<void> => {
    const skills = await listSkills(signal)
    openPicker({ kind: 'skills', title: `Skills · ${skills.length} available`,
      rows: skills.map(skill => ({ id: skill.name, label: skill.name, detail: skill.description.replaceAll(/\s+/gu, ' ').trim(), draft: `/${skill.name} ` })) })
  }
  const ensureSession = async (): Promise<void> => {
    if (current !== undefined) return
    creating ??= backend.create(launchCwd, config.preset).then(attach).finally(() => { creating = undefined })
    await creating
  }
  const setModel = async (spec: string): Promise<void> => {
    const index = spec.indexOf('/')
    if (index <= 0 || index === spec.length - 1) throw new UsageError('/model needs a provider and a model', '/model provider/model')
    // Deliberately do not carry an effort from an unrelated model. The shared
    // controller resolves adapter defaults and persists the selected route.
    const selection = await backend.select(requireAgent(), { provider: spec.slice(0, index), model: spec.slice(index + 1) })
    if (selection.sessionId !== undefined) await resume(selection.sessionId)
    store.update((state) => { state.selection = selection; state.picker = undefined })
    notice(`Model: ${selection.provider}/${selection.model}`, 'success')
  }
  const setEffort = async (raw: string): Promise<void> => {
    const agent = requireAgent()
    const selected = backend.selection(agent)
    if (raw === '') {
      const catalog = await backend.api.modelCatalog()
      const model = catalog.groups.find(group => group.id === selected.provider)?.models.find(model => model.id === selected.model)
      const rows = [{ id: 'default', label: 'Provider default', current: selected.reasoningEffort === undefined, detail: 'Clear the explicit effort selection', command: '/effort default' },
        ...(model?.reasoning?.efforts ?? []).map(effort => ({ id: effort.id, label: effort.name, current: selected.reasoningEffort === effort.id, detail: effort.description ?? effort.id, command: `/effort ${effort.id}` }))]
      if (tty) openPicker({ kind: 'efforts', title: `Reasoning effort · ${selected.model}`, rows })
      else notice(rows.map(row => `${row.id}  ${row.detail}`).join('\n'))
      return
    }
    const selection = await backend.select(agent, { provider: selected.provider, model: selected.model, ...(raw === 'default' ? {} : { reasoningEffort: raw }) })
    store.update((state) => { state.selection = selection; state.picker = undefined })
    notice(`Reasoning effort: ${selection.reasoningEffort ?? 'provider default'}`, 'success')
  }
  const stageClipboard = async (): Promise<void> => {
    const agent = requireAgent(), epoch = store.getState().viewEpoch
    const signal = commandAbort?.signal ?? lifetime.signal
    const image = await readClipboardImage(ctx.attachments.imageLimits.maxMessageImageBytes, { signal })
    signal.throwIfAborted()
    lifetime.signal.throwIfAborted()
    if (current !== agent || epoch !== store.getState().viewEpoch) throw new Error('Session changed while reading the clipboard. Nothing was attached; paste again in the intended session.')
    const name = `clipboard-${randomUUID().slice(0, 8)}.png`
    // Identical image PromptContentPart to Web. Admission is still
    // performed by the shared controller at send time, including total limits.
    store.update((state) => { state.attachments.push({ name, part: { type: 'image', mediaType: image.mediaType, data: image.data.toString('base64'), name } }); state.hint = `Image staged: ${image.width}×${image.height}. Add a prompt and send; × removes it.` })
  }
  // Replaced by the terminal claim while the fullscreen renderer owns the TTY.
  let terminalWrite = (value: string): void => { process.stdout.write(value) }
  const copyLocal = (text: string, signal: AbortSignal = lifetime.signal) =>
    copyText(text, { signal, ...(tty ? { write: (value: string) => { terminalWrite(value) } } : {}) })
  const status = (): string => {
    const s = store.getState()
    return [`Session: ${s.sessionId || '(not selected)'}`, `Title: ${s.title || '(untitled)'}`, `Directory: ${s.cwd}`,
      `Preset: ${s.preset ?? '(deployment default)'}`, `Model: ${s.selection.provider}/${s.selection.model}`,
      `Effort: ${s.selection.reasoningEffort ?? 'provider default'}`, `State: ${s.busy ?? s.status} · queued: ${s.queue.length}`,
      `Context (approximate): ${JSON.stringify(s.projections.contextPressure ?? {})}`,
      `Accumulated usage: ${JSON.stringify(s.projections.tokenUsage ?? {})}`].join('\n')
  }
  /**
   * Empty Enter forces pending human input. Steering held behind
   * a command or job wait moves those waits to the background, so the agent reads it
   * at once and is told when the jobs finish; anything else interrupts active work,
   * then wakes the pending input.
   */
  const sendQueue = async (): Promise<void> => {
    const agent = requireAgent()
    const pending = [...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(message => message.source.kind === 'user')
    if (!pending) return
    if (agent.status === 'running') {
      const jobs = ctx.get('jobs')
      const moved = jobs === undefined ? 0 : backgroundWaits(agent, owner => jobs.releaseWaits(owner))
      if (moved > 0) {
        notice(`Moved ${moved === 1 ? 'a running command' : `${moved} running commands`} to the background · the agent reads your message now and is told when ${moved === 1 ? 'it finishes' : 'they finish'}.`)
        return
      }
      backend.api.cancel({ sessionId: agent.id })
      await recovery.interrupted(agent, true)
    } else {
      const count = wakeParked(agent)
      store.update((state) => { state.hint = `Sending ${plural(count)}.` })
    }
  }
  const localCommand = async (name: string, raw: string): Promise<boolean> => {
    const arg = raw.trim()
    switch (name) {
      case 'copy': {
        if (arg !== '' && arg !== 'code' && arg !== 'raw') throw new UsageError('/copy takes code, raw or nothing', '/copy [code | raw]')
        const items = store.getState().transcript.items.filter(item => item.kind === 'assistant')
        const text = arg === 'code' ? items.flatMap(item => codeBlocks(item.text)).at(-1)?.text : items.filter(item => item.text !== '').at(-1)?.text
        if (text === undefined) throw new Error(arg === 'code' ? 'No code block to copy.' : 'No assistant answer to copy.')
        const result = await copyLocal(text, commandAbort?.signal ?? lifetime.signal)
        store.update((state) => { state.hint = result.confirmed ? 'Copied original text to clipboard.' : 'Copy sent to terminal via OSC 52; check terminal clipboard permissions.' })
        return true
      }
      case 'help':
        if (tty) store.update((state) => { state.panel = 'help' })
        else notice(controller.commands().map(entry => `/${entry.name.padEnd(14)} ${entry.description}`).join('\n'))
        return true
      case 'status': case 'context':
        if (tty) store.update((state) => { state.panel = 'context' })
        else notice(status())
        return true
      case 'permission': {
        if (arg !== '' || !tty) return false
        const service = ctx.get('permissionPresets')
        if (service === undefined) throw new Error('Permission presets are unavailable in this profile.')
        await ensureSession()
        const selected = service.current(requireAgent().session)
        openPicker({ kind: 'permissions', title: 'Permissions · current session', rows: service.catalog().options.map(option => ({
          id: option.value,
          label: option.value === AUTO_PERMISSION.value ? AUTO_PERMISSION.label : option.name,
          detail: option.value === AUTO_PERMISSION.value ? `${AUTO_PERMISSION.summary} ${AUTO_PERMISSION.ask}` : option.description ?? option.value,
          command: `/permission ${option.value}`, current: option.value === selected,
        })) })
        return true
      }
      case 'permissions': case 'tasks':
        if (tty) store.update((state) => { state.panel = name })
        else notice(name === 'permissions' ? `Approval policy: ${store.getState().approvalPolicy ?? 'unavailable'}. /auto-approve status and /auto-approve history inspect shared Smart review.` : JSON.stringify({ jobs: store.getState().jobs, goal: store.getState().projections.goal, plan: store.getState().projections.plan }, null, 2))
        return true
      case 'theme':
        if (arg === '') {
          if (tty) openPicker({ kind: 'themes', title: 'Terminal appearance', rows: ['dark', 'light', 'mono'].map(id => ({ id, label: id === 'dark' ? 'Dark terminal' : id === 'light' ? 'Light terminal' : 'Monochrome', detail: id === 'mono' ? 'No colour; keep text labels and symbols' : 'Semantic colours on your terminal background', command: `/theme ${id}`, current: id === store.getState().theme })) })
          else notice('Themes: dark, light, mono. Use DSH_TUI_THEME to choose the startup theme.')
        } else {
          if (!['dark', 'light', 'mono'].includes(arg)) throw new UsageError('/theme takes dark, light, mono or nothing', '/theme [dark | light | mono]')
          store.update((state) => { state.theme = process.env.NO_COLOR === undefined ? themeName(arg) : 'mono'; state.picker = undefined })
        }
        return true
      case 'skills':
        if (!tty || arg !== '') return false
        await pickSkills(commandAbort?.signal ?? lifetime.signal); return true
      case 'cwd': notice(store.getState().cwd); return true
      case 'subagents': pickSubagents(); return true
      case 'subagent':
        if (arg === '') { pickSubagents(); return true }
        await openSubagent(arg, commandAbort?.signal ?? lifetime.signal); return true
      case 'main': closeSubagent(); return true
      case 'clear':
        store.update((state) => {
          state.hiddenBefore = splitSettled(state.transcript.items).settled.length
          state.viewEpoch++
        })
        return true
      case 'exit': case 'quit': controller.exit(); return true
      case 'expand': store.update((state) => { state.expandedTools = !state.expandedTools }); return true
      case 'resume': await resume(arg); return true
      case 'sessions': requireSwitchable(); await browseSessions(arg === '--all'); return true
      case 'new':
        requireSwitchable()
        if (current !== undefined) await sessions.flush(current.session)
        await attach(await backend.create(launchCwd, arg || undefined)); return true
      case 'model': if (arg === '') await pickModel(); else await setModel(arg); return true
      case 'effort': await setEffort(arg); return true
      case 'rename':
        notice(`Renamed: ${(await backend.api.rename({ sessionId: requireAgent().id, title: arg })).title}`, 'success'); return true
      case 'fork': {
        requireSwitchable()
        const fork = await backend.api.fork({ sessionId: requireAgent().id })
        await attach(await backend.resume(fork.sessionId)); notice(`Forked as ${fork.sessionId}`, 'success'); return true
      }
      case 'jobs':
        if (tty) store.update((state) => { state.panel = 'jobs'; state.selectedJob = undefined; state.jobDetail = undefined })
        else notice(store.getState().jobs.map(job => `${job.id} [${job.status}] ${job.label}`).join('\n') || 'No background jobs.')
        return true
      case 'export': {
        if (arg === '') throw new UsageError('/export needs a new file path; existing files are never overwritten', '/export <path.md>')
        const path = resolve(store.getState().cwd, arg.replace(/^(["'])(.*)\1$/u, '$2'))
        const snapshot = store.getState()
        const text = `# ${snapshot.title || 'DeepSeek Harness session'}\n\nSession: ${snapshot.sessionId}\nDirectory: ${snapshot.cwd}\n\n${snapshot.transcript.items.map(item => formatItem(item, true, true)).join('\n\n')}\n`
        await writeFile(path, safeText(text), { encoding: 'utf8', flag: 'wx', mode: 0o600 })
        notice(`Exported ${path}`, 'success'); return true
      }
      default: return false
    }
  }
  const applyStartupSelection = async (): Promise<void> => {
    if (!startupSelectionPending || current === undefined) return
    if (config.model !== undefined) await setModel(config.model)
    if (config.effort !== undefined) await setEffort(config.effort)
    startupSelectionPending = false
  }
  const controller: Controller = {
    async followJob(jobId, signal) {
      const jobs = ctx.get('jobController')
      if (jobs === undefined) throw new Error('Background job observation is unavailable.')
      const agent = requireAgent()
      const combined = AbortSignal.any([signal, lifetime.signal, ...controlAbort === undefined ? [] : [controlAbort.signal]])
      await followJob(store, jobId, jobs.follow({ sessionId: agent.id, jobId }, combined), combined)
    },
    copyText: copyLocal,
    pasteImage: stageClipboard,
    async removeQueued(index) {
      const item = store.getState().queue.filter(entry => entry.placement !== 'context')[index]
      if (item === undefined) throw new Error('That queue item has already been consumed or does not exist.')
      await backend.api.updateQueue({ sessionId: requireAgent().id, itemId: item.id, action: { kind: 'remove' } })
    },
    editPrompt: (text, signal) => editDraft(text, { signal: AbortSignal.any([signal, lifetime.signal]) }),
    searchSessions: (query, signal) => browser.search(query, AbortSignal.any([signal, lifetime.signal])),
    previewSession: (id, signal) => browser.preview(id, AbortSignal.any([signal, lifetime.signal])),
    openSubagent: id => openSubagent(id, lifetime.signal),
    closeSubagent,
    async submit(text, gesture = 'enter') {
      if (store.getState().busy !== undefined) throw new Error('Wait for the current command or press Esc to cancel it.')
      // The composer is the main conversation's: a prompt returns to it, and finished subagents leave the status line.
      closeSubagent()
      store.update((state) => { state.subagentsSince = Date.now() })
      lifetime.signal.throwIfAborted()
      await ensureSession()
      await applyStartupSelection()
      const agent = requireAgent()
      const staged = [...store.getState().attachments]
      // Enter during a turn steers it (read at the next step); Tab holds
      // the prompt for the next turn.
      await backend.prompt(agent, text, lifetime.signal, submitMode(agent.status === 'running', gesture), staged.map(file => file.part))
      store.update((state) => { state.attachments = state.attachments.filter(file => !staged.includes(file)) })
      // User rows come only from accepted durable events. Failed admissions
      // cannot leave phantom messages or settle other queued submissions.
      if (gesture === 'interrupt' && current === agent) await sendQueue()
      if (!tty) await agent.whenIdle()
    },
    async runCommand(line) {
      const parsed = parseCommand(line)
      if (parsed === undefined) throw new Error(`Not a command: ${line}`)
      const name = parsed.name === 'q' || parsed.name === 'quit' ? 'exit' : parsed.name
      if (name === 'reasoning') throw new Error('Reasoning is always visible when provided by the model. /effort selects the model-supported effort.')
      if (name === 'exit') { controller.exit(); return }
      if (commandAbort !== undefined) throw new Error('A command is already running. Esc cancels it.')
      lifetime.signal.throwIfAborted()
      const operation = new AbortController()
      commandAbort = operation
      let release: () => void = () => {}
      commandDrain = new Promise<void>((resolveDrain) => { release = resolveDrain })
      store.update((state) => { state.busy = `/${name}` })
      let skillPrompt: string | undefined
      try {
        const registry = ctx.get('commands')
        // Same executor and attachment admission as Web. Only /exit is a
        // reserved safety command; other scoped plugin names take priority.
        // Empty /skills and /permission open terminal pickers instead of chat listings.
        const registered = current !== undefined && registry?.find(current, name) !== undefined && !(tty && (name === 'skills' || (name === 'permission' && parsed.rawInput.trim() === '')))
        if (registered || !(await localCommand(name, parsed.rawInput))) {
          const staged = [...store.getState().attachments]
          const attachments = staged.flatMap(file => file.part.type === 'text' ? [] : [file.part])
          const execution = registry === undefined || current === undefined
            ? undefined : await registry.execute(current, line, attachments, operation.signal)
          if (execution === undefined) {
            // A user-invocable skill name is a prompt; tool-skill injects the skill host-side, as for Web.
            await ensureSession()
            if (!(await listSkills(operation.signal)).some(skill => skill.name === name)) throw new Error(`Unknown command /${name}. Type /help.`)
            skillPrompt = line
          }
          else {
            if (current !== undefined) await sessions.flush(current.session)
            if (execution.result.kind === 'error') throw new Error(execution.result.text)
            if (execution.result.sessionId !== undefined) await resume(execution.result.sessionId)
            if (name === 'permission') store.update((state) => { state.picker = undefined })
          }
          store.update((state) => { state.attachments = state.attachments.filter(file => !staged.includes(file)) })
        }
        await applyStartupSelection()
      } finally {
        if (commandAbort === operation) commandAbort = undefined
        release()
        store.update((state) => { state.busy = undefined })
      }
      if (skillPrompt !== undefined) { await controller.submit(skillPrompt); return }
      const idle = store.getState().picker === undefined && !store.getState().exiting
      if (current !== undefined && pendingOpeningPrompt !== undefined && idle) {
        const prompt = pendingOpeningPrompt
        pendingOpeningPrompt = undefined
        await controller.submit(prompt).catch((error: unknown) => {
          store.update((state) => { state.recoveredInput = prompt })
          notice(`Opening prompt was not sent and has been kept in the composer: ${errorText(error)}`, 'error')
        })
      }
    },
    async runShell(command) {
      if (shellRun !== undefined) throw new Error('A shell command is already running. Esc stops it.')
      lifetime.signal.throwIfAborted()
      let id = ''
      store.update((state) => { id = addShell(state.transcript, command).id })
      const update = (change: (item: ShellItem) => void, coalesce = false): void => {
        store.update((state) => {
          const item = state.transcript.items.find(entry => entry.kind === 'shell' && entry.id === id)
          if (item?.kind === 'shell') change(item)
        }, coalesce)
      }
      const run = startShell(command, store.getState().cwd, (chunk) => { update((item) => { item.output += chunk }, true) })
      shellRun = run
      const stop = (): void => { run.stop(); run.stop() }
      lifetime.signal.addEventListener('abort', stop, { once: true })
      try {
        const outcome = await run.done
        update((item) => { item.outcome = { exitCode: outcome.exitCode, signal: outcome.signal }; item.settled = true })
        if (lifetime.signal.aborted) return
        store.update((state) => {
          state.attachments.push({ name: `! ${command}`, part: { type: 'text', text: shellPromptText(command, outcome, config.shellOutputMaxChars) } })
          state.hint = 'Shell output staged for your next message · Enter on an empty prompt sends it alone · × drops it.'
        })
      } finally {
        lifetime.signal.removeEventListener('abort', stop)
        shellRun = undefined
      }
    },
    stopShell() {
      if (shellRun === undefined) return false
      const signal = shellRun.stop()
      notice(signal === 'SIGINT' ? 'Sent Ctrl+C to the shell command · Esc again kills it.' : 'Killed the shell command.')
      return true
    },
    sendQueue,
    cancel() {
      commandAbort?.abort()
      const agent = current
      if (agent !== undefined) {
        const running = agent.status === 'running'
        backend.api.cancel({ sessionId: agent.id })
        // Once the interrupted turn unwinds, start the input it held back.
        if (running) void recovery.interrupted(agent)
      }
      for (const pending of [...store.getState().pending]) {
        if (pending.kind === 'approval') pending.resolve('cancelled')
        else pending.reject(new Error('Question cancelled by user'))
      }
    },
    exit(code = 0) {
      requestedExitCode = Math.max(requestedExitCode, code)
      if (shutdownTask !== undefined) return
      store.update((state) => { state.exiting = true })
      commandAbort?.abort(); lifetime.abort(); controlAbort?.abort()
      shutdownTask = (async () => {
        const drained = await Promise.allSettled([commandDrain, creating])
        for (const result of drained) if (result.status === 'rejected') {
          requestedExitCode = 1
          process.stderr.write(`dsh: shutdown: ${safeText(errorText(result.reason))}\n`)
        }
        for (const agent of owned) if (agent.status === 'running') agent.cancel({ kind: 'user' })
        await Promise.allSettled([...owned].map(agent => agent.whenIdle()))
        for (const agent of owned) {
          try { await sessions.flush(agent.session) }
          catch (error) { requestedExitCode = 1; process.stderr.write(`dsh: save failed for ${agent.id}: ${safeText(errorText(error))}\n`) }
        }
        await controlTask
        ink?.unmount()
        io.exit(requestedExitCode)
      })()
    },
    commands() { return mergeCommands(current === undefined ? [] : ctx.get('commands')?.list(current) ?? [], store.getState().skills) },
    answerApproval(id, outcome) { const pending = store.getState().pending.find(entry => entry.id === id); if (pending?.kind === 'approval') pending.resolve(outcome) },
    answerQuestion(id, answer) { const pending = store.getState().pending.find(entry => entry.id === id); if (pending?.kind === 'question') pending.resolve(answer) },
    hint(text) { store.update((state) => { state.hint = text }) },
    closePicker() {
      if (store.getState().picker?.quitOnClose === true) { controller.exit(); return }
      const prompt = pendingOpeningPrompt
      pendingOpeningPrompt = undefined
      store.update((state) => { state.picker = undefined; if (prompt !== undefined) state.recoveredInput = prompt })
    },
    report(error) {
      // A failed local action belongs above the composer, not in the conversation; turn and session failures are notices.
      store.update((state) => { state.composerError = composerError(error) })
    },
  }
  ctx.effect(() => async () => { controller.exit(); await shutdownTask }, 'tui: cancel, save and restore terminal')

  const requested = config.resumeId?.trim()
  if (requested !== undefined && requested !== '') await resume(requested)
  else if (config.continueLast === true) {
    const id = await mostRecent(ctx, launchCwd, config.all === true)
    if (id === undefined) throw new Error('No saved session in this directory. Run dsh to start a new session.')
    await attach(await backend.resume(id))
  } else if (config.pick === true) {
    if (!tty) throw new Error('A session picker requires a terminal. Use resume <id> or resume --last.')
    await browseSessions(config.all === true)
  } else await attach(await backend.create(launchCwd, config.preset))
  await applyStartupSelection()
  if (tty) {
    // Ink repaints only changed rows, so output from anyone else (Node warnings,
    // plugin stderr) would scroll the alternate screen under it and leave stale
    // rows. While the TUI runs, that output goes to a log file instead.
    const outputLog = dshHomePath('logs', 'tui-output.log')
    let diverted = 0
    const claim = claimTerminal(process.stdout, process.stderr, (text) => {
      if (diverted === 0) {
        mkdirSync(dirname(outputLog), { recursive: true })
        appendFileSync(outputLog, `\n--- ${new Date().toISOString()} · pid ${String(process.pid)}\n`)
        store.update((state) => { state.hint = `Background output moved to ${outputLog}` })
      }
      diverted += text.length
      appendFileSync(outputLog, text)
    })
    const stopResizeInvalidation = claim.onResize(() => { ink?.invalidate() })
    terminalWrite = (value) => { claim.write(value) }
    // An unusable scene asset is reported while a component renders; writing after the current task keeps the diverted-output
    // note from updating state inside that render.
    const reportScene = (error: SceneAssetError): void => {
      queueMicrotask(() => { process.stderr.write(`dsh: ${safeText(error.message)}\n`) })
    }
    const animations = new SceneAnimations(ANIMATION_ASSETS, reportScene)
    // Ink usePaste owns terminal negotiation and restores it on unmount.
    try {
      ink = render(createElement(App, { store, controller, terminal: claim, animations }),
        { stdout: claim.stdout, exitOnCtrlC: false, patchConsole: false, alternateScreen: true, maxFps: 60, incrementalRendering: true })
      if (config.task !== undefined && config.pick !== true) await controller.submit(config.task).catch((error: unknown) => {
        store.update((state) => { state.recoveredInput = config.task })
        controller.report(error)
      })
      await ink.waitUntilExit()
      await shutdownTask
    } finally {
      ink?.unmount()
      stopResizeInvalidation()
      claim.release()
      terminalWrite = (value: string): void => { process.stdout.write(value) }
      if (diverted > 0) process.stderr.write(`dsh: background output written while the TUI ran is in ${outputLog}\n`)
    }
  } else {
    await runPlain(store, controller, io.write, config.task)
    await shutdownTask
  }
}
export function apply(ctx: Context, config: Config): void {
  const exit = ctx.get('appExit')
  if (exit === undefined) throw new Error('tui-runner: the launcher must provide ctx.appExit')
  void run(ctx, config, { write: (text) => { process.stdout.write(text) }, exit }).catch((error: unknown) => {
    process.stderr.write(`dsh: ${safeText(errorText(error))}\n`)
    exit(1)
  })
}
