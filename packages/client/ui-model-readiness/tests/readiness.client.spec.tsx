// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelReadiness } from '@deepseek-ai/dsh-local-model-readiness/types'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { ReadinessLine } from '../src/client/ReadinessLine.tsx'
import { createReadinessSource } from '../src/client/readiness-source.ts'
import { en } from '../src/client/locales.ts'

const t: Parameters<typeof ReadinessLine>[0]['t'] = makeTranslate(en, commonEn)

afterEach(cleanup)

const readiness = (state: ModelReadiness['state'], extra: Partial<ModelReadiness> = {}): ModelReadiness => ({
  provider: 'qwen-flash', model: 'qwen3.8-next-flash', expected: 'qwen3.8-next-flash', endpoint: 'http://127.0.0.1:8080/v1', state, ...extra,
})

const show = (value: ModelReadiness | undefined) =>
  render(<ReadinessLine useReadiness={select => select(value)} t={t} />)

describe('ReadinessLine', () => {
  it('renders nothing for a ready or non-local session', () => {
    expect(show(readiness({ kind: 'ready' })).container.firstChild).toBeNull()
    cleanup()
    expect(show(undefined).container.firstChild).toBeNull()
  })

  it('says the model is loading', () => {
    show(readiness({ kind: 'loading' }))
    expect(screen.getByText('Loading model…')).toBeTruthy()
  })

  it('names the route the server serves instead, until the session is ready', () => {
    show(readiness({ kind: 'mismatch', served: ['deepseek-abyss'] }, { servedRoute: 'abyss' }))
    expect(screen.getByRole('status').textContent).toBe(
      'The server at 127.0.0.1:8080 serves deepseek-abyss (route abyss), not qwen3.8-next-flash. Pick it with /model or load qwen-flash.')
    cleanup()
    show(readiness({ kind: 'mismatch', served: ['Qwen-Folder'] }))
    expect(screen.getByRole('status').textContent).toBe(
      'The server at 127.0.0.1:8080 serves Qwen-Folder, not qwen3.8-next-flash. If it is the same model, add "served: Qwen-Folder" to the qwen-flash route in ~/.dsh/cordis.patch.yml, then restart dsh.')
  })

  it('says when a server answered without any model id', () => {
    show(readiness({ kind: 'mismatch', served: [] }))
    expect(screen.getByRole('status').textContent).toBe(
      'The server at 127.0.0.1:8080 serves no model id, not qwen3.8-next-flash. If it is the same model, add "served: <id>" to the qwen-flash route in ~/.dsh/cordis.patch.yml, then restart dsh.')
  })

  it('reports an unreachable or refusing server', () => {
    show(readiness({ kind: 'unreachable' }))
    expect(screen.getByRole('status').textContent).toBe('The server at 127.0.0.1:8080 does not answer (stopped or still starting).')
    cleanup()
    show(readiness({ kind: 'refused', status: 401 }))
    expect(screen.getByRole('status').textContent).toBe('The server at 127.0.0.1:8080 refused the model check (HTTP 401).')
  })
})

describe('createReadinessSource', () => {
  it('reads the current readiness, then follows events for its own session only', async () => {
    const listeners = new Set<(sessionId: string, value: ModelReadiness | undefined) => void>()
    const source = createReadinessSource({
      read: () => Promise.resolve({ ok: true, value: readiness({ kind: 'loading' }) }),
      subscribe: (listener) => {
        const own = (sessionId: string, value: ModelReadiness | undefined) => { if (sessionId === 's1') listener(value) }
        listeners.add(own)
        return () => { listeners.delete(own) }
      },
    })
    const seen: (string | undefined)[] = []
    const stop = source.subscribe(() => { seen.push(source.getSnapshot()?.state.kind) })
    await Promise.resolve()
    await Promise.resolve()
    expect(source.getSnapshot()?.state.kind).toBe('loading')
    for (const listener of listeners) listener('s2', readiness({ kind: 'ready' }))
    expect(source.getSnapshot()?.state.kind).toBe('loading')
    for (const listener of listeners) listener('s1', readiness({ kind: 'ready' }))
    expect(source.getSnapshot()?.state.kind).toBe('ready')
    expect(seen).toEqual(['loading', 'ready'])
    stop()
    expect(listeners.size).toBe(0)
  })

  it('asks the Host once for several subscribers and stops following after the last one leaves', async () => {
    let reads = 0
    let follows = 0
    const source = createReadinessSource({
      read: () => { reads++; return Promise.resolve({ ok: true, value: readiness({ kind: 'loading' }) }) },
      subscribe: () => { follows++; return () => { follows-- } },
    })
    const first = source.subscribe(() => {})
    const second = source.subscribe(() => {})
    expect(reads).toBe(1)
    first()
    expect(follows).toBe(1)
    second()
    expect(follows).toBe(0)
    second()
    expect(follows).toBe(0)
  })

  it('keeps an event that arrives before the initial read answers', async () => {
    let answer: (value: { ok: true; value: ModelReadiness }) => void = () => {}
    let push: (value: ModelReadiness | undefined) => void = () => {}
    const source = createReadinessSource({
      read: () => new Promise((resolve) => { answer = resolve }),
      subscribe: (listener) => { push = listener; return () => {} },
    })
    source.subscribe(() => {})
    push(readiness({ kind: 'ready' }))
    answer({ ok: true, value: readiness({ kind: 'loading' }) })
    await Promise.resolve()
    await Promise.resolve()
    expect(source.getSnapshot()?.state.kind).toBe('ready')
  })

  it('keeps no readiness when the read fails or the Host refuses it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failing = createReadinessSource({ read: () => Promise.reject(new Error('offline')), subscribe: () => () => {} })
    failing.subscribe(() => {})
    const refused = createReadinessSource({
      read: () => Promise.resolve({ ok: false, error: { code: 'not-found', message: 'no service' } } as never),
      subscribe: () => () => {},
    })
    refused.subscribe(() => {})
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(failing.getSnapshot()).toBeUndefined()
    expect(refused.getSnapshot()).toBeUndefined()
    expect(warn).toHaveBeenCalledWith('[ui-model-readiness] readiness read failed:', expect.any(Error))
    warn.mockRestore()
  })
})
