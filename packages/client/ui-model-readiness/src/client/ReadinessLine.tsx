/** The line above the composer while the local model server does not serve the session's model. */
import { IconWarningOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ModelReadiness } from '@deepseek-ai/dsh-local-model-readiness/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import css from './ReadinessLine.module.css'
import type {} from './locales.ts'

/** Props of {@link ReadinessLine}: the session's readiness hook and localized copy. */
export type ReadinessLineProps = PropsLocale<'model-readiness'> & {
  useReadiness: <S>(select: (readiness: ModelReadiness | undefined) => S) => S
}

/**
 * The warning text for a readiness that needs one.
 * @param readiness - session readiness.
 * @param t - localized copy.
 * @returns the warning, or undefined while ready or loading.
 */
function warningOf(readiness: ModelReadiness, t: ReadinessLineProps['t']): string | undefined {
  const host = new URL(readiness.endpoint).host
  const { state } = readiness
  switch (state.kind) {
    case 'ready':
    case 'loading':
      return undefined
    case 'mismatch': {
      const served = state.served.join(', ') || t('noModelId')
      const facts = { host, served, expected: readiness.expected, provider: readiness.provider }
      return readiness.servedRoute === undefined
        ? t('mismatchServed', { ...facts, id: state.served[0] ?? '<id>' })
        : t('mismatchRoute', { ...facts, route: readiness.servedRoute })
    }
    case 'unreachable':
      return t('unreachable', { host })
    case 'refused':
      return t('refused', { host, status: String(state.status) })
    /* v8 ignore next 2 -- closed ProbeOutcome union */
    default:
      return assertNever(state, 'readiness state')
  }
}

/**
 * @param props - readiness hook and copy.
 * @returns nothing while ready or not local, "Loading model…" while loading, otherwise the warning.
 */
export function ReadinessLine({ useReadiness, t }: ReadinessLineProps) {
  const readiness = useReadiness(value => value)
  if (readiness === undefined) return null
  const warning = warningOf(readiness, t)
  if (warning === undefined) return readiness.state.kind === 'loading' ? <div className={css.line} role="status">{t('loading')}</div> : null
  return (
    <div className={`${css.line} ${css.warning}`} role="status">
      <IconWarningOutlineRegular size={14} className={css.icon} />
      <span>{warning}</span>
    </div>
  )
}
