#!/usr/bin/env node
/**
 * dsh-plugin-think-router CLI — zero dependencies.
 *
 *   think-router explain <text...>      为什么这句话会被分到某个思考档位
 *   think-router stats [--log <file>]   聚合决策日志（接管率、档位分布、原因排行）
 *   think-router --version | --help
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { LEVELS, classifyText, resolveConfig } from '../lib/router.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8'))

const EFFORT_LABELS = {
  off: 'off（不思考）',
  low: 'low（轻想）',
  high: 'high（深想）',
  xhigh: 'xhigh（最深）',
}

const HELP = `dsh-plugin-think-router ${PACKAGE.version} — 本地千问思考路由器

用法:
  think-router explain [选项] <文本...>   离线预览一句话会被分到哪个思考档位
  think-router stats [--log <文件>]       聚合决策日志（默认 ~/.dsh/think-router.jsonl）

explain 选项:
  --json                    输出完整 JSON 结果
  --min-effort <档位>       模拟配置的最低档位 (off | low | high | xhigh)
  --max-effort <档位>       模拟配置的最高档位 (off | low | high | xhigh)
  --auto-xhigh-score <数字> 模拟自动升到 xhigh 的分数阈值（越小越容易 xhigh）
  文本也可以从标准输入传入，例如: echo "看一下近几年的运势。" | think-router explain

stats 选项:
  --log <文件>              指定日志文件（覆盖 DSH_THINK_ROUTER_LOG / 默认路径）
  --json                    输出完整 JSON 统计

其他:
  -h, --help                显示本帮助
  -V, --version             显示版本号

注意: explain 只运行路由器规则，不会调用模型；实际请求仍受 profile 配置影响。
`

class CliError extends Error {}

function parseArgs(args) {
  const positional = []
  const opts = {}
  let json = false
  const valueFlags = {
    '--log': 'log',
    '--min-effort': 'minEffort',
    '--max-effort': 'maxEffort',
    '--auto-xhigh-score': 'autoXhighScore',
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') {
      positional.push(...args.slice(i + 1))
      break
    }
    if (arg === '--json') { json = true; continue }
    const eq = arg.indexOf('=')
    const flag = eq > 0 ? arg.slice(0, eq) : arg
    if (Object.hasOwn(valueFlags, flag)) {
      let value
      if (eq > 0) value = arg.slice(eq + 1)
      else {
        value = args[++i]
        if (value === undefined) throw new CliError(`选项 ${flag} 需要一个值`)
      }
      if (value.length === 0) throw new CliError(`选项 ${flag} 需要一个非空值`)
      opts[valueFlags[flag]] = value
      continue
    }
    if (arg.startsWith('-') && arg !== '-') {
      if (positional.length === 0) throw new CliError(`未知选项: ${arg}`)
      positional.push(arg)
      continue
    }
    positional.push(arg)
  }
  return { positional, opts, json }
}

function explainConfig(opts) {
  const config = {}
  for (const key of ['minEffort', 'maxEffort']) {
    if (opts[key] === undefined) continue
    if (!LEVELS.includes(opts[key])) {
      throw new CliError(`--${key === 'minEffort' ? 'min-effort' : 'max-effort'} 只能是 ${LEVELS.join(' / ')}`)
    }
    config[key] = opts[key]
  }
  if (opts.autoXhighScore !== undefined) {
    const score = Number(opts.autoXhighScore)
    if (!Number.isFinite(score) || score <= 0) throw new CliError('--auto-xhigh-score 需要一个正数')
    config.autoXHighScore = score
  }
  return config
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  return Buffer.concat(chunks).toString('utf8')
}

function formatHit(hit) {
  return `${hit.id}(+${hit.weight}${hit.strong === true ? ',强' : ''})`
}

function formatEffortHint(result, autoXHighScore) {
  const matched = [...result.heavyHits, ...result.lightHits].map(h => h.match).filter(Boolean)
  const reasons = result.reasons
  const lines = [`档位: ${EFFORT_LABELS[result.effort] ?? result.effort}`]
  lines.push(`得分: 重信号 ${result.heavyScore} / 轻信号 ${result.lightScore}（自动升 xhigh 阈值 ${autoXHighScore}，可通过配置 autoXHighScore 调整）`)
  lines.push(`原因: ${reasons.join(', ')}`)
  lines.push(`重信号: ${result.heavyHits.length > 0 ? result.heavyHits.map(formatHit).join(', ') : '（无）'}`)
  lines.push(`轻信号: ${result.lightHits.length > 0 ? result.lightHits.map(formatHit).join(', ') : '（无）'}`)
  if (matched.length > 0) lines.push(`命中词: ${matched.join('、')}`)
  if (result.reasons.includes('no-signal')) lines.push('说明: 没有识别到规律，按保守策略给 high（宁可多想，不要想少了）。')
  if (result.reasons.includes('trivial-chat')) lines.push('说明: 寒暄/确认类短句，不需要思考。')
  if (result.reasons.some(r => r.startsWith('directive:'))) lines.push('说明: 句子里有显式档位指令（如“别思考”“深度思考”），优先级高于信号打分。')
  return lines.join('\n')
}

async function commandExplain(args) {
  const { positional, opts, json } = parseArgs(args)
  const config = explainConfig(opts)
  let text = positional.join(' ').trim()
  if (!text) {
    if (process.stdin.isTTY) throw new CliError('请提供要分析的文本，例如: think-router explain "看一下近几年的运势。"')
    text = (await readStdin()).trim()
    if (!text) throw new CliError('标准输入为空')
  }
  const result = classifyText(text, config)
  if (!result) throw new CliError('没有可分析的文本')
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } else {
    process.stdout.write(`${formatEffortHint(result, config.autoXHighScore ?? resolveConfig().autoXHighScore)}\n`)
  }
}

/** Parse a decisions JSONL file, tolerating a torn line or a manual edit. */
export function parseLogText(text) {
  const entries = []
  let malformed = 0
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line)
      if (value && typeof value === 'object' && typeof value.effort === 'string') entries.push(value)
      else malformed += 1
    } catch {
      malformed += 1
    }
  }
  return { entries, malformed }
}

/** Aggregate decisions written by writeLogLine(). Pure and deterministic. */
export function summarizeEntries(entries, malformed = 0) {
  const byEffort = Object.fromEntries(LEVELS.map(level => [level, 0]))
  const byAction = { override: 0, keep: 0 }
  const reasonCounts = new Map()
  const sessions = new Set()
  let overrides = 0
  let toolErrors = 0
  let firstTs = null
  let lastTs = null

  for (const entry of entries) {
    if (typeof entry.effort === 'string' && Object.hasOwn(byEffort, entry.effort)) byEffort[entry.effort] += 1
    const action = entry.action === 'override' ? 'override' : 'keep'
    byAction[action] += 1
    if (action === 'override') overrides += 1
    if (Array.isArray(entry.reasons)) {
      for (const reason of entry.reasons) {
        if (typeof reason !== 'string' || !reason) continue
        reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1)
      }
    }
    if (typeof entry.sessionId === 'string' && entry.sessionId) sessions.add(entry.sessionId)
    if (Number.isFinite(entry.toolErrors)) toolErrors += entry.toolErrors
    if (typeof entry.ts === 'string') {
      const time = Date.parse(entry.ts)
      if (Number.isFinite(time)) {
        if (firstTs === null || time < Date.parse(firstTs)) firstTs = entry.ts
        if (lastTs === null || time > Date.parse(lastTs)) lastTs = entry.ts
      }
    }
  }

  const total = entries.length
  const topReasons = [...reasonCounts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason))
  return {
    total,
    sessions: sessions.size,
    byEffort,
    byAction,
    overrideRate: total === 0 ? 0 : overrides / total,
    toolErrors,
    topReasons,
    firstTs,
    lastTs,
    malformed,
  }
}

function formatLocalTime(iso) {
  if (!iso) return '—'
  const date = new Date(iso)
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : iso
}

function formatStats(stats, logFile, exists) {
  const lines = []
  lines.push(`决策日志: ${logFile}`)
  if (!exists) {
    lines.push('还没有决策记录。插件运行并处理本地千问请求后会自动写入这里。')
    return lines.join('\n')
  }
  if (stats.total === 0) {
    lines.push('日志为空，还没有可统计的决策。')
    if (stats.malformed > 0) lines.push(`另有 ${stats.malformed} 行无法解析，已忽略。`)
    return lines.join('\n')
  }
  lines.push(`总请求: ${stats.total}   会话: ${stats.sessions}   时间: ${formatLocalTime(stats.firstTs)} ~ ${formatLocalTime(stats.lastTs)}`)
  lines.push(`档位分布: ${LEVELS.map(level => `${level} ${stats.byEffort[level]} (${Math.round(stats.byEffort[level] / stats.total * 1000) / 10}%)`).join(' | ')}`)
  const rate = Math.round(stats.overrideRate * 1000) / 10
  lines.push(`接管情况: override ${stats.byAction.override} (${rate}%) | keep ${stats.byAction.keep} (${Math.round((1 - stats.overrideRate) * 1000) / 10}%)`)
  if (stats.toolErrors > 0) lines.push(`工具失败次数: ${stats.toolErrors}`)
  lines.push('常见原因:')
  for (const { reason, count } of stats.topReasons.slice(0, 12)) lines.push(`  ${String(count).padStart(4)}  ${reason}`)
  if (stats.malformed > 0) lines.push(`另有 ${stats.malformed} 行无法解析，已忽略。`)
  return lines.join('\n')
}

function commandStats(args) {
  const { positional, opts, json } = parseArgs(args)
  if (positional.length > 0) throw new CliError(`stats 不接受位置参数: ${positional.join(' ')}`)
  if (opts.minEffort !== undefined || opts.maxEffort !== undefined || opts.autoXhighScore !== undefined) {
    throw new CliError('stats 只支持 --log 和 --json 选项')
  }
  const logFile = opts.log ?? resolveConfig().logFile
  let text = ''
  let exists = true
  try {
    text = fs.readFileSync(logFile, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') exists = false
    else throw new CliError(`读取日志失败: ${error instanceof Error ? error.message : String(error)}`)
  }
  const { entries, malformed } = exists ? parseLogText(text) : { entries: [], malformed: 0 }
  const stats = summarizeEntries(entries, malformed)
  if (json) {
    process.stdout.write(`${JSON.stringify({ logFile, exists, ...stats }, null, 2)}\n`)
  } else {
    process.stdout.write(`${formatStats(stats, logFile, exists)}\n`)
  }
}

async function main(argv) {
  const [command, ...rest] = argv
  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(HELP)
    return
  }
  if (command === '--version' || command === '-V' || command === 'version') {
    process.stdout.write(`${PACKAGE.version}\n`)
    return
  }
  if (command === 'explain') return commandExplain(rest)
  if (command === 'stats') return commandStats(rest)
  throw new CliError(`未知命令: ${command}\n运行 think-router --help 查看用法。`)
}

function invokedDirectly() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return path.resolve(entry) === fileURLToPath(import.meta.url)
  }
}

if (invokedDirectly()) {
  main(process.argv.slice(2)).catch((error) => {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`think-router: ${message}\n`)
    process.exitCode = error instanceof CliError ? 2 : 1
  })
}
