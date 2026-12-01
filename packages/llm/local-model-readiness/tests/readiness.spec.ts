import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import ModelReadinessService, { type ModelReadinessChanged } from '../src/index.ts'

const contexts: Context[] = []
const servers: Server[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => { resolve() })
  })))
})

/** A model server whose listed ids, status and delay the test changes; it counts the requests it receives. */
interface FakeServer {
  endpoint: string
  ids: string[]
  status: number
  delayMs: number
  requests: number
  authorization?: string | undefined
}

async function fakeServer(ids: string[]): Promise<FakeServer> {
  const state: FakeServer = { endpoint: '', ids, status: 200, delayMs: 0, requests: 0 }
  const server = createServer((request, response) => {
    state.requests++
    state.authorization = request.headers.authorization
    const { status } = state
    const body = JSON.stringify({ object: 'list', data: state.ids.map(id => ({ id })) })
    setTimeout(() => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(body) }, state.delayMs)
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  state.endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  return state
}

const routes = [
  { provider: 'qwen-flash', model: 'qwen3.8-next-flash', served: 'Qwen-Folder' },
  { provider: 'abyss', model: 'deepseek-abyss' },
]

async function setup(server: FakeServer) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(ModelReadinessService, { endpoint: server.endpoint, routes, pollMs: 20, timeoutMs: 500 })
  const harness = await mountAgentLoopTestHarness(ctx)
  const events: ModelReadinessChanged[] = []
  ctx.on('model-readiness/changed', (payload) => { events.push(payload) })
  let next = 0
  const create = (provider: string, model: string): Promise<Agent> =>
    harness.create(brandString<SessionId>(`readiness-${contexts.length}-${next++}`), { provider, model })
  const createOwned = (provider: string, model: string) =>
    ctx.agentLoop.createAgent(ctx, { sessionId: brandString<SessionId>(`readiness-${contexts.length}-${next++}`), agentOptions: { provider, model } })
  return { ctx, events, create, createOwned }
}

/** Create an Agent with no model options through the mounted loop. */
const harness = (ctx: Context) => ({ create: (id: SessionId) => ctx.agentLoop.create(id) })

const settle = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Wait until `check` holds, polling every 10 ms for at most 2 s. */
async function until(check: () => boolean): Promise<void> {
  for (let waited = 0; !check(); waited += 10) {
    if (waited > 2000) throw new Error('condition not reached')
    await settle(10)
  }
}

describe('model readiness', () => {
  it('is loading until the first answer, then ready, and announces each state once', async () => {
    const server = await fakeServer(['Qwen-Folder'])
    const { ctx, events, create } = await setup(server)
    const agent = await create('qwen-flash', 'qwen3.8-next-flash')
    await until(() => ctx.modelReadiness.get(agent)?.state.kind === 'ready')
    expect(ctx.modelReadiness.get(agent)).toEqual({
      provider: 'qwen-flash', model: 'qwen3.8-next-flash', expected: 'Qwen-Folder', endpoint: server.endpoint, state: { kind: 'ready' },
    })
    await settle(100)
    expect(events.filter(event => event.sessionId === agent.session.id).map(event => event.readiness?.state.kind)).toEqual(['loading', 'ready'])
  })

  it('names the configured route the server serves instead', async () => {
    const server = await fakeServer(['deepseek-abyss'])
    const { ctx, create } = await setup(server)
    const agent = await create('qwen-flash', 'qwen3.8-next-flash')
    await until(() => ctx.modelReadiness.get(agent)?.state.kind === 'mismatch')
    expect(ctx.modelReadiness.get(agent)).toMatchObject({ state: { kind: 'mismatch', served: ['deepseek-abyss'] }, servedRoute: 'abyss' })
  })

  it('polls until the server serves the route, then stops asking', async () => {
    const server = await fakeServer([])
    server.status = 503
    const { ctx, events, create } = await setup(server)
    const agent = await create('abyss', 'deepseek-abyss')
    await until(() => ctx.modelReadiness.get(agent)?.state.kind === 'loading')
    server.status = 200
    server.ids = ['deepseek-abyss']
    await until(() => ctx.modelReadiness.get(agent)?.state.kind === 'ready')
    expect(events.at(-1)?.readiness?.state).toEqual({ kind: 'ready' })
    const asked = server.requests
    await settle(100)
    expect(server.requests).toBe(asked)
  })

  it('a non-local route has no readiness', async () => {
    const server = await fakeServer(['deepseek-abyss'])
    const { ctx, create } = await setup(server)
    const agent = await create('deepseek', 'deepseek-chat')
    await settle(100)
    expect(ctx.modelReadiness.get(agent)).toBeUndefined()
    expect(server.requests).toBe(0)
  })

  it('announces null, a JSON value, when the session moves to a route that is not local', async () => {
    const server = await fakeServer(['deepseek-abyss'])
    const { ctx, events, create } = await setup(server)
    const agent = await create('abyss', 'deepseek-abyss')
    await until(() => ctx.modelReadiness.get(agent)?.state.kind === 'ready')
    agent.model.select({ provider: 'deepseek', model: 'deepseek-chat' })
    await until(() => ctx.modelReadiness.get(agent) === undefined)
    expect(events.at(-1)).toEqual({ sessionId: agent.session.id, readiness: null })
  })

  it('a stale probe result is discarded after a model change', async () => {
    const server = await fakeServer(['deepseek-abyss'])
    server.delayMs = 150
    const { ctx, create } = await setup(server)
    const agent = await create('abyss', 'deepseek-abyss')
    await until(() => server.requests > 0)
    server.delayMs = 0
    agent.model.select({ provider: 'qwen-flash', model: 'qwen3.8-next-flash' })
    await until(() => ctx.modelReadiness.get(agent)?.provider === 'qwen-flash' && ctx.modelReadiness.get(agent)?.state.kind === 'mismatch')
    await settle(250)
    expect(ctx.modelReadiness.get(agent)).toMatchObject({ provider: 'qwen-flash', state: { kind: 'mismatch' } })
  })

  it('disposing the agent stops polling', async () => {
    const server = await fakeServer([])
    server.status = 503
    const { events, createOwned } = await setup(server)
    const handle = await createOwned('abyss', 'deepseek-abyss')
    await until(() => server.requests > 1)
    await handle.dispose()
    await settle(30)
    const asked = server.requests
    const announced = events.length
    await settle(60)
    expect(server.requests).toBe(asked)
    expect(events.length).toBe(announced)
  })

  it('appends nothing to the session', async () => {
    const server = await fakeServer(['deepseek-abyss'])
    const { ctx, create } = await setup(server)
    const agent = await create('qwen-flash', 'qwen3.8-next-flash')
    const before = agent.session.snapshotEvents().length
    await until(() => ctx.modelReadiness.get(agent)?.state.kind === 'mismatch')
    expect(agent.session.snapshotEvents().length).toBe(before)
  })

  it('follows agents that already exist when it is mounted again, and announces null when it is disposed', async () => {
    const server = await fakeServer(['deepseek-abyss'])
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    const harness = await mountAgentLoopTestHarness(ctx)
    const events: ModelReadinessChanged[] = []
    ctx.on('model-readiness/changed', (payload) => { events.push(payload) })
    const agent = await harness.create(brandString<SessionId>('readiness-remount'), { provider: 'abyss', model: 'deepseek-abyss' })
    const fiber = ctx.plugin(ModelReadinessService, { endpoint: server.endpoint, routes, pollMs: 20, timeoutMs: 500 })
    await fiber.await()
    await until(() => ctx.get('modelReadiness')?.get(agent)?.state.kind === 'ready')
    await fiber.dispose()
    expect(events.at(-1)).toEqual({ sessionId: agent.session.id, readiness: null })
  })

  it('refuses an endpoint that is not an http(s) URL when it loads', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await expect(ctx.plugin(ModelReadinessService, { endpoint: '127.0.0.1:8080/v1', routes, pollMs: 20, timeoutMs: 500 }).await()).rejects.toThrow()
  })

  it('sends the configured API key with every probe', async () => {
    const server = await fakeServer(['deepseek-abyss'])
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ModelReadinessService, { endpoint: server.endpoint, apiKey: 'local-key', routes, pollMs: 20, timeoutMs: 500 })
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(brandString<SessionId>('readiness-key'), { provider: 'abyss', model: 'deepseek-abyss' })
    await until(() => ctx.modelReadiness.get(agent)?.state.kind === 'ready')
    expect(server.authorization).toBe('Bearer local-key')
  })

  it('reads the default model when the agent names none, and has no readiness without either', async () => {
    const server = await fakeServer(['deepseek-abyss'])
    const { ctx } = await setup(server)
    const bare = await harness(ctx).create(brandString<SessionId>('readiness-bare'))
    await settle(50)
    expect(ctx.modelReadiness.get(bare)).toBeUndefined()
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'abyss', model: 'deepseek-abyss' }) } as never)
    const defaulted = await harness(ctx).create(brandString<SessionId>('readiness-default'))
    await until(() => ctx.modelReadiness.get(defaulted)?.state.kind === 'ready')
  })

  it('ignores the disposal of an agent it no longer follows', async () => {
    const server = await fakeServer(['deepseek-abyss'])
    const { ctx, events, createOwned } = await setup(server)
    const handle = await createOwned('abyss', 'deepseek-abyss')
    await until(() => ctx.modelReadiness.get(handle.agent)?.state.kind === 'ready')
    await handle.dispose()
    const announced = events.length
    ctx.emit('agent/disposed', { agent: handle.agent })
    expect(events.length).toBe(announced)
  })

  it('ignores a model selection recorded in a session no agent runs', async () => {
    const server = await fakeServer(['deepseek-abyss'])
    const { ctx, events } = await setup(server)
    const session = ctx.sessions.create(brandString<SessionId>('readiness-agentless'))
    session.append('approval/policy', { policy: 'ask' })
    session.append('model/selection', { provider: 'abyss', model: 'deepseek-abyss' })
    await settle(50)
    expect(events).toEqual([])
    expect(server.requests).toBe(0)
  })

  it('loads without an agent registry and follows nothing', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(ModelReadinessService, { endpoint: 'http://127.0.0.1:1/v1', routes, pollMs: 20, timeoutMs: 500 }).await()
    expect(ctx.modelReadiness).toBeDefined()
  })

  it('offers get to remote clients', async () => {
    const { ctx } = await setup(await fakeServer([]))
    expect(remoteMethods(ctx.modelReadiness).map(method => method.method)).toContain('get')
  })
})
