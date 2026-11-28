import { test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { realpathSync } from 'node:fs'
register('./ui-loader.mjs', import.meta.url)
const { startShell, shellPromptText, splitShellText, shellState } = await import('../src/shell.ts')
const { itemRows } = await import('../src/document.ts')
const { textOfRow } = await import('../src/rich-text.ts')
const { App } = await import('../src/app.tsx')
const { createHarness } = await import('./ui-harness.mjs')
const { createStore } = await import('../src/store.ts')
const { mergeCommands } = await import('../src/commands.ts')
const { fixture } = await import('./fixtures.mjs')

const text = rows => rows.map(textOfRow).join('\n')

test('a shell command runs in the given folder and reports stdout, stderr and the exit code', async () => {
  const chunks = []
  const cwd = realpathSync(tmpdir())
  const outcome = await startShell('pwd; echo oops >&2; exit 3', cwd, chunk => { chunks.push(chunk) }).done
  assert.equal(outcome.stdout, `${cwd}\n`)
  assert.equal(outcome.stderr, 'oops\n')
  assert.equal(outcome.exitCode, 3)
  assert.equal(outcome.signal, null)
  assert.equal(chunks.join('').length, `${cwd}\noops\n`.length)
})

test('stopping a shell command sends Ctrl+C to its whole group first, then a kill', async () => {
  const run = startShell('sleep 30; echo never', tmpdir(), () => {})
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.equal(run.stop(), 'SIGINT')
  const outcome = await run.done
  assert.ok(outcome.signal === 'SIGINT' || outcome.exitCode === 130, JSON.stringify(outcome))
  assert.equal(run.stop(), 'SIGKILL')
  assert.equal(shellState(outcome).startsWith('stopped by') || shellState(outcome) === 'exit 130', true)
})

test('the model reads the command, both streams and the ending, and long output keeps its end', () => {
  const part = shellPromptText('studio gpu restore', { exitCode: 0, signal: null, stdout: 'a'.repeat(50) + 'END\n', stderr: '' }, 10)
  assert.match(part, /^\n\nI ran this command in my terminal, outside your sandbox:\n<bash-input>studio gpu restore<\/bash-input>\n/u)
  assert.match(part, /<bash-stdout>\[43 earlier characters omitted\]\naaaaaaaEND<\/bash-stdout>/u)
  assert.match(part, /<bash-stderr><\/bash-stderr>\n<bash-exit>exit code 0<\/bash-exit>$/u)
  assert.match(shellPromptText('x', { exitCode: null, signal: 'SIGINT', stdout: '', stderr: '' }, 10), /<bash-exit>stopped by SIGINT<\/bash-exit>/u)
})

test('a sent message shows its typed text and names each staged command instead of its output', () => {
  const sent = 'why does this fail?' + shellPromptText('ls /nope', { exitCode: 2, signal: null, stdout: '', stderr: 'No such file' }, 100)
    + shellPromptText('pwd', { exitCode: 0, signal: null, stdout: '/x', stderr: '' }, 100)
  assert.deepEqual(splitShellText(sent), { text: 'why does this fail?', commands: ['ls /nope', 'pwd'] })
  const rows = text(itemRows({ kind: 'user', id: 'user-1', text: sent, queued: false, settled: true }, { width: 80, expanded: false, overrides: {} }))
  assert.match(rows, /why does this fail\?/u)
  assert.match(rows, /! ls \/nope · output sent/u)
  assert.doesNotMatch(rows, /No such file|bash-stdout/u)
})

test('a shell item shows the command in the shell tone, its state, and folded only the last output lines', () => {
  const output = Array.from({ length: 10 }, (_, index) => `line ${index}`).join('\n') + '\n'
  const item = { kind: 'shell', id: 'shell-1', command: 'seq 10', output, outcome: { exitCode: 0, signal: null }, settled: true }
  const folded = itemRows(item, { width: 80, expanded: false, overrides: {} })
  assert.match(text(folded), /! seq 10 · exit 0/u)
  assert.match(text(folded), /… 4 earlier lines/u)
  assert.doesNotMatch(text(folded), /line 3\b/u)
  assert.match(text(folded), /line 9/u)
  assert.equal(folded[1].spans.find(part => part.text.includes('!'))?.tone, 'shell')
  const open = text(itemRows(item, { width: 80, expanded: true, overrides: {} }))
  assert.match(open, /line 0/u)
  const running = text(itemRows({ ...item, output: '', outcome: undefined, settled: false }, { width: 80, expanded: false, overrides: {} }))
  assert.match(running, /! seq 10 · running/u)
  assert.match(running, /Esc stops it/u)
})

function setup() {
  const store = createStore(fixture()), calls = { submit: [], shell: [], stops: 0, cancel: 0, errors: [] }
  let running = false
  const controller = {
    async submit(value) { calls.submit.push(value) }, async runCommand() {},
    async runShell(command) { calls.shell.push(command) },
    stopShell() { if (!running) return false; calls.stops++; return true },
    cancel() { calls.cancel++ }, exit() {}, commands() { return mergeCommands([]) },
    answerApproval() {}, answerQuestion() {}, hint() {}, closePicker() {}, report(error) { calls.errors.push(error.message) },
  }
  return { h: createHarness(App, store, controller, 80, 24), calls, setRunning(value) { running = value } }
}

const composerRule = h => h.rows().find(value => textOfRow(value).includes('shell command'))

test('! on an empty prompt turns the composer into a pink shell command line, and Enter runs it', async () => {
  const { h, calls } = setup()
  try {
    await h.key('!')
    const rule = composerRule(h)
    assert.ok(rule !== undefined, h.text())
    assert.ok(rule.spans.every(part => part.tone === 'shell'))
    assert.match(h.text(), /!\s+Run a command in your shell/u)
    await h.paste('ls -la')
    assert.match(h.text(), /! ls -la/u)
    await h.key('', { return: true })
    assert.deepEqual(calls.shell, ['ls -la'])
    assert.deepEqual(calls.submit, [])
    assert.equal(composerRule(h), undefined)
    assert.match(h.text(), /›\s+Ask anything/u)
  } finally { h.dispose() }
})

test('! inside a draft is typed, and Backspace or Esc on an empty shell draft returns to the prompt', async () => {
  const { h, calls } = setup()
  try {
    await h.paste('hi')
    await h.key('!')
    assert.match(h.text(), /› hi!/u)
    for (let index = 0; index < 3; index++) await h.key('', { backspace: true })
    await h.key('!')
    assert.ok(composerRule(h) !== undefined)
    await h.key('', { backspace: true })
    assert.equal(composerRule(h), undefined)
    await h.key('!')
    await h.key('', { escape: true })
    assert.equal(composerRule(h), undefined)
    assert.deepEqual(calls.shell, [])
  } finally { h.dispose() }
})

test('Esc stops a running shell command before anything else, and history recalls a command in shell mode', async () => {
  const { h, calls, setRunning } = setup()
  try {
    await h.key('!')
    await h.paste('make test')
    await h.key('', { return: true })
    setRunning(true)
    await h.key('', { escape: true })
    assert.equal(calls.stops, 1)
    assert.equal(calls.cancel, 0)
    await h.key('', { upArrow: true })
    assert.ok(composerRule(h) !== undefined)
    assert.match(h.text(), /! make test/u)
    await h.key('', { downArrow: true })
    assert.equal(composerRule(h), undefined)
  } finally { h.dispose() }
})
