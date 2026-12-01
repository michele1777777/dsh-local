/** The warning the TUI shows while the local model server does not serve the Session's chosen model. */

import type { ModelReadiness } from '@deepseek-ai/dsh-local-model-readiness/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/**
 * The persistent warning for one readiness, shown above the composer until the Session is ready.
 * @param readiness - the current Session's readiness; undefined for a route that is not local.
 * @returns the warning text, or undefined while ready, loading, or not local.
 */
export function readinessWarning(readiness: ModelReadiness | undefined): string | undefined {
  if (readiness === undefined) return undefined
  const host = new URL(readiness.endpoint).host
  const { state } = readiness
  switch (state.kind) {
    case 'ready':
    case 'loading':
      return undefined
    case 'mismatch': {
      const served = state.served.join(', ') || 'no model id'
      if (readiness.servedRoute !== undefined) {
        return `⚠ The server at ${host} serves \`${served}\` (route \`${readiness.servedRoute}\`), not \`${readiness.expected}\`. `
          + `Pick it with /model or load ${readiness.provider}.`
      }
      return `⚠ The server at ${host} serves \`${served}\`, not \`${readiness.expected}\`. If it is the same model, `
        + `add \`served: ${state.served[0] ?? '<id>'}\` to the \`${readiness.provider}\` route in ~/.dsh/cordis.patch.yml, then restart dsh.`
    }
    case 'unreachable':
      return `⚠ The server at ${host} does not answer (stopped or still starting).`
    case 'refused':
      return `⚠ The server at ${host} refused the model check (HTTP ${state.status}).`
    default:
      return assertNever(state, 'readiness state')
  }
}
