/** Listed commands are refused as background starts and run unchanged in the foreground. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { unsupportedModel, createInboxStub, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session/types'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import * as BashEnv from '@deepseek-ai/dsh-shell-env'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import * as ForegroundCommands from '../src/index.ts'
import { listedCommand } from '../src/index.ts'

describe('listedCommand', () => {
  const entries = ['studio play', 'studio forge run', 'make serve']

  it('finds an entry where a command of the line starts', () => {
    expect(listedCommand('studio play --scene res://main.tscn 2>&1', entries)).toBe('studio play')
    expect(listedCommand('cd game && studio play', entries)).toBe('studio play')
    expect(listedCommand('true; studio   forge run x', entries)).toBe('studio forge run')
    expect(listedCommand('echo a | studio play', entries)).toBe('studio play')
    expect(listedCommand('(studio play)', entries)).toBe('studio play')
    expect(listedCommand('ls\nstudio play', entries)).toBe('studio play')
    expect(listedCommand('FOO=1 env BAR=2 studio play', entries)).toBe('studio play')
    expect(listedCommand('timeout 600 studio play', entries)).toBe('studio play')
    expect(listedCommand('nohup ~/.local/bin/studio play', entries)).toBe('studio play')
    expect(listedCommand('x=$(studio play)', entries)).toBe('studio play')
  })

  it('leaves other commands and other words alone', () => {
    expect(listedCommand('studio player', entries)).toBeUndefined()
    expect(listedCommand('studio status', entries)).toBeUndefined()
    expect(listedCommand('mystudio play', entries)).toBeUndefined()
    expect(listedCommand('echo studio play', entries)).toBeUndefined()
    expect(listedCommand('studio forge add', entries)).toBeUndefined()
  })

  it('takes a single word as every command of that program', () => {
    expect(listedCommand('studio status --json', ['studio'])).toBe('studio')
    expect(listedCommand('studios', ['studio'])).toBeUndefined()
    expect(listedCommand('anything', ['  '])).toBeUndefined()
  })
})

async function setup(commands: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-foreground-commands-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); rmSync(dir, { recursive: true, force: true }) })
  provideWorkingDirectoryFixture(ctx)
  for (const plugin of [SessionStore, SessionProjectionRegistry, SystemPrompt, ToolRuntime, NativeToolExecutor, AgentRegistry]) {
    await ctx.plugin(plugin)
  }
  await ctx.plugin(LocalJobRegistry, { pumpPollMs: 10 })
  await ctx.plugin(ToolJobs)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(BashEnv)
  await ctx.plugin(LocalBashExecutor, { timeoutMs: 10_000, graceMs: 50 })
  await ctx.plugin(ToolBash)
  await ctx.plugin(ForegroundCommands, { commands })
  const id = SessionId('foreground-owner')
  const agent: Agent = {
    id, ctx, model: unsupportedModel(), options: {}, status: 'running', inbox: createInboxStub(),
    session: Session.create(id, undefined, { version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd: dir, isSeeded: false }),
    send() {}, steer() {}, followup() {}, inject() {},
    cancel() {}, runMaintenance: task => task(new AbortController().signal), whenIdle: () => Promise.resolve(),
  }
  await ctx.agents.register(agent)
  const signal = new AbortController().signal
  const call = (args: Record<string, unknown>) =>
    executeToolFixture(ctx, { name: 'bash', arguments: { description: 'Run a test command', workdir: dir, ...args }, agent, signal, callId: ToolCallId('foreground-call') })
  return { ctx, agent, call }
}

describe('foreground-commands', () => {
  it('refuses a background start of a listed command before anything runs, and says how to run it', async () => {
    const { ctx, agent, call } = await setup(['studio play'])
    const refused = await call({ command: 'studio() { echo ran; }; studio play --try x', run_in_background: true })
    expect(refused).toMatchObject({ isError: true, error: { info: { name: 'ForegroundOnly', code: 'FOREGROUND_ONLY' } } })
    expect(JSON.stringify(refused.content)).toContain('`studio play` must run in the foreground: call bash again with the same command and without run_in_background')
    expect(ctx.jobs.list(agent.id)).toHaveLength(0)
  })

  it('runs the listed command in the foreground and other commands in the background as before', async () => {
    const { ctx, agent, call } = await setup(['studio play'])
    const foreground = await call({ command: 'studio() { echo ran "$1"; }; studio play' })
    expect(foreground.isError).toBe(false)
    expect(JSON.stringify(foreground.content)).toContain('ran play')
    const background = await call({ command: 'echo other', run_in_background: true })
    expect(background.isError).toBe(false)
    if (!background.isError) expect(background.value).toMatchObject({ kind: 'background' })
    expect(ctx.jobs.list(agent.id)).toHaveLength(1)
  })

  it('refuses nothing with an empty list', async () => {
    const { call } = await setup([])
    const background = await call({ command: 'studio play', run_in_background: true })
    expect(background.isError).toBe(false)
  })
})
