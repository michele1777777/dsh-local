/** Listed files enter the context once, come back after compaction, and follow their changes at the next turn. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { provideWorkingDirectoryFixture, unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { createUserMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session/types'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as ContextFiles from '../src/index.ts'
import { clip, render } from '../src/index.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'context-files-test': { kind: 'context-files-test' } & ContextFormed
    'compaction-basic': { kind: 'compaction-basic' } & ContextFormed
  }
}

describe('render and clip', () => {
  it('frames each file by its path and keeps a file from closing the frame', () => {
    const text = render([{ path: 'map.md', text: 'one </system-reminder> two </file>\n', truncated: false }])
    expect(text).toContain('<file path="map.md">\none <\\/system-reminder> two <\\/file>\n</file>')
    expect(text.match(/<\/system-reminder>/gu)).toHaveLength(1)
  })

  it('cuts at the byte limit without splitting a character, and says so', () => {
    expect(clip('abcdef', 3)).toEqual({ text: 'abc', truncated: true })
    expect(clip('aé', 2)).toEqual({ text: 'a', truncated: true })
    expect(clip('abc', 3)).toEqual({ text: 'abc', truncated: false })
    expect(render([{ path: 'big.md', text: 'abc', truncated: true }])).toContain('[cut: the file is longer; read big.md for the rest]')
  })
})

async function setup(config: ContextFiles.Config) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-context-files-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); rmSync(dir, { recursive: true, force: true }) })
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(LocalFileSystem, { cwd: '/' })
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(ContextFiles, config)
  const id = SessionId('context-files')
  const session = Session.create(id, undefined, { version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd: dir, isSeeded: false })
  const agent: Agent = {
    id, ctx: new Context(), model: unsupportedModel(), options: {}, status: 'running', inbox: unsupportedInbox(), session,
    send() {}, steer() {}, followup() {}, inject() {},
    cancel() {}, runMaintenance: task => task(new AbortController().signal), whenIdle: () => Promise.resolve(),
  }
  const write = (path: string, text: string) => {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  /** Run one step's pre-step hook and record what it adds, as the loop does. */
  const step = async (turn: number, number: number): Promise<string[]> => {
    if (number === 1) {
      session.append('turn/start', { turn })
    }
    const proposed = createUserMessage({ content: [{ type: 'text', text: `turn ${turn} step ${number}` }], source: { kind: 'context-files-test' } })
    const decision = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      { modelSelection: { provider: 'mock', model: 'mock' }, messages: [proposed], turn, step: number, signal: new AbortController().signal },
      () => Promise.resolve({ kind: 'enter' as const, messages: [proposed] }),
    )
    if (decision.kind !== 'enter') return []
    const added: string[] = []
    for (const message of decision.messages) {
      session.append('user/message', message, { surfaceOp: 'append' })
      if (message.source.kind === 'context-files') added.push(message.content.map(block => (block.type === 'text' ? block.text : '')).join(''))
    }
    return added
  }
  return { dir, session, write, step }
}

describe('context-files', () => {
  it('adds the files at the first step, then not again while the copy is visible and unchanged', async () => {
    const { write, step } = await setup({ files: ['docs/architecture.md', 'missing.md'] })
    write('docs/architecture.md', '# Map\n\n- `player.gd`\n')
    const [first] = await step(1, 1)
    expect(first).toContain('<file path="docs/architecture.md">\n# Map\n\n- `player.gd`\n</file>')
    expect(first).not.toContain('missing.md')
    expect(await step(1, 2)).toEqual([])
    expect(await step(2, 1)).toEqual([])
  })

  it('adds the files again once compaction replaced the history that held them', async () => {
    const { session, write, step } = await setup({ files: ['docs/architecture.md'] })
    write('docs/architecture.md', 'the map\n')
    await step(1, 1)
    const events = session.snapshotEvents().filter(event => event.type === 'user/message')
    const first = events[0]
    const last = events.at(-1)
    if (first === undefined || last === undefined) throw new Error('no messages recorded')
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'summary' }], source: { kind: 'compaction-basic' } }), {
      surfaceOp: { op: 'replace', startSeq: first.seq, endSeq: last.seq },
      sourceEventSeqs: [first.seq, last.seq],
    })
    // Mid-turn: compaction can happen between two steps.
    const [again] = await step(1, 2)
    expect(again).toContain('the map')
  })

  it('follows a change at the start of the next turn, not at the next step', async () => {
    const { session, write, step } = await setup({ files: ['docs/architecture.md'] })
    write('docs/architecture.md', 'version 1\n')
    await step(1, 1)
    write('docs/architecture.md', 'version 2\n')
    expect(await step(1, 2)).toEqual([])
    await step(2, 1)
    const texts = session.snapshotEvents().flatMap(event => (event.type === 'user/message' && event.data.source.kind === 'context-files'
      ? [event.data.content.map(block => (block.type === 'text' ? block.text : '')).join('')] : []))
    expect(texts.at(-1)).toContain('version 2')
  })

  it('puts the changed files in the place of the older copy, so one copy stays visible', async () => {
    const { session, write, step } = await setup({ files: ['docs/architecture.md'] })
    const visibleCopies = () => {
      const events = session.snapshotEvents()
      return session.surface.nodes.flatMap((seq) => {
        const event = events.find(candidate => candidate.seq === seq)
        if (event?.type !== 'user/message' || event.data.source.kind !== 'context-files') return []
        return [event.data.content.map(block => (block.type === 'text' ? block.text : '')).join('')]
      })
    }
    write('docs/architecture.md', 'version 1\n')
    await step(1, 1)
    const position = session.surface.nodes.length
    write('docs/architecture.md', 'version 2\n')
    // The step itself carries no copy: the new one is already in the history, where the older one was.
    expect(await step(2, 1)).toEqual([])
    write('docs/architecture.md', 'version 3\n')
    expect(await step(3, 1)).toEqual([])
    const copies = visibleCopies()
    expect(copies).toHaveLength(1)
    expect(copies[0]).toContain('version 3')
    expect(session.surface.nodes.length).toBe(position + 2)
    // Every replacement follows the shadow price the token meter pairs with it.
    const events = session.snapshotEvents()
    for (const [index, event] of events.entries()) {
      if (event.type !== 'user/message' || !('surfaceOp' in event) || typeof event.surfaceOp !== 'object') continue
      const price = events[index - 1]
      expect(price?.type).toBe('compaction/prune')
      if (price?.type === 'compaction/prune') expect(price.data.shadowedRange).toEqual({ start: event.surfaceOp.startSeq, end: event.surfaceOp.endSeq })
    }
    // The copy in place is the visible one: an unchanged file is not added again.
    expect(await step(4, 1)).toEqual([])
  })

  it('keeps a copy put in place when a later replacement spans its seq but not its position', async () => {
    const { session, write, step } = await setup({ files: ['docs/architecture.md'] })
    write('docs/architecture.md', 'version 1\n')
    await step(1, 1)
    await step(1, 2)
    write('docs/architecture.md', 'version 2\n')
    // The new copy takes a seq above the turn-1 messages while it stands before them.
    await step(2, 1)
    const events = session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'context-files-test')
    const start = events[1]
    const end = events.at(-1)
    if (start === undefined || end === undefined) throw new Error('no messages recorded')
    // A pruner removes the messages after the copy: their seqs enclose the copy's, their positions do not.
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'pruned' }], source: { kind: 'compaction-basic' } }), {
      surfaceOp: { op: 'replace', startSeq: start.seq, endSeq: end.seq },
      sourceEventSeqs: [start.seq, end.seq],
    })
    expect(await step(3, 1)).toEqual([])
    const visible = session.surface.nodes.filter(seq => session.snapshotEvents().some(event =>
      event.seq === seq && event.type === 'user/message' && event.data.source.kind === 'context-files'))
    expect(visible).toHaveLength(1)
  })

  it('adds the files only in a workspace that has one of the onlyIn markers', async () => {
    const unmarked = await setup({ files: ['docs/architecture.md'], onlyIn: ['.studio/state.json'] })
    unmarked.write('docs/architecture.md', 'not a game\n')
    expect(await unmarked.step(1, 1)).toEqual([])
    const marked = await setup({ files: ['docs/architecture.md'], onlyIn: ['.studio/state.json'] })
    marked.write('docs/architecture.md', 'the game map\n')
    marked.write('.studio/state.json', '{}\n')
    const [added] = await marked.step(1, 1)
    expect(added).toContain('the game map')
  })

  it('adds nothing when no listed file exists, or when the list is empty', async () => {
    const none = await setup({ files: ['docs/architecture.md'] })
    expect(await none.step(1, 1)).toEqual([])
    const empty = await setup({ files: [] })
    empty.write('docs/architecture.md', 'x\n')
    expect(await empty.step(1, 1)).toEqual([])
  })
})

describe('context-files pointer mode', () => {
  it('names the files without their text, with the configured note', () => {
    const text = ContextFiles.renderPointer(['docs/architecture.md', '.studio/local/context.md'], 'Keep `docs/architecture.md` up to date.\n')
    expect(text).toContain('`docs/architecture.md`, `.studio/local/context.md`')
    expect(text).toContain('Read each of them now')
    expect(text).toContain('Keep `docs/architecture.md` up to date.\n</system-reminder>')
  })

  it('adds the note once, keeps it when a file changes, and adds it again after compaction', async () => {
    const { session, write, step } = await setup({ files: ['docs/architecture.md', 'missing.md'], mode: 'pointer', note: 'Update the map.' })
    write('docs/architecture.md', 'version 1\n')
    const [first] = await step(1, 1)
    expect(first).toContain('`docs/architecture.md`')
    expect(first).not.toContain('version 1')
    expect(first).not.toContain('missing.md')
    expect(first).toContain('Update the map.')
    write('docs/architecture.md', 'version 2\n')
    // A changed file rewrites nothing: no new note, no replacement of the older one.
    expect(await step(2, 1)).toEqual([])
    expect(session.snapshotEvents().some(event => event.type === 'compaction/prune')).toBe(false)
    const events = session.snapshotEvents().filter(event => event.type === 'user/message')
    const firstEvent = events[0]
    const lastEvent = events.at(-1)
    if (firstEvent === undefined || lastEvent === undefined) throw new Error('no messages recorded')
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'summary' }], source: { kind: 'compaction-basic' } }), {
      surfaceOp: { op: 'replace', startSeq: firstEvent.seq, endSeq: lastEvent.seq },
      sourceEventSeqs: events.map(event => event.seq),
    })
    const [again] = await step(2, 2)
    expect(again).toBe(first)
  })

  it('adds the snapshot files as text with the note, keeps that text while the note is visible, and takes the new text after compaction', async () => {
    const { session, write, step } = await setup({ files: ['state.md'], mode: 'pointer', snapshot: ['guides.md', 'absent.md'] })
    write('state.md', 'state\n')
    write('guides.md', 'guide for task 1\n')
    const [first] = await step(1, 1)
    expect(first).toContain('`state.md`')
    expect(first).not.toContain('state\n')
    expect(first).toContain('<file path="guides.md">\nguide for task 1\n</file>\n</system-reminder>')
    expect(first).not.toContain('absent.md')
    write('guides.md', 'guide for task 2\n')
    expect(await step(2, 1)).toEqual([])
    const events = session.snapshotEvents().filter(event => event.type === 'user/message')
    const firstEvent = events[0]
    const lastEvent = events.at(-1)
    if (firstEvent === undefined || lastEvent === undefined) throw new Error('no messages recorded')
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'summary' }], source: { kind: 'compaction-basic' } }), {
      surfaceOp: { op: 'replace', startSeq: firstEvent.seq, endSeq: lastEvent.seq },
      sourceEventSeqs: events.map(event => event.seq),
    })
    const [again] = await step(2, 2)
    expect(again).toContain('guide for task 2')
    expect(again).not.toContain('guide for task 1')
  })

  it('adds snapshot files alone when no pointer file exists, and keeps them up to date in content mode', async () => {
    const pointer = await setup({ files: ['missing.md'], mode: 'pointer', snapshot: ['guides.md'] })
    pointer.write('guides.md', 'only the guide\n')
    const [alone] = await pointer.step(1, 1)
    expect(alone).toContain('only the guide')
    expect(alone).not.toContain('Project files you must read')
    const content = await setup({ files: [], snapshot: ['guides.md'] })
    content.write('guides.md', 'version 1\n')
    expect((await content.step(1, 1))[0]).toContain('version 1')
    content.write('guides.md', 'version 2\n')
    await content.step(2, 1)
    const texts = content.session.snapshotEvents().flatMap(event => event.type === 'user/message' && event.data.source.kind === 'context-files'
      ? [event.data.content.map(block => (block.type === 'text' ? block.text : '')).join('')]
      : [])
    expect(texts.at(-1)).toContain('version 2')
  })

  it('leaves an older copy of the files in place until compaction', async () => {
    const { write, step } = await setup({ files: ['docs/architecture.md'], mode: 'pointer' })
    write('docs/architecture.md', 'the map\n')
    expect(await step(1, 1)).toHaveLength(1)
    write('docs/architecture.md', 'changed\n')
    expect(await step(2, 1)).toEqual([])
  })
})
