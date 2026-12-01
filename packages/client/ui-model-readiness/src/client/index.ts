/** Web line above the composer that follows the local model server's readiness for each session. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-local-model-readiness/types'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'
import { ReadinessLine } from './ReadinessLine.tsx'
import { createReadinessSource } from './readiness-source.ts'

/** Slot, locale and Host access. */
export const inject = ['slots', 'locale', 'remote', 'remote.modelReadiness']

/**
 * Register the readiness line on every conversation's composer dock.
 * @param ctx - Client plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('model-readiness', { en, zh, ja, es, fr, de, ru, pt }), 'model-readiness: copy')
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'model-readiness',
    order: 5,
    locale: 'model-readiness',
    inject: sessionId => ({
      hooks: {
        readiness: createReadinessSource({
          read: () => ctx.remote.modelReadiness.get(sessionId),
          subscribe: listener => ctx.remote.$on('model-readiness/changed', (event) => {
            if (event.sessionId === sessionId) listener(event.readiness ?? undefined)
          }),
        }),
      },
    }),
  }, ReadinessLine))
}
