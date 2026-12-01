/**
 * Tell whether the local model server serves the model each Session has chosen.
 *
 * Every local route shares one model server, which serves one model at a time. For each live Agent whose model
 * selection is a configured local route, this Service asks the server which model it serves when the Agent is created
 * and whenever its selection changes. While the answer is not the route's model it asks again every `pollMs`. Each
 * change is announced through `model-readiness/changed`; nothing reaches the Session log or a model request.
 *
 * @module @deepseek-ai/dsh-local-model-readiness
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { expectedId, probeRoute } from './probe.ts'
import type { LocalRoute, ModelReadiness, ProbeOutcome } from './types.ts'

export type * from './types.ts'
export { expectedId, probeRoute } from './probe.ts'
export type { ProbeOptions } from './probe.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    modelReadiness: ModelReadinessService
  }
}

/** Plugin configuration. */
export interface Config {
  /** OpenAI-compatible base URL of the local model server, such as `http://127.0.0.1:8080/v1`. */
  endpoint: string
  /** Credential sent as a bearer token with every probe; none when absent. */
  apiKey?: string
  /** Local routes; a Session on any other route has no readiness. */
  routes: LocalRoute[]
  /** Milliseconds between two probes while a Session is not ready. */
  pollMs: number
  /** Milliseconds after which a probe without an answer counts as unreachable. */
  timeoutMs: number
}

/** One live Agent followed by the Service. */
interface Tracker {
  readonly agent: Agent
  /** Incremented by every new check; a probe whose generation is stale is discarded. */
  generation: number
  readiness: ModelReadiness | undefined
  timer?: ReturnType<typeof setTimeout> | undefined
  inflight?: AbortController | undefined
}

/** Readiness of local model routes (`ctx.modelReadiness`). */
export default class ModelReadinessService extends TypertRemoteService {
  /** Runtime schema for {@link Config}. */
  static Config: z<Config> = z.object({
    endpoint: z.string().pattern(/^https?:\/\/[^/\s]+/u).required(),
    apiKey: z.string(),
    routes: z.array(z.object({
      provider: z.string().required(),
      model: z.string().required(),
      served: z.string(),
      probe: z.string(),
    })).default([]),
    pollMs: z.natural().min(1).default(3000),
    timeoutMs: z.natural().min(1).default(2000),
  })

  private readonly trackers = new Map<SessionId, Tracker>()

  /**
   * @param ctx - plugin context.
   * @param config - validated configuration.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'modelReadiness')
    ctx.on('agent/created', ({ agent }) => {
      this.track(agent)
      return undefined
    })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'model/selection') return
      const tracker = this.trackers.get(session.id)
      if (tracker !== undefined) this.check(tracker)
    })
    // The registry announces a disposal before a same-id Agent is created, so the tracker under this id is the Agent's.
    ctx.on('agent/disposed', ({ agent }) => {
      const tracker = this.trackers.get(agent.session.id)
      if (tracker === undefined) return
      this.stop(tracker)
      this.trackers.delete(agent.session.id)
    })
    // A reload finds Agents that already exist; disposal withdraws every announced readiness so no surface keeps it.
    for (const agent of ctx.get('agents')?.list() ?? []) this.track(agent)
    ctx.effect(() => () => {
      for (const tracker of this.trackers.values()) {
        this.stop(tracker)
        this.publish(tracker, undefined)
      }
      this.trackers.clear()
    }, 'modelReadiness.trackers')
  }

  /**
   * Read the readiness of one live Agent's current route.
   * @param agent - live Agent.
   * @returns the latest readiness, or undefined when the Agent's route is not a configured local route.
   */
  @Remote('get')
  get(agent: Agent): ModelReadiness | undefined {
    return this.trackers.get(agent.session.id)?.readiness
  }

  /** Follow one live Agent from its current selection. */
  private track(agent: Agent): void {
    const tracker: Tracker = { agent, generation: 0, readiness: undefined }
    this.trackers.set(agent.session.id, tracker)
    this.check(tracker)
  }

  /** Stop the pending poll and the probe in flight of one tracker. */
  private stop(tracker: Tracker): void {
    tracker.generation++
    clearTimeout(tracker.timer)
    tracker.timer = undefined
    tracker.inflight?.abort()
    tracker.inflight = undefined
  }

  /** Start over for the Agent's current selection: forget earlier probes, then probe its route if it is local. */
  private check(tracker: Tracker): void {
    this.stop(tracker)
    const selection: Readonly<ModelSelection> | undefined =
      tracker.agent.model.current() ?? this.ctx.get('agentDefaultModel')?.currentSelection()
    const route = selection === undefined
      ? undefined
      : this.config.routes.find(candidate => candidate.provider === selection.provider && candidate.model === selection.model)
    if (route === undefined) {
      this.publish(tracker, undefined)
      return
    }
    this.publish(tracker, this.readinessOf(route, { kind: 'loading' }))
    void this.probe(tracker, route, tracker.generation)
  }

  /** Probe once, publish what it found, and schedule the next probe while the route is not ready. */
  private async probe(tracker: Tracker, route: LocalRoute, generation: number): Promise<void> {
    const inflight = new AbortController()
    tracker.inflight = inflight
    let outcome: ProbeOutcome
    try {
      outcome = await probeRoute(this.config.endpoint, route, {
        timeoutMs: this.config.timeoutMs,
        signal: inflight.signal,
        ...this.config.apiKey === undefined ? {} : { apiKey: this.config.apiKey },
      })
    } catch {
      // probeRoute rejects only when `stop` aborted it; a newer check or the disposal owns the tracker now.
      return
    }
    /* v8 ignore next -- `stop` aborts the probe in flight, so only a probe settling in the same tick as the abort reaches this. */
    if (generation !== tracker.generation) return
    tracker.inflight = undefined
    this.publish(tracker, this.readinessOf(route, outcome))
    if (outcome.kind === 'ready') return
    // `stop` clears this timer before any newer check, so the generation still matches when it fires.
    tracker.timer = setTimeout(() => { void this.probe(tracker, route, generation) }, this.config.pollMs)
  }

  /** Readiness of `route` for one outcome, naming the configured route the server serves on a mismatch. */
  private readinessOf(route: LocalRoute, state: ProbeOutcome): ModelReadiness {
    const servedRoute = state.kind === 'mismatch'
      ? this.config.routes.find(candidate => candidate !== route && state.served.includes(expectedId(candidate)))?.provider
      : undefined
    return {
      provider: route.provider,
      model: route.model,
      expected: expectedId(route),
      endpoint: this.config.endpoint,
      state,
      ...servedRoute === undefined ? {} : { servedRoute },
    }
  }

  /** Store a readiness and announce it when it differs from the stored one. */
  private publish(tracker: Tracker, readiness: ModelReadiness | undefined): void {
    if (JSON.stringify(readiness) === JSON.stringify(tracker.readiness)) return
    tracker.readiness = readiness
    this.ctx.emit('model-readiness/changed', { sessionId: tracker.agent.session.id, readiness: readiness ?? null })
  }
}
