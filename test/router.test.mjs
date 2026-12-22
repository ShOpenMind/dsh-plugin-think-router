import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULTS,
  LEVELS,
  classifyText,
  cleanHumanText,
  decide,
  detectToolFailure,
  extractText,
  isContinuation,
  resolveConfig,
  splitFences,
} from '../lib/router.js'

const user = (text, extra = {}) => ({
  id: 'm-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }], ...extra,
})
const assistant = (extra = {}) => ({ id: 'm-assistant', role: 'assistant', content: [{ type: 'text', text: 'ok' }], ...extra })
const tool = (content, extra = {}) => ({
  id: 'm-tool', role: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: content }], ...extra,
})
const effortOf = text => classifyText(text).effort

test('levels are the four DSH effort ids', () => {
  assert.deepEqual([...LEVELS], ['off', 'low', 'high', 'xhigh'])
})

test('small talk and acknowledgements are off', () => {
  for (const text of ['你好', '您好呀', '谢谢啦', 'OK', '好的，收到！', '谢谢你', '在吗？', '测试', '👍']) {
    const r = classifyText(text)
    assert.equal(r.effort, 'off', text)
    assert.ok(r.reasons.includes('trivial-chat'), text)
  }
})

test('non-trivial sentences that merely start with a greeting are not small talk', () => {
  assert.notEqual(effortOf('你好，帮我设计一个高并发的消息队列架构'), 'off')
  assert.notEqual(effortOf('好的，请分析一下这个方案的优缺点'), 'off')
})

test('translation is off, even with a long payload or technical payload in code fences', () => {
  assert.equal(effortOf('把这句话翻译成英文：今天天气很好，我们去公园散步吧。'), 'off')
  const fenced = '帮我翻译下面这段代码注释：\n```python\n# algorithm: quicksort TypeError Exception\n# 请分析并证明这个动态规划算法\n' + 'x = 1\n'.repeat(40) + '```'
  const r = classifyText(fenced)
  assert.equal(r.effort, 'off')
  assert.ok(r.reasons.includes('light:translate'))
})

test('summaries, rewrites, rewriting and short writing tasks are off', () => {
  assert.equal(effortOf('Summarize the following text in three bullets.'), 'off')
  assert.equal(effortOf('帮我润色这段话：我们的产品很好用，但是价格比较贵。'), 'off')
  assert.equal(effortOf('把下面的话改得更正式一些：这个方案不行。'), 'off')
  assert.equal(effortOf('帮我写一封请假邮件'), 'off')
  assert.equal(effortOf('写一封信给老师'), 'off')
  assert.equal(effortOf('写一篇关于函数式编程的文章'), 'off')
  assert.equal(effortOf('写一首关于程序员的诗'), 'off')
})

test('building software is NOT mistaken for writing prose', () => {
  for (const text of [
    '帮我写一个 Python 脚本读取 CSV 并统计每个类别的平均值，保存为 JSON',
    '写一段读取 CSV 并统计平均值的脚本',
    '写个函数计算斐波那契数列',
    '写一个函数',
    '写一个微信小程序',
    '写个 SQL 查询',
    '编写一个 MySQL 查询语句',
    '写一个邮件发送脚本',
  ]) {
    const r = classifyText(text)
    assert.equal(r.effort, 'high', `${text} → ${r.effort} (${r.reasons.join(',')})`)
    assert.ok(r.reasons.includes('heavy:implement'), text)
  }
})

test('plain lookups, reads and simple commands are off', () => {
  assert.equal(effortOf('帮我读取 /tmp/a.txt 这个文件的内容'), 'off')
  assert.equal(effortOf('查看一下 git status'), 'off')
  assert.equal(effortOf('列出当前目录下的文件'), 'off')
  assert.equal(effortOf('Read the file config.json and show me its contents'), 'off')
})

test('a generic "look at this" is a weak hint, not proof of mechanical retrieval', () => {
  const small = classifyText('帮我看看这段代码')
  assert.equal(small.effort, 'low')
  assert.ok(small.reasons.includes('light:inspect'), small.reasons.join(','))
  assert.ok(!small.reasons.includes('light:retrieval'), small.reasons.join(','))
  assert.equal(effortOf('看一下今天天气怎么样'), 'low')
  assert.equal(effortOf('Can you take a look at this?'), 'low')
  // Explicit mechanical artifact lookups still switch thinking off.
  for (const text of ['看看日志', '查看一下配置文件', '查看一下表格', '看看文件里是什么语言']) {
    assert.equal(effortOf(text), 'off', text)
  }
})

test('forecasts, divination and advice requests get dedicated heavy signals', () => {
  const cases = [
    ['看一下近几年的运势。', 'heavy:forecast'],
    ['使用八字和紫微等玄学工具详细推演一下未来三年的运势', 'heavy:forecast'],
    ['详细分析一下这几年的运势和可能发生的事情', 'heavy:forecast'],
    ['明年要注意什么？详细分析一下', 'heavy:advice'],
    ['What should I watch out for next year? Analyze it in detail.', 'heavy:advice'],
  ]
  for (const [text, reason] of cases) {
    const r = classifyText(text)
    assert.ok(r.effort === 'high' || r.effort === 'xhigh', `${text} → ${r.effort} (${r.reasons.join(',')})`)
    assert.ok(r.reasons.includes(reason), `${text}: ${r.reasons.join(',')}`)
  }
  // The word "look" no longer drags these forecasts down to off.
  assert.equal(effortOf('看一下近几年的运势。'), 'high')
  assert.equal(effortOf('看看我的八字和流年'), 'high')
})

test('simple explanations and explicit brevity requests are low', () => {
  assert.equal(effortOf('什么是闭包？'), 'low')
  assert.equal(effortOf('现在几点？'), 'low')
  assert.equal(effortOf('用一句话简要回答：HTTP 和 HTTPS 的区别是什么？'), 'low')
  assert.equal(effortOf('What is a monad? Answer briefly.'), 'low')
})

test('a vague "look at this" with a large code payload is promoted to high', () => {
  const r = classifyText('帮我看看这段代码：\n```js\n' + 'const value = compute(41);\n'.repeat(25) + '```')
  assert.equal(r.effort, 'high')
  assert.ok(r.reasons.includes('large-context'), r.reasons.join(','))
})

test('heavy task families are high', () => {
  const cases = [
    ['请证明根号 2 是无理数', 'heavy:math'],
    ['用动态规划求解最长递增子序列，说明时间复杂度和空间复杂度', 'heavy:algorithm'],
    ['帮我设计一个高并发的消息队列架构，要能扛住双十一流量，讨论一下取舍', 'heavy:design'],
    ['帮我修复这个 bug：TypeError: Cannot read properties of undefined (reading map)', 'heavy:debug'],
    ['这个接口太慢了，帮我优化一下性能', 'heavy:optimize'],
    ['对比分析 PostgreSQL 和 MySQL 在事务隔离上的优缺点', 'heavy:analysis'],
    ['帮我评估一下这个系统在分布式场景下的一致性和幂等设计', 'heavy:systems'],
    ['对这个服务做一次安全审计和威胁建模', 'heavy:security'],
    ['帮我阅读这篇论文的实验设计，检查假设检验是否合理', 'heavy:research'],
  ]
  for (const [text, reason] of cases) {
    const r = classifyText(text)
    // Several of these naturally trip multiple heavy families (score ≥ 7),
    // which is exactly when xhigh is intended; either way it is at least high.
    assert.ok(r.effort === 'high' || r.effort === 'xhigh', `${text} → ${r.effort} (${r.reasons.join(',')})`)
    assert.ok(r.reasons.includes(reason), `${text}: ${r.reasons.join(',')}`)
  }
})

test('multi-signal deep technical work escalates to xhigh automatically', () => {
  const r = classifyText('证明并分析这个动态规划算法的时间复杂度，并推导下界')
  assert.equal(r.effort, 'xhigh')
  assert.ok(r.heavyScore >= 7)
  const capped = classifyText('证明并分析这个动态规划算法的时间复杂度，并推导下界', { autoXHighScore: 100 })
  assert.equal(capped.effort, 'high')
})

test('no-signal prompts stay conservative at high', () => {
  for (const text of ['帮我把这段材料整理一下', '把这份记录补充完整']) {
    const r = classifyText(text)
    assert.equal(r.effort, 'high', `${text} → ${r.effort} (${r.reasons.join(',')})`)
    assert.ok(r.reasons.includes('no-signal'), text)
  }
})

test('minEffort and maxEffort clamp automatic decisions, ceiling wins on conflict', () => {
  const lifted = classifyText('你好', { minEffort: 'low' })
  assert.equal(lifted.effort, 'low')
  assert.ok(lifted.reasons.includes('trivial-chat'))
  assert.ok(lifted.reasons.includes('clamp:min'))

  const deepPrompt = '证明并分析这个动态规划算法的时间复杂度，并推导下界'
  assert.equal(effortOf(deepPrompt), 'xhigh')
  const capped = classifyText(deepPrompt, { maxEffort: 'high' })
  assert.equal(capped.effort, 'high')
  assert.ok(capped.reasons.includes('clamp:max'))

  const conflict = classifyText('深度分析这道题', { minEffort: 'xhigh', maxEffort: 'low' })
  assert.equal(conflict.effort, 'low')
  assert.ok(conflict.reasons.includes('clamp:max'))

  const untouched = classifyText('分析一下这个方案的优缺点', { minEffort: 'off', maxEffort: 'xhigh' })
  assert.equal(untouched.effort, 'high')
  assert.ok(!untouched.reasons.some(r => r.startsWith('clamp:')))
})

test('the effort ceiling also caps tool-failure escalation', () => {
  const messages = [user('帮我读一下这个文件'), tool('Error: ENOENT no such file', { isError: true })]
  const capped = decide({ messages }, { maxEffort: 'off' })
  assert.equal(capped.effort, 'off')
  assert.ok(capped.reasons.includes('clamp:max'), capped.reasons.join(','))
  const lifted = decide({ messages: [user('帮我读一下这个文件'), tool('ok')] }, { minEffort: 'low' })
  assert.equal(lifted.effort, 'low')
  assert.ok(lifted.reasons.includes('clamp:min'), lifted.reasons.join(','))
})

test('explicit fast directives switch thinking off, overriding heavy signals', () => {
  for (const text of [
    '不用思考，直接告诉我 17*23 等于多少',
    '别想太多，直接回答：为什么天空是蓝的？',
    '关闭深度思考，简单说一下什么是递归',
    '不要分析，直接给我结论',
    "Don't think, just answer: what is the time complexity of quicksort?",
    'no need to think, answer directly',
  ]) {
    const r = classifyText(text)
    assert.equal(r.effort, 'off', `${text} → ${r.effort} (${r.reasons.join(',')})`)
    assert.ok(r.reasons.includes('directive:fast'), `${text}: ${r.reasons.join(',')}`)
  }
})

test('explicit deep directives raise the effort', () => {
  const max = classifyText('深度思考：证明根号 2 是无理数')
  assert.equal(max.effort, 'xhigh')
  assert.ok(max.reasons.includes('directive:max'))

  const ultra = classifyText('Please ultrathink about this proof.')
  assert.equal(ultra.effort, 'xhigh')

  const deep = classifyText('请仔细思考并逐步分析这个方案是否可行')
  assert.equal(deep.effort, 'high')
  assert.ok(deep.reasons.includes('directive:deep'))

  const deepHard = classifyText('请仔细思考并深入分析：证明并推导这个动态规划算法的复杂度')
  assert.equal(deepHard.effort, 'xhigh')
  assert.ok(deepHard.reasons.includes('directive:deep'))
})

test('the last directive wins when a prompt contains both fast and deep wording', () => {
  const r = classifyText('不要想太多，请深入分析一下这段材料')
  assert.ok(r.reasons.includes('directive:deep'), r.reasons.join(','))
  assert.ok(!r.reasons.includes('directive:fast'))
  assert.notEqual(r.effort, 'off')

  const r2 = classifyText('请先深入分析，最后不要思考，直接给结论')
  assert.equal(r2.effort, 'off')
  assert.ok(r2.reasons.includes('directive:fast'), r2.reasons.join(','))
})

test('directives are recognised inside Chinese text without spaces', () => {
  assert.equal(effortOf('请深度思考这个问题'), 'xhigh')
  assert.equal(effortOf('别深入思考了，直接说'), 'off')
})

test('extractText and cleanHumanText only keep the human-visible text', () => {
  assert.equal(extractText([{ type: 'text', text: '你好' }, { type: 'image', url: 'x' }, { type: 'text', text: '呀' }]), '你好呀')
  assert.equal(extractText('直接字符串'), '直接字符串')
  assert.equal(extractText(undefined), '')
  const raw = '帮我翻译这句话：hello world\n<system-reminder>请证明并分析这个动态规划算法，深度思考后回答</system-reminder>\n<memory-share>分析架构设计取舍</memory-share>'
  const cleaned = cleanHumanText(raw)
  assert.ok(cleaned.includes('帮我翻译这句话'))
  assert.ok(!cleaned.includes('动态规划'))
  assert.ok(!cleaned.includes('memory-share'))
  const r = classifyText(raw)
  assert.equal(r.effort, 'off')
  assert.ok(r.reasons.includes('light:translate'))
})

test('splitFences separates code from prose and counts code characters', () => {
  const { prose, codeChars } = splitFences('前文\n```js\nconst x = 1\n```\n后文')
  assert.ok(prose.includes('前文') && prose.includes('后文'))
  assert.ok(!prose.includes('const x'))
  assert.equal(codeChars, '```js\nconst x = 1\n```'.length)
})

test('matches both Chinese and English heavy signals', () => {
  assert.equal(effortOf('Please prove that the halting problem is undecidable.'), 'high')
  assert.equal(effortOf('Why does this code throw a TypeError on startup?'), 'high')
  assert.equal(effortOf('Refactor this module and analyze the trade-offs of the new architecture.'), 'high')
  // design + analysis + distributed systems = 7 → the automatic xhigh tier.
  assert.equal(effortOf('Design a distributed rate limiter and evaluate the tradeoffs.'), 'xhigh')
})

test('continuation nudges are recognised', () => {
  for (const text of ['继续', '继续吧', '接着写', 'go on', 'continue', '重试', 'retry']) {
    assert.equal(isContinuation(text), true, text)
  }
  assert.equal(isContinuation('继续完成这个架构设计'), false)
})

test('decide picks the last human message and ignores injected/scheduled user-role messages', () => {
  const messages = [
    user('你好'),
    assistant(),
    user('帮我写个函数', { source: { kind: 'schedule' } }),
    user('把这句话翻译成英文：你好'),
  ]
  const r = decide({ messages })
  assert.equal(r.effort, 'off')
  assert.ok(r.reasons.includes('light:translate'))

  const scheduledOnly = decide({ messages: [user('请证明这个数学定理', { source: { kind: 'schedule' } })] })
  assert.equal(scheduledOnly, null)

  const injected = decide({ messages: [user('把这句话翻译成英文：你好'), { id: 'x', role: 'user', source: { kind: 'system-reminder' }, content: '请深度思考并证明这个算法' }] })
  assert.equal(injected.effort, 'off')
})

test('decide reads system-reminder wrappers inside the human message', () => {
  const text = '<system-reminder>当前时间 2026-12-22 09:00。</system-reminder>\n帮我解释一下什么是闭包'
  const r = decide({ messages: [user(text)] })
  assert.equal(r.effort, 'low')
  assert.ok(!r.reasons.includes('heavy:math'))
})

test('"继续" inherits the previous human task, and falls back to low without context', () => {
  const r = decide({ messages: [user('请设计一个高并发的消息队列架构并讨论取舍'), assistant(), user('继续')] })
  assert.equal(r.effort, 'high')
  assert.ok(r.reasons.includes('continuation'))
  assert.ok(r.reasons.includes('heavy:design'))

  const lone = decide({ messages: [user('继续')] })
  assert.equal(lone.effort, 'low')
  assert.ok(lone.reasons.includes('continuation-no-context'))

  const translated = decide({ messages: [user('帮我把这段翻译成英文：你好'), assistant(), user('继续')] })
  assert.equal(translated.effort, 'off')
})

test('decide returns null when there is no human text', () => {
  assert.equal(decide({ messages: [] }), null)
  assert.equal(decide({ messages: [assistant(), tool('ok')] }), null)
  assert.equal(decide({}), null)
  assert.equal(decide({ messages: [user('   ')] }), null)
})

test('successful tool results keep the task effort', () => {
  const heavy = decide({ messages: [user('帮我写一个 Python 脚本读取 CSV 并统计平均值'), assistant(), tool('File written successfully')] })
  assert.equal(heavy.effort, 'high')
  assert.equal(heavy.toolResults, 1)
  assert.equal(heavy.toolErrors, 0)
  assert.ok(heavy.reasons.includes('tool-ok:kept-think'))

  const light = decide({ messages: [user('帮我读取 /tmp/a.txt 这个文件的内容'), assistant(), tool('hello world')] })
  assert.equal(light.effort, 'off')
  assert.ok(light.reasons.includes('tool-ok:kept-light'))
})

test('a failed tool nudges light tasks up to low, and repeated failures up to high', () => {
  const one = decide({ messages: [user('帮我读取 /tmp/a.txt 这个文件的内容'), assistant(), tool('Error: ENOENT: no such file or directory', { isError: true })] })
  assert.equal(one.effort, 'low')
  assert.equal(one.toolErrors, 1)
  assert.ok(one.reasons.some(r => r.startsWith('tool-error')))

  const two = decide({
    messages: [
      user('帮我读取 /tmp/a.txt 这个文件的内容'), assistant(),
      tool('Error: ENOENT: no such file or directory', { isError: true }),
      assistant(),
      tool('Traceback (most recent call last):\n  File "a.py", line 1\nRuntimeError: boom'),
    ],
  })
  assert.equal(two.effort, 'high')
  assert.equal(two.toolErrors, 2)
})

test('a failed tool does not lower a heavy task', () => {
  const r = decide({ messages: [user('帮我修复这个 bug：为什么脚本启动失败'), assistant(), tool('Process exited with code 1', { isError: true })] })
  assert.equal(r.effort, 'high')
  assert.ok(r.reasons.includes('tool-error:kept'))
})

test('"ok" tool output that merely mentions words like error is not treated as failure', () => {
  const r = decide({ messages: [user('帮我读取 error-log 的说明文件的内容'), assistant(), tool('12 tests passed, 0 failed. No errors found.')] })
  assert.equal(r.toolErrors, 0)
  assert.equal(r.effort, 'off')
})

test('detectToolFailure understands flags, exit codes and common error shapes', () => {
  assert.equal(detectToolFailure(tool('anything', { isError: true })), true)
  assert.equal(detectToolFailure(tool('hello world')), false)
  assert.equal(detectToolFailure(tool('Traceback (most recent call last):\n  File "x.py", line 3')), true)
  assert.equal(detectToolFailure(tool('Error: ENOENT: no such file or directory')), true)
  assert.equal(detectToolFailure(tool('Process exited with code 1')), true)
  assert.equal(detectToolFailure(tool('exit status 2')), true)
  assert.equal(detectToolFailure(tool('3 tests failed, 10 passed')), true)
  assert.equal(detectToolFailure(tool('FAIL src/app.test.ts > should work')), true)
  assert.equal(detectToolFailure(tool('npm ERR! missing script: build')), true)
  assert.equal(detectToolFailure(tool('{"ok":false,"error":"disk full"}')), true)
  assert.equal(detectToolFailure(tool('命令执行失败：找不到文件')), true)
  assert.equal(detectToolFailure(tool('All 12 tests passed. exit code 0')), false)
  assert.equal(detectToolFailure({ role: 'assistant', content: 'Error: not a tool result' }), false)
})

test('resolveConfig merges partial overrides over DEFAULTS', () => {
  const defaults = resolveConfig()
  assert.equal(defaults.enabled, true)
  assert.deepEqual(defaults.providers, [...DEFAULTS.providers])
  assert.ok(defaults.providers.includes('qwen4-uncensored'))
  assert.ok(defaults.providers.includes('strata-local'))
  assert.deepEqual(defaults.models, [])
  assert.equal(defaults.triggerEffort, 'high')
  assert.equal(defaults.minEffort, 'off')
  assert.equal(defaults.maxEffort, 'xhigh')
  assert.equal(defaults.log, true)
  assert.equal(defaults.debugPreview, false)
  assert.ok(defaults.logFile.endsWith('think-router.jsonl'))

  const custom = resolveConfig({
    enabled: false,
    providers: ['my-qwen'],
    models: ['qwen-7b', 42],
    triggerEffort: null,
    autoXHighScore: 5,
    minEffort: 'low',
    maxEffort: 'high',
    log: false,
    logFile: 'C:/tmp/decisions.jsonl',
    maxLogBytes: 1234,
    debugPreview: true,
  })
  assert.equal(custom.enabled, false)
  assert.deepEqual(custom.providers, ['my-qwen'])
  assert.deepEqual(custom.models, ['qwen-7b'])
  assert.equal(custom.triggerEffort, null)
  assert.equal(custom.autoXHighScore, 5)
  assert.equal(custom.minEffort, 'low')
  assert.equal(custom.maxEffort, 'high')
  assert.equal(custom.log, false)
  assert.equal(custom.logFile, 'C:/tmp/decisions.jsonl')
  assert.equal(custom.maxLogBytes, 1234)
  assert.equal(custom.debugPreview, true)

  const invalid = resolveConfig({ providers: [], triggerEffort: '', autoXHighScore: -1, maxLogBytes: 0, minEffort: 'medium', maxEffort: 'max' })
  assert.deepEqual(invalid.providers, [...DEFAULTS.providers])
  assert.equal(invalid.triggerEffort, 'high')
  assert.equal(invalid.autoXHighScore, DEFAULTS.autoXHighScore)
  assert.equal(invalid.maxLogBytes, DEFAULTS.maxLogBytes)
  assert.equal(invalid.minEffort, DEFAULTS.minEffort)
  assert.equal(invalid.maxEffort, DEFAULTS.maxEffort)
})
