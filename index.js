/**
 * dsh-plugin-think-router — host-only DeepSeek Harness plugin.
 *
 * Sits on the `llm/stream` waterfall and gives the local Qwen models a
 * per-request reasoning effort:
 *   simple lookup / small talk / translation  → off   (no thinking)
 *   light Q&A / definitions                   → low   (brief thinking)
 *   normal technical work                     → high  (big think)
 *   explicitly deep or multi-signal hard work → xhigh (deepest)
 *
 * Manual effort selection (any value other than `triggerEffort`, or
 * `triggerEffort: null` in config) is always respected.
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULTS,
  LEVELS,
  decide,
  resolveConfig,
} from './lib/router.js'

export const name = 'think-router'
export const inject = ['llm']

export { DEFAULTS, LEVELS }

function describe(error) {
  if (error instanceof Error) return error.stack || `${error.name}: ${error.message}`
  return String(error)
}

function loggerOf(ctx) {
  if (typeof ctx.logger === 'function') {
    try { return ctx.logger('think-router') } catch { /* fall through */ }
  }
  return {
    info: (...args) => console.log('[think-router]', ...args),
    warn: (...args) => console.warn('[think-router]', ...args),
  }
}

/**
 * Append one JSON line to the decision log. Never throws.
 * @param {ReturnType<typeof resolveConfig>} cfg
 * @param {object} entry
 */
export function writeLogLine(cfg, entry) {
  if (!cfg.log) return
  try {
    const file = cfg.logFile
    fs.mkdirSync(path.dirname(file), { recursive: true })
    try {
      const stat = fs.statSync(file)
      if (stat.size >= cfg.maxLogBytes) fs.renameSync(file, `${file}.1`)
    } catch { /* log does not exist yet */ }
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8')
  } catch { /* logging must never affect model calls */ }
}

/**
 * Plugin entry point (Cordis).
 * @param {import('cordis').Context} ctx
 * @param {Partial<typeof DEFAULTS>} [config]
 */
export function apply(ctx, config = {}) {
  const cfg = resolveConfig(config)
  if (!cfg.enabled) return
  const log = loggerOf(ctx)
  const routing = new WeakSet()

  /**
   * @param {import('dsh-llm').GenerateOptions} options
   * @param {() => AsyncIterable<import('dsh-llm').StreamChunk>} next
   */
  const route = (options, next) => {
    // Re-dispatched requests pass straight through; we also never throw into
    // the nested waterfall call below.
    if (!options || routing.has(options)) return next()
    try {
      if (!cfg.providers.includes(options.provider)) return next()
      if (cfg.models.length > 0 && !cfg.models.includes(options.model)) return next()
      if (options.purpose !== undefined) return next()

      const requested = options.reasoningEffort
      if (cfg.triggerEffort !== null && requested !== undefined && requested !== cfg.triggerEffort) return next()

      const decision = decide(options, cfg)
      if (!decision) return next()

      const finalEffort = decision.effort
      const changed = finalEffort !== requested

      const logEntry = () => writeLogLine(cfg, {
        ts: new Date().toISOString(),
        provider: options.provider,
        model: options.model,
        sessionId: options.sessionId,
        requested: requested ?? null,
        effort: finalEffort,
        action: changed ? 'override' : 'keep',
        ...decision,
        preview: cfg.debugPreview ? decision.preview : undefined,
      })

      if (!changed) {
        logEntry()
        return next()
      }

      const rerouted = { ...options, reasoningEffort: finalEffort }
      routing.add(rerouted)
      let inner
      try {
        inner = ctx.llm.stream(rerouted)
      } catch (error) {
        routing.delete(rerouted)
        throw error
      }
      logEntry()
      return (async function* passThrough() {
        try {
          yield* inner
        } finally {
          routing.delete(rerouted)
        }
      })()
    } catch (error) {
      log.warn(`think-router fallback to untouched request: ${describe(error)}`)
      return next()
    }
  }

  ctx.on('llm/stream', route)
}
