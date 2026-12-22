import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const BIN = fileURLToPath(new URL('../bin/think-router.mjs', import.meta.url))
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

function run(args, options = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    ...(options.input === undefined ? {} : { input: options.input }),
  })
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'think-router-cli-'))
}

test('CLI explain --json reports the chosen effort and decisive reasons', () => {
  const r = run(['explain', '--json', '看一下近几年的运势。'])
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.effort, 'high')
  assert.ok(out.reasons.includes('heavy:forecast'), out.reasons.join(','))
  assert.ok(out.heavyHits.some(hit => hit.id === 'forecast'))
})

test('CLI explain prints a readable explanation and can read stdin', () => {
  const r = run(['explain', '帮我看看这段代码有什么问题'])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /档位: high/)
  assert.match(r.stdout, /heavy:debug/)
  assert.match(r.stdout, /light:inspect/)

  const piped = run(['explain', '--json'], { input: '帮我看看这段代码有什么问题\n' })
  assert.equal(piped.status, 0, piped.stderr)
  assert.equal(JSON.parse(piped.stdout).effort, 'high')
})

test('CLI explain honors min/max effort overrides for what-if analysis', () => {
  const capped = run(['explain', '--json', '--max-effort', 'high', '证明并分析这个动态规划算法的时间复杂度，并推导下界'])
  assert.equal(capped.status, 0, capped.stderr)
  const cappedOut = JSON.parse(capped.stdout)
  assert.equal(cappedOut.effort, 'high')
  assert.ok(cappedOut.reasons.includes('clamp:max'))

  const lifted = run(['explain', '--json', '--min-effort=low', '你好'])
  assert.equal(lifted.status, 0, lifted.stderr)
  const liftedOut = JSON.parse(lifted.stdout)
  assert.equal(liftedOut.effort, 'low')
  assert.ok(liftedOut.reasons.includes('clamp:min'))

  const invalid = run(['explain', '--min-effort', 'medium', '你好'])
  assert.equal(invalid.status, 2)
  assert.match(invalid.stderr, /只能是/)
})

test('CLI stats aggregates decisions, ignores malformed lines, and supports --json', () => {
  const dir = tempDir()
  try {
    const file = path.join(dir, 'decisions.jsonl')
    const lines = [
      JSON.stringify({ ts: '2026-12-22T03:00:00.000Z', sessionId: 's1', effort: 'off', action: 'override', reasons: ['light:retrieval'], toolErrors: 0 }),
      JSON.stringify({ ts: '2026-12-22T03:10:00.000Z', sessionId: 's1', effort: 'high', action: 'keep', reasons: ['heavy:analysis', 'heavy:quality'], toolErrors: 0 }),
      'not json at all',
      JSON.stringify({ ts: '2026-12-22T04:00:00.000Z', sessionId: 's2', effort: 'high', action: 'override', reasons: ['heavy:analysis', 'clamp:max'], toolErrors: 1 }),
      '',
    ]
    fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')

    const json = run(['stats', '--log', file, '--json'])
    assert.equal(json.status, 0, json.stderr)
    const out = JSON.parse(json.stdout)
    assert.equal(out.exists, true)
    assert.equal(out.logFile, file)
    assert.equal(out.total, 3)
    assert.equal(out.sessions, 2)
    assert.deepEqual(out.byEffort, { off: 1, low: 0, high: 2, xhigh: 0 })
    assert.deepEqual(out.byAction, { override: 2, keep: 1 })
    assert.equal(Math.round(out.overrideRate * 1000) / 1000, 0.667)
    assert.equal(out.toolErrors, 1)
    assert.equal(out.malformed, 1)
    assert.deepEqual(out.topReasons[0], { reason: 'heavy:analysis', count: 2 })
    assert.equal(out.firstTs, '2026-12-22T03:00:00.000Z')
    assert.equal(out.lastTs, '2026-12-22T04:00:00.000Z')

    const text = run(['stats', '--log', file])
    assert.equal(text.status, 0, text.stderr)
    assert.match(text.stdout, /总请求: 3/)
    assert.match(text.stdout, /会话: 2/)
    assert.match(text.stdout, /override 2 \(66\.7%\)/)
    assert.match(text.stdout, /heavy:analysis/)
    assert.match(text.stdout, /另有 1 行无法解析/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI stats handles a missing log file gracefully', () => {
  const dir = tempDir()
  try {
    const missing = path.join(dir, 'never.jsonl')
    const json = run(['stats', '--log', missing, '--json'])
    assert.equal(json.status, 0, json.stderr)
    const out = JSON.parse(json.stdout)
    assert.equal(out.exists, false)
    assert.equal(out.total, 0)
    assert.equal(out.overrideRate, 0)
    assert.deepEqual(out.topReasons, [])

    const text = run(['stats', '--log', missing])
    assert.equal(text.status, 0, text.stderr)
    assert.match(text.stdout, /还没有决策记录/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI exposes help, version and a helpful error for unknown commands', () => {
  const help = run(['--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /用法:/)
  assert.match(help.stdout, /think-router explain/)
  assert.match(help.stdout, /think-router stats/)

  const version = run(['--version'])
  assert.equal(version.status, 0)
  assert.equal(version.stdout.trim(), pkg.version)

  const unknown = run(['frobnicate'])
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /未知命令/)
})
