import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { type GenerateOptions, LlmAdapter, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SessionStore, { type SessionId } from '@deepseek-ai/dsh-session'
import * as requestHold from '../src/index.ts'

const contexts: Context[] = []
const folders: string[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })))
})

/** Records when the provider is reached. */
class RecordingAdapter extends LlmAdapter {
  constructor(private readonly order: string[]) { super() }
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.order.push('adapter')
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function setup(files: string[], options: { freshMs?: number } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'request-hold-'))
  folders.push(directory)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(LlmRuntime)
  provideWorkingDirectoryFixture(ctx, directory)
  await ctx.plugin(requestHold, { files, freshMs: options.freshMs ?? 400, pollMs: 10 })
  const order: string[] = []
  ctx.llm.registerAdapter(['mock'], new RecordingAdapter(order))
  const session = ctx.sessions.create(brandString<SessionId>(`hold-${contexts.length}`))
  const request = (signal?: AbortSignal, owned = true) => (async () => {
    for await (const _chunk of ctx.llm.stream({ provider: 'mock', model: 'mock', messages: [], ...owned ? { sessionId: session.id } : {}, ...signal === undefined ? {} : { signal } })) { /* drain */ }
    order.push('done')
  })()
  return { ctx, directory, order, session, request }
}

/** Keep a file fresh, as the program that lent the GPU does while its work runs. */
function touching(path: string): { stop: () => Promise<void> } {
  const timer = setInterval(() => { const now = new Date(); void utimes(path, now, now).catch(() => {}) }, 50)
  return { stop: async () => { clearInterval(timer); await rm(path, { force: true }) } }
}

const settle = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('request-hold', () => {
  it('holds a model request while a file in the Session directory is fresh and sends it once the file is gone', async () => {
    const { directory, order, request } = await setup(['.some-tool/gpu-lease.json'])
    const lease = join(directory, '.some-tool/gpu-lease.json')
    await mkdir(join(directory, '.some-tool'), { recursive: true })
    await writeFile(lease, '{}')
    const owner = touching(lease)
    const pending = request()
    await settle(600)
    expect(order).toEqual([])
    await owner.stop()
    await pending
    expect(order).toEqual(['adapter', 'done'])
  })

  it('sends at once when the file is missing or was last touched longer ago than freshMs', async () => {
    const { directory, order, request } = await setup(['lease.json'])
    await request()
    await writeFile(join(directory, 'lease.json'), '{}')
    const old = new Date(Date.now() - 60_000)
    await utimes(join(directory, 'lease.json'), old, old)
    await request()
    expect(order).toEqual(['adapter', 'done', 'adapter', 'done'])
  })

  it('releases by itself when the program that touched the file stops without removing it', async () => {
    const { directory, order, request } = await setup(['lease.json'], { freshMs: 200 })
    await writeFile(join(directory, 'lease.json'), '{}')
    const started = Date.now()
    await request()
    expect(order).toEqual(['adapter', 'done'])
    expect(Date.now() - started).toBeGreaterThanOrEqual(150)
  })

  it('reads absolute paths for every request and relative ones only for a request a Session owns', async () => {
    const { directory, order, request } = await setup(['lease.json', join(tmpdir(), 'request-hold-absent', 'x')])
    const lease = join(directory, 'lease.json')
    await writeFile(lease, '{}')
    const owner = touching(lease)
    // A request without a Session has no directory to resolve the relative path against.
    await request(undefined, false)
    expect(order).toEqual(['adapter', 'done'])
    const absolute = await setup([lease])
    const pending = absolute.request(undefined, false)
    await settle(150)
    expect(absolute.order).toEqual([])
    await owner.stop()
    await pending
    expect(absolute.order).toEqual(['adapter', 'done'])
  })

  it('reads a path that starts with ~/ in the home directory', async () => {
    const home = await mkdtemp(join(homedir(), '.request-hold-'))
    folders.push(home)
    const lease = join(home, 'lease.json')
    await writeFile(lease, '{}')
    const owner = touching(lease)
    const { order, request } = await setup([`~/${relative(homedir(), lease)}`])
    const pending = request()
    await settle(150)
    expect(order).toEqual([])
    await owner.stop()
    await pending
    expect(order).toEqual(['adapter', 'done'])
  })

  it('stops holding when the request is cancelled', async () => {
    const { directory, order, request } = await setup(['lease.json'])
    const lease = join(directory, 'lease.json')
    await writeFile(lease, '{}')
    const owner = touching(lease)
    const cancel = new AbortController()
    const pending = request(cancel.signal)
    await settle(100)
    cancel.abort()
    await pending
    expect(order.at(-1)).toBe('done')
    await owner.stop()
  })

  it('holds a step before ordinary pre-step listeners, so pruning and compaction wait as well', async () => {
    const { ctx, directory, session } = await setup(['lease.json'])
    const seen: string[] = []
    ctx.on('agent/pre-step', async (_payload, next): Promise<PreStepDecision> => {
      seen.push('compaction')
      return next()
    })
    const lease = join(directory, 'lease.json')
    await writeFile(lease, '{}')
    const owner = touching(lease)
    const agent = { session } as Agent
    const step = ctx.waterfall('agent/pre-step', {
      agent, messages: [], turn: 1, step: 1, modelSelection: { provider: 'mock', model: 'mock' }, signal: new AbortController().signal,
    }, async () => { seen.push('step'); return { kind: 'enter' as const, messages: [] } })
    await settle(150)
    expect(seen).toEqual([])
    await owner.stop()
    await step
    expect(seen).toEqual(['compaction', 'step'])
  })

  it('adds no listener when no file is configured', async () => {
    const { order, request } = await setup([])
    await request()
    expect(order).toEqual(['adapter', 'done'])
  })
})
