/**
 * Readiness facts of one Session and the Host event that announces them.
 *
 * @module @deepseek-ai/dsh-local-model-readiness/types
 */

import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** One route of the `local-models` row: the provider route and model a Session can choose, and how to recognize it. */
export interface LocalRoute {
  /** Provider route name. */
  provider: string
  /** Model id the route sends in requests. */
  model: string
  /** Id the server reports for this model when it differs from {@link LocalRoute.model}. */
  served?: string
  /** Path below the base URL that reports the served model; `models` when absent. */
  probe?: string
}

/**
 * What one probe found:
 * - `ready`: a reported id equals the expected id;
 * - `loading`: the server answered 503;
 * - `mismatch`: a 2xx answer without the expected id, with the ids it reported;
 * - `unreachable`: no answer, or none within the timeout;
 * - `refused`: any other status.
 */
export type ProbeOutcome =
  | { kind: 'ready' }
  | { kind: 'loading' }
  | { kind: 'mismatch'; served: readonly string[] }
  | { kind: 'unreachable' }
  | { kind: 'refused'; status: number }

/** Whether the local server serves the model of one Session's current local route. */
export interface ModelReadiness {
  /** Provider route the Session uses. */
  provider: string
  /** Model id the route sends. */
  model: string
  /** Id the server must report: the route's `served` name, or its model id. */
  expected: string
  /** Base URL of the server that was asked. */
  endpoint: string
  /** What the latest answer showed; `loading` until the first answer arrives. */
  state: ProbeOutcome
  /** Provider of another configured route whose expected id the server reports; set only for `mismatch`. */
  servedRoute?: string
}

/** Payload of `model-readiness/changed`. */
export interface ModelReadinessChanged {
  /** Session whose readiness changed. */
  sessionId: SessionId
  /** The new readiness; null when the Session's route is not a configured local route (forwarded events carry JSON only). */
  readiness: ModelReadiness | null
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * The readiness of one Session's local route changed.
     * @mode emit
     * @param payload - the Session id and its new readiness, null when its route is not local.
     */
    'model-readiness/changed'(payload: ModelReadinessChanged): void
  }
}
