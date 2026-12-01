/** Web line above the composer that follows the local model server's readiness for each session. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import modelReadinessRemote from '@deepseek-ai/dsh-local-model-readiness/remote'
import type {} from '@deepseek-ai/dsh-local-model-readiness/types'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'
import { ReadinessLine } from './ReadinessLine.tsx'
import { createReadinessSource } from './readiness-source.ts'

/** Slot, locale and Client Remote access; the readiness namespace is mounted by this plugin. */
export const inject = ['slots', 'locale', 'remote']

/**
 * Mount the readiness Remote, then register the readiness line on every conversation's composer dock. Only the
 * local-first Web layer loads this plugin, so other profiles never ask the Host for a Service it does not run.
 * @param ctx - Client plugin context.
 * @returns the disposer that withdraws the line before its Remote.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  ctx.effect(() => ctx.locale.register('model-readiness', { en, zh, ja, es, fr, de, ru, pt }), 'model-readiness: copy')
  const unmountRemote = await ctx.remote.$mount(modelReadinessRemote)
  const line = ctx.inject(['remote.modelReadiness'], (scope) => {
    scope.slots.inject('conversation.input.dock', () => scope.slots.register({
      name: 'conversation.input.dock',
      id: 'model-readiness',
      order: 5,
      locale: 'model-readiness',
      inject: sessionId => ({
        hooks: {
          readiness: createReadinessSource({
            read: () => scope.remote.modelReadiness.get(sessionId),
            subscribe: listener => scope.remote.$on('model-readiness/changed', (event) => {
              if (event.sessionId === sessionId) listener(event.readiness ?? undefined)
            }),
          }),
        },
      }),
    }, ReadinessLine))
  })
  return async () => {
    await line.dispose()
    await unmountRemote()
  }
}
