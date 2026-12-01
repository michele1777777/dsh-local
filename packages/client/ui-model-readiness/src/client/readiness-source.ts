/** Per-session observable of the local model readiness: one remote read, then the forwarded change events. */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ModelReadiness } from '@deepseek-ai/dsh-local-model-readiness/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'

/** Host access for one session. */
export interface ReadinessSourceDeps {
  /** Read the session's current readiness. */
  read: () => Promise<RemoteResult<ModelReadiness | undefined>>
  /** Follow the session's readiness changes; returns the unsubscribe function. */
  subscribe: (listener: (readiness: ModelReadiness | undefined) => void) => () => void
}

/**
 * Observe one session's readiness. The Host is asked only while someone subscribes; an event that arrives while the
 * initial read is pending wins over that read's answer.
 * @param deps - Host access for the session.
 * @returns the observable readiness, undefined until known or for a route that is not local.
 */
export function createReadinessSource(deps: ReadinessSourceDeps): HostObservable<ModelReadiness | undefined> {
  let snapshot: ModelReadiness | undefined
  const listeners = new Set<() => void>()
  let stop: (() => void) | undefined
  let epoch = 0
  const publish = (next: ModelReadiness | undefined): void => {
    snapshot = next
    for (const listener of listeners) listener()
  }
  const start = (): void => {
    const started = ++epoch
    stop = deps.subscribe((next) => { epoch++; publish(next) })
    deps.read().then((result) => {
      if (started === epoch && result.ok) publish(result.value)
    }, (error: unknown) => {
      console.warn('[ui-model-readiness] readiness read failed:', error)
    })
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) start()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) { stop?.(); stop = undefined; epoch++ }
      }
    },
  }
}
