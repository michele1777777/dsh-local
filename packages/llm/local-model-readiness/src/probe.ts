/**
 * Ask a local model server which model it serves, through one GET on a path below its OpenAI-compatible base URL.
 *
 * @module @deepseek-ai/dsh-local-model-readiness/probe
 */

import type { LocalRoute, ProbeOutcome } from './types.ts'

/** Request options of {@link probeRoute}. */
export interface ProbeOptions {
  /** Sent as a bearer credential when present. */
  apiKey?: string
  /** Milliseconds after which a missing answer counts as `unreachable`. */
  timeoutMs: number
  /** Caller cancellation; a cancelled probe rejects with the abort reason. */
  signal?: AbortSignal
}

/**
 * The id a server reports while it serves the route's model.
 * @param route - local route.
 * @returns the route's `served` name, or its model id.
 */
export function expectedId(route: LocalRoute): string {
  return route.served ?? route.model
}

/**
 * Model ids in a reply: every string `id` of an object list in `data`, or the top-level string `id` of a single model.
 * @param text - response body.
 * @returns the ids, empty when the body is not JSON or carries none.
 */
function reportedIds(text: string): string[] {
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    // A body that is not JSON (a proxy page, an error text) reports no model id.
    return []
  }
  if (typeof body !== 'object' || body === null) return []
  if ('data' in body && Array.isArray(body.data)) {
    return body.data.flatMap((entry: unknown) =>
      typeof entry === 'object' && entry !== null && 'id' in entry && typeof entry.id === 'string' ? [entry.id] : [])
  }
  return 'id' in body && typeof body.id === 'string' ? [body.id] : []
}

/** One GET's status and body, or undefined when no answer arrived in time. */
async function ask(url: string, options: ProbeOptions): Promise<{ status: number; text: string } | undefined> {
  const timeout = AbortSignal.timeout(options.timeoutMs)
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
  const headers: Record<string, string> = { accept: 'application/json' }
  if (options.apiKey !== undefined) headers.authorization = `Bearer ${options.apiKey}`
  try {
    const response = await fetch(url, { headers, signal })
    return { status: response.status, text: await response.text() }
  } catch {
    // A refused connection, a reset or the timeout all mean no usable answer; the caller's own abort propagates.
    if (options.signal?.aborted === true) throw options.signal.reason
    return undefined
  }
}

/**
 * Ask the server at `endpoint` whether it serves the route's model. A custom `probe` path the server does not have
 * (404) means another kind of server answers; its `models` listing then names what it serves.
 * @param endpoint - OpenAI-compatible base URL, such as `http://127.0.0.1:8080/v1`.
 * @param route - route to check.
 * @param options - credential, timeout and cancellation.
 * @returns what the server answered.
 * @throws the abort reason when `options.signal` aborts.
 */
export async function probeRoute(endpoint: string, route: LocalRoute, options: ProbeOptions): Promise<ProbeOutcome> {
  const base = endpoint.replace(/\/+$/u, '')
  const path = route.probe ?? 'models'
  const answer = await ask(`${base}/${path}`, options)
  if (answer?.status === 404 && path !== 'models') {
    const listing = await ask(`${base}/models`, options)
    if (listing !== undefined && listing.status >= 200 && listing.status < 300) {
      return { kind: 'mismatch', served: reportedIds(listing.text) }
    }
  }
  if (answer === undefined) return { kind: 'unreachable' }
  if (answer.status === 503) return { kind: 'loading' }
  if (answer.status < 200 || answer.status >= 300) return { kind: 'refused', status: answer.status }
  const served = reportedIds(answer.text)
  return served.includes(expectedId(route)) ? { kind: 'ready' } : { kind: 'mismatch', served }
}
