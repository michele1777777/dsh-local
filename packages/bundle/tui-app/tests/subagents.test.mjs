/** Subagent rows under the status line, their states, and a subagent's conversation shown in place of the main one. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
register('./ui-loader.mjs', import.meta.url)
const { App } = await import('../src/app.tsx')
const { createHarness } = await import('./ui-harness.mjs')
const { createStore } = await import('../src/store.ts')
const { mergeCommands } = await import('../src/commands.ts')
const { textOfRow, widthOf } = await import('../src/rich-text.ts')
const { activityOf, catalogEntries, listedSubagents, subagentBanner, subagentRows, SUBAGENT_ROWS } = await import('../src/subagents.ts')
const { emptyTranscript } = await import('../src/transcript.ts')
const { composerError } = await import('../src/composer-error.ts')
const { fixture } = await import('./fixtures.mjs')

const text = rows => rows.map(textOfRow).join('\n')
const child = (overrides = {}) => ({ id: 'child-1', name: 'explorer', label: 'Find missing double jumps', createdAt: 2000, state: 'running', tools: 3, tokens: 12500, startedAt: 1000, ...overrides })
const event = (type, time, data = {}) => ({ type, time, seq: 0, data })

function setup(overrides = {}, columns = 100, height = 30) {
  const store = createStore(fixture(overrides)), calls = { opened: [], closed: 0, cancel: 0, submit: [] }
  const controller = {
    async submit(value) { calls.submit.push(value) }, async runCommand() {}, cancel() { calls.cancel++ }, exit() {},
    commands: () => mergeCommands([]), answerApproval() {}, answerQuestion() {}, hint() {}, closePicker() {},
    report(error) { store.update((s) => { s.composerError = composerError(error) }) },
    async openSubagent(id) { calls.opened.push(id) }, closeSubagent() { calls.closed++ },
  }
  return { h: createHarness(App, store, controller, columns, height), store, calls }
}
async function click(h, predicate) {
  for (const [y, value] of h.rows().entries()) {
    let x = 0
    for (const part of value.spans) {
      if (part.action !== undefined && predicate(part.action)) { await h.key(`\x1b[<0;${x + 1};${y + 1}M`); await h.key(`\x1b[<0;${x + 1};${y + 1}m`); return }
      x += widthOf(part.text)
    }
  }
  assert.fail(`no visible target in:\n${h.text()}`)
}

test('the parent catalog names each local child; external and malformed entries are skipped', () => {
  const entries = catalogEntries({ subagentCatalog: [
    { id: 'a1b2c3d4e5', mode: 'continuable', label: 'Explore', name: 'explorer', createdAt: 5 },
    { id: 'f6e5d4c3b2', mode: 'one-shot', createdAt: 7 },
    { id: 'external-1', mode: 'external', name: 'codex' },
    null, { mode: 'one-shot' },
  ] })
  assert.deepEqual(entries, [
    { id: 'a1b2c3d4e5', name: 'explorer', label: 'Explore', createdAt: 5 },
    { id: 'f6e5d4c3b2', name: 'f6e5d4c3', label: '', createdAt: 7 },
  ])
  assert.deepEqual(catalogEntries({}), [])
})

test('a child is running while a turn is open, done after a completed turn and failed after any other ending', () => {
  const started = [event('turn/start', 1000), event('tool/call', 1100, { name: 'read' }), event('tool/call', 1200, { name: 'grep' }),
    event('assistant/message', 1300, { usage: { inputTokens: 9000, outputTokens: 500 } })]
  assert.deepEqual(activityOf(started, false), { state: 'running', tools: 2, tokens: 9500, startedAt: 1000, lastTool: 'grep' })
  const done = [...started, event('turn/end', 4000, { reason: { kind: 'completed' } })]
  assert.deepEqual(activityOf(done, false), { state: 'done', tools: 2, tokens: 9500, startedAt: 1000, endedAt: 4000, lastTool: 'grep' })
  assert.equal(activityOf([...started, event('turn/end', 4000, { reason: { kind: 'error' } })], false).state, 'failed')
  // A live running Agent outranks a log that shows its last turn closed.
  assert.equal(activityOf(done, true).state, 'running')
  assert.equal(activityOf(done, true).endedAt, undefined)
})

test('running children and those created since the latest prompt are listed; older finished ones are not', () => {
  const rows = [child({ id: 'old', createdAt: 100, state: 'done' }), child({ id: 'old-running', createdAt: 100 }), child({ id: 'new', createdAt: 900, state: 'done' })]
  assert.deepEqual(listedSubagents(rows, 500).map(value => value.id), ['old-running', 'new'])
})

test('each row shows its state glyph, name, label and progress, then Done (…) with the totals once finished', () => {
  const rows = subagentRows([child(), child({ id: 'child-2', name: 'tester', label: '', state: 'done', tools: 1, tokens: 0, endedAt: 66_000 }),
    child({ id: 'child-3', name: 'broken', state: 'failed', endedAt: 2500 })], 120, '⠋', 31_000)
  assert.equal(text(rows), [
    '  ⠋ explorer · Find missing double jumps · 3 tool uses · 13k tokens · 30s',
    '  ✓ tester · Done (1 tool use · 1m 5s)',
    '  ✗ broken · Find missing double jumps · Failed (3 tool uses · 13k tokens · 1.5s)',
  ].join('\n'))
  assert.deepEqual(rows[0].spans.find(part => part.text === 'explorer').action, { kind: 'open-subagent', id: 'child-1' })
  const running = subagentRows([child({ lastTool: 'read' })], 120, '⠋', 31_000)
  assert.match(textOfRow(running[0]), /explorer · Find missing double jumps · read · 3 tool uses/u)
})

test('past the row limit the newest children stay and one row counts the rest', () => {
  const many = Array.from({ length: SUBAGENT_ROWS + 2 }, (_, index) => child({ id: `c${index}`, name: `agent-${index + 1}`, label: '' }))
  const rows = subagentRows(many, 100, '⠋', 2000)
  assert.equal(rows.length, SUBAGENT_ROWS + 1)
  assert.equal(textOfRow(rows[0]), '  +2 more subagents · /subagents lists them')
  assert.match(textOfRow(rows[1]), /agent-3/u)
  // The keyboard selection marks its row.
  const selected = subagentRows(many, 100, '⠋', 2000, SUBAGENT_ROWS + 1)
  assert.match(textOfRow(selected.at(-1)), /^› ⠋ agent-7/u)
  assert.ok(selected.at(-1).spans.some(part => part.inverse === true))
})

test('the banner over a subagent conversation returns to the main one', () => {
  const banner = subagentBanner({ name: 'explorer', label: 'Find missing double jumps', state: 'done' }, 120)
  assert.equal(textOfRow(banner), '← main   subagent explorer · Find missing double jumps · done   Esc returns to the main conversation')
  assert.deepEqual(banner.spans[0].action, { kind: 'close-subagent' })
})

test('the rows sit under the status line, and a click opens that subagent', async () => {
  const { h, calls } = setup({ subagents: [child()], subagentsSince: 0 })
  try {
    const lines = h.rows().map(textOfRow)
    const status = lines.findIndex(line => /Ready/u.test(line))
    assert.match(lines[status + 1], /explorer · Find missing double jumps/u)
    await click(h, action => action.kind === 'open-subagent')
    assert.deepEqual(calls.opened, ['child-1'])
  } finally { h.dispose() }
})

test('Down from an empty composer selects a subagent row and Enter opens it; Up past the first row leaves', async () => {
  const { h, calls } = setup({ subagents: [child(), child({ id: 'child-2', name: 'tester' })], subagentsSince: 0 })
  try {
    await h.key('', { downArrow: true })
    assert.match(h.text(), /› ⠋ explorer|› [^\n]* explorer/u)
    await h.key('', { downArrow: true })
    assert.match(h.text(), /› [^\n]*tester/u)
    await h.key('', { return: true })
    assert.deepEqual(calls.opened, ['child-2'])
    assert.equal(calls.submit.length, 0)
    await h.key('', { downArrow: true })
    await h.key('', { upArrow: true })
    assert.doesNotMatch(h.text(), /› [^\n]*explorer/u)
  } finally { h.dispose() }
})

test('an open subagent shows its own conversation under the banner, and Esc returns without interrupting the main turn', async () => {
  const transcript = emptyTranscript()
  transcript.items.push({ kind: 'assistant', id: 'a1', reasoning: '', text: 'The orbs are missing in phrase 3.', settled: true })
  const main = emptyTranscript()
  main.items.push({ kind: 'assistant', id: 'a1', reasoning: '', text: 'Main conversation answer.', settled: true })
  const { h, calls } = setup({ status: 'running', transcript: main, viewing: { id: 'child-1', name: 'explorer', label: 'Find missing double jumps', state: 'done', transcript } })
  try {
    assert.match(h.text(), /← main {3}subagent explorer/u)
    assert.match(h.text(), /The orbs are missing in phrase 3\./u)
    assert.doesNotMatch(h.text(), /Main conversation answer\./u)
    assert.match(h.text(), /Viewing subagent explorer · Esc returns/u)
    await h.key('', { escape: true })
    assert.equal(calls.closed, 1)
    assert.equal(calls.cancel, 0)
  } finally { h.dispose() }
})
