// @vitest-environment jsdom
/**
 * The browser half on a real Cordis Context with fake remote faces: it registers the readiness line on the composer
 * dock, its per-session source reads `modelReadiness.get` once and follows only its own session's forwarded events,
 * and the node half stays inert.
 */
import { Context, Service } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ModelReadiness, ModelReadinessChanged } from '@deepseek-ai/dsh-local-model-readiness/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import contribution from '@deepseek-ai/dsh-local-model-readiness/remote'
import { apply, inject } from '../src/client/index.ts'
import { apply as nodeApply } from '../src/index.ts'

const sid = (value: string): SessionId => value as SessionId
const readiness = (kind: 'loading' | 'ready'): ModelReadiness => ({
  provider: 'p', model: 'm', expected: 'm', endpoint: 'http://127.0.0.1:8080/v1', state: { kind },
})

interface ReadinessHooks { hooks: { readiness: HostObservable<ModelReadiness | undefined> } }
function isReadinessHooks(value: unknown): value is ReadinessHooks {
  return typeof value === 'object' && value !== null && 'hooks' in value
}

async function bench() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const reads: SessionId[] = []
  class RemoteService extends Service {
    readonly listeners = new Set<(event: ModelReadinessChanged) => void>()
    constructor(serviceCtx: Context) { super(serviceCtx, 'remote') }
    $on(_event: string, listener: (event: ModelReadinessChanged) => void): () => void {
      this.listeners.add(listener)
      return () => { this.listeners.delete(listener) }
    }
    emit(event: ModelReadinessChanged): void { for (const listener of this.listeners) listener(event) }
    /** Mounting the generated contribution provides the namespace service, as the real Client Remote does. */
    async $mount(contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
      mounted.push(contribution)
      ctx.provide('remote.modelReadiness', {
        get: (sessionId: SessionId) => { reads.push(sessionId); return Promise.resolve({ ok: true, value: readiness('loading') }) },
      } as never)
      return async () => { unmounted++ }
    }
  }
  const mounted: TypertRemoteContribution[] = []
  let unmounted = 0
  const remote = new RemoteService(ctx)
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({ name: 'root', children: { 'conversation.input.dock': { kind: 'list', scope: 'session' } } } as never, (() => null) as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return { ctx, fiber, remote, reads, mounted, unmounted: () => unmounted }
}

describe('ui-model-readiness browser plugin', () => {
  it('reads the session readiness once and follows only that session, mapping null to no readiness', async () => {
    const { ctx, remote, reads } = await bench()
    const entry = ctx.slots.entries('conversation.input.dock').find(candidate => candidate.options.id === 'model-readiness')
    expect(entry?.locale).toBe('model-readiness')
    const injected: unknown = entry?.inject === undefined ? undefined : Reflect.apply(entry.inject, undefined, [sid('s1')])
    if (!isReadinessHooks(injected)) throw new Error('the dock entry injects no readiness hook')
    const source = injected.hooks.readiness
    const stop = source.subscribe(() => {})
    await Promise.resolve()
    await Promise.resolve()
    expect(reads).toEqual(['s1'])
    expect(source.getSnapshot()?.state.kind).toBe('loading')
    remote.emit({ sessionId: sid('s2'), readiness: readiness('ready') })
    expect(source.getSnapshot()?.state.kind).toBe('loading')
    remote.emit({ sessionId: sid('s1'), readiness: readiness('ready') })
    expect(source.getSnapshot()?.state.kind).toBe('ready')
    remote.emit({ sessionId: sid('s1'), readiness: null })
    expect(source.getSnapshot()).toBeUndefined()
    stop()
    expect(remote.listeners.size).toBe(0)
  })

  it('mounts its own readiness Remote, so profiles without the local layers never load it', async () => {
    const { mounted } = await bench()
    expect(mounted).toEqual([contribution])
    expect(inject).toEqual(['slots', 'locale', 'remote'])
  })

  it('withdraws the dock entry and its Remote with its fiber', async () => {
    const { ctx, fiber, unmounted } = await bench()
    await fiber.dispose()
    expect(unmounted()).toBe(1)
    expect(ctx.slots.entries('conversation.input.dock').some(candidate => candidate.options.id === 'model-readiness')).toBe(false)
  })

  it('keeps the node half inert', () => {
    expect(nodeApply()).toBeUndefined()
  })
})
