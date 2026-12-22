import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { apply, DEFAULTS, LEVELS, writeLogLine } from '../index.js'
import { resolveConfig } from '../lib/router.js'

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'think-router-test-'))
const quiet = () => ({ info() {}, warn() {}, debug() {} })

/**
 * Minimal stand-in for the Cordis context + llm waterfall. `dispatch` runs our
 * listeners in registration order and finally the fake adapter, so a nested
 * `ctx.llm.stream(other)` re-enters the same listeners exactly like DSH does.
 */
function harness(config = {}, adapter) {
  const calls = []
  const logs = []
  const listeners = []
  const terminal = adapter ?? (async function* (options) {
    calls.push(options)
    yield { type: 'text', text: `answer via ${options.reasoningEffort}` }
  })
  const ctx = {
    effect(fn) { fn() },
    on(event, fn) { if (event === 'llm/stream') listeners.push(fn) },
    logger: () => ({ info: (...a) => logs.push(['info', ...a]), warn: (...a) => logs.push(['warn', ...a]), debug: (...a) => logs.push(['debug', ...a]) }),
    llm: {
      stream(options) { return dispatch(0, options) },
    },
  }
  function dispatch(index, options) {
    if (index >= listeners.length) return terminal(options)
    return listeners[index](options, () => dispatch(index + 1, options))
  }
  apply(ctx, config)
  return { ctx, calls, logs, listeners, stream: options => ctx.llm.stream(options) }
}

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

const baseOptions = (overrides = {}) => ({
  provider: 'qwen4-uncensored',
  model: 'qwen4-35b-a3b-custom-qwen4-a3b-compact-abliterated',
  reasoningEffort: 'high',
  sessionId: 'session-test',
  messages: [{ id: 'm1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] }],
  ...overrides,
})

function readLog(file) {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
}

test('plugin exports its metadata and enabled=false registers nothing', () => {
  assert.deepEqual([...LEVELS], ['off', 'low', 'high', 'xhigh'])
  assert.equal(DEFAULTS.triggerEffort, 'high')
  const h = harness({ enabled: false, log: false })
  assert.equal(h.listeners.length, 0)
})

test('a trivial prompt to the local Qwen is re-routed to effort off, without looping', async () => {
  const dir = tempDir()
  try {
    const logFile = path.join(dir, 'decisions.jsonl')
    const h = harness({ logFile })
    assert.equal(h.listeners.length, 1)
    const options = baseOptions({ reasoningEffort: 'high' })
    const chunks = await collect(h.stream(options))
    assert.deepEqual(chunks, [{ type: 'text', text: 'answer via off' }])
    assert.equal(h.calls.length, 1, 'adapter must be called exactly once')
    assert.equal(h.calls[0].reasoningEffort, 'off')
    assert.equal(options.reasoningEffort, 'high', 'the original options object is not mutated')
    assert.equal(h.logs.filter(l => l[0] === 'warn').length, 0)
    const entries = readLog(logFile)
    assert.equal(entries.length, 1)
    assert.equal(entries[0].action, 'override')
    assert.equal(entries[0].requested, 'high')
    assert.equal(entries[0].effort, 'off')
    assert.equal('preview' in entries[0], false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('routing works on deeply frozen options/messages (DSH freezes them)', async () => {
  const dir = tempDir()
  try {
    const logFile = path.join(dir, 'd.jsonl')
    const messages = Object.freeze([
      Object.freeze({ id: 'm1', role: 'user', source: Object.freeze({ kind: 'user' }), content: Object.freeze([Object.freeze({ type: 'text', text: '请证明根号 2 是无理数' })]) }),
    ])
    const options = Object.freeze(baseOptions({ log: true, messages, reasoningEffort: 'high' }))
    const h = harness({ logFile })
    const chunks = await collect(h.stream(options))
    assert.deepEqual(chunks, [{ type: 'text', text: 'answer via high' }])
    assert.equal(h.calls.length, 1)
    assert.equal(h.calls[0].reasoningEffort, 'high')
    assert.equal(readLog(logFile).length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('manual off/low on heavy work is respected while it differs from triggerEffort', async () => {
  const dir = tempDir()
  try {
    for (const initial of ['off', 'low']) {
      const h = harness({ logFile: path.join(dir, `${initial}.jsonl`) })
      const options = baseOptions({
        reasoningEffort: initial,
        messages: [{ role: 'user', source: { kind: 'user' }, content: '帮我写一个 Python 脚本读取 CSV 并统计每个类别的平均值' }],
      })
      // With the default triggerEffort='high', a manual off/low is a manual
      // choice and must be respected. This also proves the manual bypass.
      const chunks = await collect(h.stream(options))
      assert.deepEqual(chunks, [{ type: 'text', text: `answer via ${initial}` }])
      assert.equal(h.calls.length, 1)
      assert.equal(h.calls[0].reasoningEffort, initial)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('with triggerEffort=null the plugin owns every effort level and promotes heavy work', async () => {
  const dir = tempDir()
  try {
    const logFile = path.join(dir, 'override.jsonl')
    const h = harness({ logFile, triggerEffort: null })
    for (const initial of ['off', 'low', 'high']) {
      const options = baseOptions({
        reasoningEffort: initial,
        messages: [{ role: 'user', source: { kind: 'user' }, content: '帮我写一个 Python 脚本读取 CSV 并统计每个类别的平均值' }],
      })
      const chunks = await collect(h.stream(options))
      assert.deepEqual(chunks, [{ type: 'text', text: 'answer via high' }])
    }
    assert.equal(h.calls.length, 3)
    const entries = readLog(logFile)
    assert.deepEqual(entries.map(e => e.effort), ['high', 'high', 'high'])
    assert.deepEqual(entries.map(e => e.action), ['override', 'override', 'keep'])
    assert.deepEqual(entries.map(e => e.requested), ['off', 'low', 'high'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a manual effort already equal to triggerEffort is routed; other manual levels bypass the router', async () => {
  const dir = tempDir()
  try {
    const logFile = path.join(dir, 'manual.jsonl')
    const h = harness({ logFile })
    const heavy = '请证明根号 2 是无理数'
    // manual xhigh on a trivial prompt is respected
    await collect(h.stream(baseOptions({ reasoningEffort: 'xhigh' })))
    // manual medium is neither triggerEffort nor a routed level → bypass
    await collect(h.stream(baseOptions({ reasoningEffort: 'medium' })))
    // manual low is respected even for heavy work
    await collect(h.stream(baseOptions({ reasoningEffort: 'low', messages: [{ role: 'user', source: { kind: 'user' }, content: heavy }] })))
    // requested effort equal to triggerEffort is routed (and logged)
    await collect(h.stream(baseOptions({ reasoningEffort: 'high', messages: [{ role: 'user', source: { kind: 'user' }, content: heavy }] })))
    assert.deepEqual(h.calls.map(c => c.reasoningEffort), ['xhigh', 'medium', 'low', 'high'])
    const entries = readLog(logFile)
    assert.equal(entries.length, 1, 'only the routed request is logged')
    assert.equal(entries[0].action, 'keep')
    assert.equal(entries[0].effort, 'high')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('other providers, non-matching models and internal purposes pass straight through', async () => {
  const dir = tempDir()
  try {
    const logFile = path.join(dir, 'skip.jsonl')
    const h = harness({ logFile, models: ['only-this-model'] })
    await collect(h.stream(baseOptions({ provider: 'deepseek', model: 'only-this-model' })))
    await collect(h.stream(baseOptions({ provider: 'qwen4-uncensored', model: 'some-other-model' })))
    const allowed = harness({ logFile: path.join(dir, 'a.jsonl') })
    await collect(allowed.stream(baseOptions({ purpose: 'compaction' })))
    await collect(allowed.stream(baseOptions({ purpose: 'session-title' })))
    await collect(allowed.stream(baseOptions()))
    assert.deepEqual(h.calls.map(c => c.reasoningEffort), ['high', 'high'])
    assert.equal(readLog(logFile).length, 0)
    assert.deepEqual(allowed.calls.map(c => c.reasoningEffort), ['high', 'high', 'off'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('all local provider aliases are routed', async () => {
  const dir = tempDir()
  try {
    const h = harness({ logFile: path.join(dir, 'p.jsonl') })
    for (const provider of DEFAULTS.providers) await collect(h.stream(baseOptions({ provider })))
    assert.deepEqual(h.calls.map(c => c.reasoningEffort), DEFAULTS.providers.map(() => 'off'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('when there is no human message the request passes through untouched', async () => {
  const dir = tempDir()
  try {
    const h = harness({ logFile: path.join(dir, 'none.jsonl') })
    await collect(h.stream(baseOptions({ reasoningEffort: 'low', messages: [] })))
    await collect(h.stream(baseOptions({ reasoningEffort: 'low', messages: [{ role: 'user', source: { kind: 'schedule' }, content: '请证明这个定理' }] })))
    assert.deepEqual(h.calls.map(c => c.reasoningEffort), ['low', 'low'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('streaming chunks and errors from the inner stream are forwarded unchanged', async () => {
  const dir = tempDir()
  const boom = new Error('adapter exploded')
  const seen = []
  async function* failingAdapter(options) {
    seen.push(options.reasoningEffort)
    yield { type: 'text', text: 'partial' }
    throw boom
  }
  try {
    const failing = harness({ logFile: path.join(dir, 'err.jsonl') }, failingAdapter)
    const received = []
    await assert.rejects(async () => {
      for await (const chunk of failing.stream(baseOptions())) received.push(chunk)
    }, err => err === boom)
    assert.deepEqual(received, [{ type: 'text', text: 'partial' }])
    assert.deepEqual(seen, ['off'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the log preview is opt-in via debugPreview', async () => {
  const dir = tempDir()
  try {
    const hidden = harness({ logFile: path.join(dir, 'default.jsonl') })
    await collect(hidden.stream(baseOptions()))
    const hiddenEntry = readLog(path.join(dir, 'default.jsonl'))[0]
    assert.equal('preview' in hiddenEntry, false)

    const shown = harness({ logFile: path.join(dir, 'debug.jsonl'), debugPreview: true })
    await collect(shown.stream(baseOptions()))
    const shownEntry = readLog(path.join(dir, 'debug.jsonl'))[0]
    assert.equal(shownEntry.preview, '你好')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('logging failures never break routing', async () => {
  const dir = tempDir()
  try {
    const h = harness({ logFile: dir }) // directory path → append fails
    const chunks = await collect(h.stream(baseOptions()))
    assert.deepEqual(chunks, [{ type: 'text', text: 'answer via off' }])
    assert.equal(h.calls.length, 1)
    assert.equal(h.logs.filter(l => l[0] === 'warn').length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('writeLogLine rotates the log once it exceeds maxLogBytes and respects log=false', () => {
  const dir = tempDir()
  try {
    const file = path.join(dir, 'rot.jsonl')
    const cfg = resolveConfig({ logFile: file, log: true, maxLogBytes: 50 })
    writeLogLine(cfg, { n: 1, pad: 'x'.repeat(60) })
    writeLogLine(cfg, { n: 2, pad: 'x'.repeat(60) })
    assert.ok(fs.existsSync(file))
    assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 1)
    assert.ok(fs.existsSync(`${file}.1`))
    assert.equal(JSON.parse(fs.readFileSync(`${file}.1`, 'utf8').trim()).n, 1)
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8').trim()).n, 2)

    writeLogLine(resolveConfig({ logFile: path.join(dir, 'never.jsonl'), log: false }), { n: 3 })
    assert.equal(fs.existsSync(path.join(dir, 'never.jsonl')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a tool failure nudges a light request from off to low through the waterfall', async () => {
  const dir = tempDir()
  try {
    const h = harness({ logFile: path.join(dir, 'tool.jsonl') })
    const messages = [
      { role: 'user', source: { kind: 'user' }, content: '帮我读取 /tmp/a.txt 这个文件的内容' },
      { role: 'assistant', content: 'ok' },
      { role: 'tool', toolCallId: 'c1', content: 'Error: ENOENT: no such file or directory' },
    ]
    const chunks = await collect(h.stream(baseOptions({ reasoningEffort: 'high', messages })))
    assert.deepEqual(chunks, [{ type: 'text', text: 'answer via low' }])
    assert.equal(h.calls.length, 1)
    const entry = readLog(path.join(dir, 'tool.jsonl'))[0]
    assert.equal(entry.effort, 'low')
    assert.equal(entry.action, 'override')
    assert.equal(entry.toolErrors, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('minEffort / maxEffort clamp routed decisions and are recorded in the log', async () => {
  const dir = tempDir()
  try {
    const minLog = path.join(dir, 'min.jsonl')
    const lifted = harness({ logFile: minLog, minEffort: 'low' })
    assert.deepEqual(await collect(lifted.stream(baseOptions())), [{ type: 'text', text: 'answer via low' }])
    assert.equal(lifted.calls.length, 1)
    const liftedEntry = readLog(minLog)[0]
    assert.equal(liftedEntry.effort, 'low')
    assert.equal(liftedEntry.action, 'override')
    assert.ok(liftedEntry.reasons.includes('clamp:min'))

    const maxLog = path.join(dir, 'max.jsonl')
    const capped = harness({ logFile: maxLog, maxEffort: 'low' })
    const messages = [{ role: 'user', source: { kind: 'user' }, content: '请证明根号 2 是无理数' }]
    assert.deepEqual(await collect(capped.stream(baseOptions({ messages }))), [{ type: 'text', text: 'answer via low' }])
    assert.equal(capped.calls.length, 1)
    const cappedEntry = readLog(maxLog)[0]
    assert.equal(cappedEntry.effort, 'low')
    assert.ok(cappedEntry.reasons.includes('clamp:max'), cappedEntry.reasons.join(','))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
