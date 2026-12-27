# 思考路由器 · 设计细节

## 要解决的问题

本地千问（Qwen4-35B-A3B，Strata 推理服务）在 DSH 里的 provider 默认 `reasoning: high`，也就是每一次调用都带着「深度思考」的模板指令。写一句「你好」、翻译一句英文、列一下目录，都要等它把思考链生成完；而真正难的问题，有时又值得从 `high` 再升一档到 `xhigh`。

在 DSH 里换档的正式入口是 `GenerateOptions.reasoningEffort`：pi-ai 的 `qwen4_dialect` 会把它换成聊天模板的 `reasoning_effort`（`off` 时则传 `enable_thinking: false`）。用户当然可以每次在界面上手动选，但切来切去麻烦、也会忘。

**思考路由器**就是一个只跑在宿主端的 DSH 插件：挂在 LLM 请求瀑布上，每次请求读一遍 `options.messages`，用纯规则判断这次该用哪一档，再把这个请求用更合适的 `reasoningEffort` 重新发出去。

- 零运行时依赖（仅 `node:fs`、`node:path`）。
- 不修改模型、不调用网络、不改 Strata 配置。
- 纯函数判定引擎与 Cordis 接入分离，两边都有测试。

## 请求是怎么被改写的

`index.js` 导出 `name = 'think-router'`、`inject = ['llm']`，在 `apply(ctx, config)` 里注册：

```js
ctx.on('llm/stream', route)
```

`route(options, next)` 收到的 `options` 是 DSH 循环构造并**冻结**的请求对象，监听器只读它。因此路由不去改原对象，而是：

1. 快速放行：非目标 provider、不在 `models` 白名单、`purpose !== undefined`、手动档位与 `triggerEffort` 不同 → `return next()`。
2. 调 `decide(options, cfg)` 得到 `{ effort, reasons, heavyScore, … }`；`null` 表示没有真人文本，放行。
3. 若 `effort === options.reasoningEffort`：写一条 `action: 'keep'` 日志（若开日志），`return next()`。
4. 否则构造浅拷贝 `rerouted = { ...options, reasoningEffort: effort }`，加入本插件实例的 `WeakSet` `routing`，然后调用 `ctx.llm.stream(rerouted)`。这是重新进入同一个 `llm/stream` 瀑布：再次进到 `route` 时 `routing.has(options)` 为真 → `next()`，交给后续监听器与真正的模型适配器。`WeakSet` 用对象身份去重，**不会递归循环**，也不会污染其它请求。
5. 返回一个异步生成器 `passThrough`：`yield* inner` 原样转发每一个流式块，`finally` 里从 `WeakSet` 删除。
6. 整段路由逻辑包在 `try/catch` 中：任何同步异常都 `logger.warn(...)` 并回退到 `next()`——**路由出错绝不阻断模型调用**；`inner` 在真正迭代时抛出的模型错误不会被这里吞掉，会在生成器里原样传回调用方。

默认 `triggerEffort: 'high'`，含义是「只接管 DSH 没指定 effort、或指定为 `high` 的请求」。用户手动选 `off`/`low`/`xhigh`（或任何其它自定义档）时，插件不干预；设为 `null` 则所有档位都交给路由器。

`WeakSet` 是每个 `apply` 实例私有的。日志里的 `preview` 只有在 `debugPreview: true` 时才写入；写日志（`writeLogLine`）任何异常都被吞掉，目录不存在会自动创建，超过 `maxLogBytes` 会把当前文件重命名为 `<logFile>.1` 再写新文件（只保留一份轮转）。

## 判定引擎

`lib/router.js` 全部是纯函数：`classifyText(rawText, config)`、`applyClamp(result, config)`、`isContinuation(rawText)`、`detectToolFailure(message)`、`decide(options, config)`、`resolveConfig(config)`，外加辅助函数 `extractText`、`cleanHumanText`、`splitFences`。`classifyText` 是 `classifyTextRaw` 加最终上下限夹逼后的公开入口；`decide` 在每次返回前也会再夹逼一次。

### 1. 只看真人说了什么

- `extractText`：把 content 块数组里的 `type === 'text'` 拼起来，忽略图片、thinking、tool 调用块。
- `cleanHumanText`：删掉 `<system-reminder>…</system-reminder>`、`<memory-share>`、`<environment_details>`、`<available_skills>`、`<skill_content>` 这类注入包裹（成对标签整段删，未闭合的开合标签也删），再把 `\r\n` 归一。
- `findLastHumanIndex`：从后往前找最后一条 `role === 'user'` 且 `source.kind` 为 `undefined` 或 `'user'`、且清洗后有文本的消息。`schedule`、提醒等其它 `source.kind` 的 user 角色消息被忽略——它们是系统生成的，不代表用户这轮在问什么。
- `purpose` 非空的顶层请求（压缩、摘要、标题等内部调用）在 `route` 里直接放行，不进 `decide`。

### 2. 字符预览与代码块剥离

`splitFences` 把 ```` ``` ```` 或 `~~~` 围栏块整段换成空格并统计 `codeChars`；**意图关键词只在正文 `prose` 上匹配**，所以「翻译这段代码」里代码注释中的 `algorithm`、`proof`、`动态规划` 不会触发重信号。

`preview` 取正文压平空白后的前 160 字。超过 16000 字的正文用 `clipForMatch` 取「开头 10000 字 + 结尾 5000 字」来匹配，避免超长粘贴拖慢每次调用。

### 3. 寒暄

`TRIVIAL_RE` 是锚定的整句匹配：由若干寒暄/应答词元（你好、您好、嗨、早午晚好、谢谢、多谢、感谢、不客气、没事、好的、好滴、收到、明白了、知道了、可以、对的、行、嗯、OK/okay、hi/hello/hey、thanks/thank you、👍、🙏…）加上标点、空白或语气词（呀啊吧呢哦哈嘛啦了的）反复组成。整句只能是这些，所以：

- 「你好」「谢谢啦」「好的，收到！」「OK」「👍」「嗯嗯」→ `off`（`trivial-chat`）。
- 「你好，帮我设计一个高并发的消息队列架构」包含别的词 → 不命中，走正常判定。

### 4. 显式指令优先级最高

三组正则：

- **FAST** → `off`：「不要/别/不用/无需/不需要/先别/停止」+ 可选「再/进行/做/去/过度」+ 可选「深入/深度/认真」+「思考/推理/思考模式/琢磨/分析/论证/展开/推导/解释」；「不要想太多」「别动脑了」；「关闭/关掉/禁用/停用（深度）思考/推理」；英文 `no need to think`、`don't think/overthink`、`without thinking`、`disable thinking`、`thinking off`、`fast mode`、`answer directly without thinking`；「快答」「极速回答」。中文动词类 FAST 指令要求后面是空白、标点或结尾（或带「了/啦」），所以「不要分析这个方案的细节」不算关思考。
- **DEEP** → 至少 `high`：「仔细/认真/好好/深入/严谨/严密/系统/彻底（地）+ 想/思考/分析/推理/推敲/论证/琢磨」；「一步一步想/逐步分析/请推理/开启（深度）思考」；英文 `think hard/deeply/carefully/step-by-step`、`reason carefully/through`、`deep analysis`、`chain-of-thought`、`take your time`。
- **MAX** → `xhigh`：「深度思考/极限思考/最大程度思考/深思熟虑/反复推敲/从多个角度分析/好好想清楚…」；英文 `ultrathink`、`think really hard`、`maximum thinking/reasoning/effort`、`extended thinking`、`reasoning effort xhigh/max`、`deep thinking`、`think as hard as you can`。

`pickDirective` 收集三组各自所有匹配的 `[start, end)` 区间，每组取「结束位置最后，结束相同则更长」的那一个，然后跨组按 `end` 从后往前排；**同一结束位置时长者胜出**，所以：

- 「别深入思考了，直接说」：FAST 的「别深入思考」(0..5) 比 DEEP 的「深入思考」(1..5) 长 → `off`。
- 「关闭深度思考，简单说一下什么是递归」：FAST 的「关闭深度思考」(0..6) 比 MAX 的「深度思考」(2..6) 长 → `off`。
- 「不要想太多，请深入分析一下这段材料」：DEEP 的「深入分析」位置更靠后 → 深指令。
- 「请先深入分析，最后不要思考，直接给结论」：FAST 靠后 → `off`。

DEEP 命中时若重信号得分 ≥ 4 给 `xhigh`，否则 `high`；MAX 一律 `xhigh`；FAST 一律 `off`。末尾的 `reasons` 是 `directive:fast|deep|max`。

### 5. 重信号与权重

`HEAVY_SIGNALS` 每个领域每个请求最多命中一次（同一领域多个关键词只计一次分），记录第一个命中的片段作为 `match`（最多 48 字）。

| id | 权重 | 中文触发例 | 英文触发例 |
| --- | --- | --- | --- |
| `math` | 3 | 证明、推导、求解、积分、概率、矩阵、数列、不等式、线性代数 | prove、derive、integral、probability、matrix、theorem |
| `algorithm` | 3 | 算法、动态规划、时间复杂度、递归、贪心、二叉树、二分查找、LeetCode | algorithm、dynamic programming、time complexity、binary search、trie、dijkstra |
| `design` | 3 | 架构、系统设计、技术选型、权衡、取舍、优缺点、对比分析、重构、方案、如何设计、设计一个 | architecture、system design、trade-off、pros and cons、refactor、database design、how should I design、design a |
| `debug` | 3 | 调试、排查、根因、修复、修 bug、改错、解决问题/报错、为什么…报错/失败/不生效/跑不起来，以及「看看这段代码有什么问题」 | debug、root cause、bug、stack trace、traceback、`why does … fail/throw`、`fix the bug/test/build`、`tests failing`、TypeError 等 |
| `optimize` | 2 | 优化、性能瓶颈、提速、太慢、吞吐量、降低延迟、内存泄漏 | optimize、speed up、performance、latency、throughput、benchmark、slow |
| `implement` | 2 | 实现、搭建、重构代码；「写/编写/敲 + ≤30 字 + 技术宾语（脚本/程序/代码/函数/插件/组件/网页/爬虫/工具/应用/APP/网站/服务/接口/API/类/模块/算法/功能/系统/游戏/机器人/CLI/SQL/查询/正则/表达式/公式/测试用例/配置文件/生成器）」且技术宾语后是标点/结尾或接「来/去/读取/统计/计算/并/把/将/给/…」 | implement、develop、write/create/build a … function/script/program/class/module/component/tool/app/cli/service/plugin/bot/page/api/query/web |
| `analysis` | 2 | 分析、剖析、论证、评估、评价、审查、审计、评审、复盘、解读、洞察、推理、研判、推断、推测、推敲、思辨、对比、比较、如何看待、反驳、质疑 | analyze、analysis、evaluate、assess、review、audit、critique、compare、interpret、in-depth、examine |
| `systems` | 2 | 并发、并行、多线程、死锁、竞态、分布式、一致性、共识、微服务、集群、负载均衡、高可用、限流、熔断、消息队列、缓存策略、事务隔离、分库分表、幂等、Raft、Kubernetes | concurrency、multi-threaded、distributed、consensus、raft、microservice、kubernetes、load balancer、message queue、sharding、idempotent、transaction isolation、rate limiter |
| `security` | 2 | 安全漏洞/审计、渗透测试、漏洞扫描、越权、注入攻击、XSS/CSRF/SSRF、提权、加密、密码学、签名验证、认证授权、OAuth、JWT、零信任、威胁建模 | security audit/review/vulnerability、penetration test、xss、csrf、ssrf、privilege escalation、cryptography、encryption、authentication、authorization、threat model、exploit |
| `research` | 2 | 论文、文献综述、研究设计、实验设计、假设检验、显著性检验、统计推断、回归分析、机器学习、深度学习、神经网络、模型训练、微调、损失函数、梯度下降、反向传播、强化学习、数学建模、博弈论、机制设计、物理题、化学题 | paper、thesis、literature review、experimental design、hypothesis test、statistical inference、regression analysis、machine learning、deep learning、neural network、fine-tuning、gradient descent、backpropagation、reinforcement learning、game theory、mathematical modeling |
| `forecast` | 2 | 运势、命理、命盘、命宫、八字、四柱、紫微/紫薇、斗数、生辰、五行、占卜、卜卦、解卦、卦象、起卦、六爻、塔罗、风水、相面、手相、面相、星盘、本命盘、流年、大运、小运、吉凶、择日、合婚、算命、看相、玄学、术数、占星、推演、推算、预测、预判 | astrology、horoscope、natal chart、birth chart、bazi、zi wei、fortune-telling、tarot、divination、i-ching、hexagram、prognosticate、predict/foresee、market forecast |
| `advice` | 1 | 要注意什么/哪些、注意什么、该不该、值不值得、要不要、怎么选、如何选择、怎么办、如何应对、怎么解决、有什么建议、给点建议、如何规划、怎么开始、如何入手 | what should I do/watch out for/consider/choose、should I、what to watch out for、any advice/suggestions、how should I choose/plan/start/handle/deal with/approach |
| `why` | 1 | 为什么、为何、怎么会、究竟是什么 | why |
| `quality` | 1 | 一步一步、分步讲解、详细解释/分析/推理/推演/预测/研究/评估/对比/梳理/规划/设计、全面分析/评估、系统地分析、严谨、严密、深入讲解、透彻、完整方案、多角度、综合考虑、约束条件、多个要求、务必准确 | step-by-step、in detail、detailed explanation、thorough、rigorous、comprehensive、from first principles、consider all、multi-step、constraints、double-check |

`forecast` 来自真实运行日志：首版把「看一下 / 看看」归为强检索，结果「看一下近几年的运势。」被判 `off`。运势、命理、推演、预测需要研判而非机械读取，所以单独成组给 2 分；`advice` 只给 1 分：单独的「明年要注意什么？」给 `low`，和重信号叠加时才把总分推过 `high` 门槛。

`heavyScore` 是命中权重之和。`classifyText` 的档位：

```
1. heavyScore >= 2 → heavyScore >= autoXHighScore(7) ? 'xhigh' : 'high'
2. heavyScore == 1 → 'low'
3. 否则若有强轻任务 → 'off'
4. 否则若有弱轻任务（含 inspect） → 'low'
5. 否则 → 'high'（保守回退，reasons 加 no-signal）
6. 最后 applyClamp 夹到 [minEffort, maxEffort]（见下文「档位上下限」）
```

为什么「一道题踩中多个领域」要升 `xhigh`：单独一个架构题（`design` 3 分）或一个数学证明（`math` 3 分）是 `high`；而「对比分析 MySQL 与 PostgreSQL 的事务隔离优缺点」同时命中 `design` 3 + `analysis` 2 + `systems` 2 = 7 分，要跨数据库、事务隔离和对比取舍三件事，值得最深一档。`autoXHighScore` 可调。

**长上下文调整**：只在没有重信号、命中的轻信号又全是内容敏感的 `retrieval` 或 `inspect`（读文件/看看/看一下/检查…），且 `codeChars > 200` 或正文 > 300 字时，加 2 分并记 `large-context` → `high`。已有重信号、正文 > 400 字且没有强轻任务时加 1 分并记 `long-prompt`。所以要触发这条，请求里**只能**有强/弱检索类轻信号，不能同时出现「简短」「总结一下」等其它轻信号。

### 6. 强轻任务（`LIGHT_SIGNALS`，命中即 `off`，除非另有重信号）

| id | 内容 |
| --- | --- |
| `translate` | 翻译、译成、译为、英译中/中译英/汉译英/英译汉；translate/translation |
| `summarize` | 总结、摘要、概括、提炼要点、归纳、tl;dr；summarize/summary/overview of/key points/highlights |
| `rewrite` | 润色、改写、重写、精简、缩写、校对、错别字、改错别字、格式化、排版、规范化、转成/转换为/转换成 json/yaml/markdown/表格/csv、语法/拼写/用词/标点错误、语病、病句；「改/修改/调整 + 得/成/为 + 正式/口语/书面/简洁/通顺/自然/礼貌/委婉/通俗/易懂/流畅/地道/专业/友好」；rewrite、polish、proofread、format this、pretty-print、fix typos、typos |
| `writing` | 「写 + ≤16 字 + 邮件/信件/文章/文案/作文/诗/故事/祝福语/通知/公告/简历/周报/标题/标语/朋友圈/小红书/推文/帖子/演讲稿/发言稿/主持词」、起草、做一首诗、对联；write a email/letter/essay/poem/story/post/article/copy/resume/report、draft a… |
| `small-edit` | 改/修改/修正/修 + ≤10 字 + 错别字/拼写/typo/标点/格式/缩进/空格/大小写/注释/名字/名称/路径；重命名/改名/rename |
| `retrieval` | 读取、读一下、打开（文件/目录/文件夹/配置/日志/代码）、显示内容、打印（内容/出来）、列出（文件/目录）、列一下、目录结构、文件列表、git status/log/diff/show/branch；「看一眼/看一下/看看/看下/查看 + 具体机械对象（文件/目录/文件夹/日志/配置/代码/源码/文档/表格/路径/端口/进程/状态/输出/结果/版本/依赖/界面/页面/图片/附件）」；read the file、show me the file、list files、open file、cat、grep、find、search for、git status/log/diff/show/branch |

`retrieval` 是**明确的机械读取**，命中且无重信号即 `off`。注意「表格」「代码」等前面如果隔着「这个/那段」等成分，不一定命中这条强信号，会落到弱轻信号 `inspect`；大段内容再由 `large-context` 抬起。

`writing` 与 `implement`/`debug` 的消歧：

- 「写一篇关于函数式编程的文章」→ `writing` 的「写…文章」命中（`写` 与 `文章` 之间「一篇关于函数式编程的」只有 10 字，在 16 字窗口内）；负向前瞻只检查 `文章` **之后**的 8 个字，`文章` 前的「函数」不影响判断。`implement` 里的「函数」后面跟着「式」，既不是标点/结尾也不在允许的后续动词列表里 → 不算写代码。最终 `off`。
- 「写一个邮件发送脚本」→ `writing` 在「邮件」之后的 8 字内看到「脚本」，负向前瞻否决 → 不算 writing；`implement` 的技术宾语「脚本」在句尾 → 命中 → `high`。
- 「写一段读取 CSV 并统计平均值的脚本」→ 没有写文章类名词，不命中 writing；技术宾语「脚本」在句尾 → `implement` → `high`。
- 「写一个微信小程序」→ `写` 后 30 字内匹配到「小程序」里的「程序」，且「程序」后是句尾、前面不是「员/设计/题」→ `implement` 命中 → `high`。

### 7. 弱轻信号（`WEAK_LIGHT_SIGNALS`）

- `simple-explain`：「什么是/是什么/是谁/什么意思/的含义/的定义/解释一下/介绍一下/简介/现在几点/今天几号或星期几/今年哪一年」；英文 `what is`、`who is`、`define`、`definition of`、`tell me about`。
- `brief`：「简短/简要/简单说一下/一句话/几个字/直接回答/直接说/只回答结论/不要解释/不超过 N 字」；英文 `briefly`、`short answer`、`in one sentence`、`just answer/tell me/say`、`no explanation`、`keep it short`。
- `inspect`（在 `LIGHT_SIGNALS` 里定义为 `strong: false`）：看看、看一下、看下、查看、瞧瞧、检查（一下）、审视、过目；英文 take a look、have a look、look at、check this/the/it。它是弱轻信号、带 `contentSensitive: true`：泛泛地「看看」只给 `low`，不会把「看一下近几年的运势。」或「帮我看看这段代码有什么问题」关掉思考；后两句分别由 `forecast` / `debug` 重信号抬到 `high`。没有重信号但只有 inspect/retrieval 且内容很长时，由 `large-context` 升到 `high`。

它们只在**没有重信号**时影响档位（把 `high` 回退降到 `low`）。弱轻信号的「解释」「分析」类词在重信号里另有对应（`analysis` 等）时，重信号优先。

### 8. 工具结果（`decide` 的后半段）

`decide(options, cfg)` 找到最后一条真人消息 `humanIndex` 后，把 `messages.slice(humanIndex + 1)` 分成 `assistant` 步数、`role === 'tool'` 的工具结果条数；用 `detectToolFailure` 数失败条数。

- 没有工具结果 → `analysis.effort` 原样返回（`reasons` 前面可加 `continuation`）。
- 有工具结果且 **有失败**：
  - 基础 `xhigh` → `xhigh`；
  - 基础 `high` → `high`；
  - 基础 `off`/`low`：失败 1 次 → `low`；失败 ≥ 2 次 → `high`；
  - 理由加 `tool-error:kept`（没变）或 `tool-error:off->low` 之类。
- 有工具结果且 **全部成功**：保持基础档位，理由加 `tool-ok:kept-think`（基础是 high/xhigh）或 `tool-ok:kept-light`（基础是 off/low）。

这里的基础档位 `analysis.effort` 已包含一次上下限夹逼；工具失败导致轻任务升级后（`off`→`low`、两次失败 `→high` 等），返回值会再次 `applyClamp`。因此 `maxEffort: 'high'` 时工具失败也不能把请求推到 `xhigh`；`minEffort: 'low'` 时成功保持的 `off` 请求最低也会是 `low`，日志理由带 `clamp:min`。

### 8.1 档位上下限 `applyClamp`

`minEffort`（默认 `'off'`）与 `maxEffort`（默认 `'xhigh'`）把自动判定结果限制在 `LEVELS = ['off','low','high','xhigh']` 的区间内：

- 结果高于上限 → 降到 `maxEffort`，理由追加 `clamp:max`；
- 结果低于下限 → 升到 `minEffort`，理由追加 `clamp:min`；
- 若 `minEffort` 高于 `maxEffort`，以 `maxEffort` 为准（`floor = min(minIndex, maxIndex)`，`ceiling = maxIndex`），不会再返回低于上限的值；
- 夹逼只处理自动判定，不改变 `triggerEffort` 对「用户手动档位」的放行规则。

`applyClamp(result, config)` 单独导出，便于 CLI 复用与单元测试；对无效档位字符串回退默认边界。

`detectToolFailure` 先看 `message.isError === true`；否则取文本首 400 字 + 末 1500 字去匹配失败特征：

- Traceback、`panicked at`、`assertionerror/referenceerror/typeerror/syntaxerror/rangeerror`、`ENOENT/EACCES/EPERM`、Segmentation fault、core dumped、command not found、is not recognized as an internal or external command、permission denied、timed out、timeout exceeded；
- `npm ERR!`、`fatal:`、`error:`；
- 行首 `Error:`/`Exception:`/`Fatal:`/`Fail:`/`Failed:`；
- `exit code 1`、`exited with code 1`、`returned exit code 1`；
- 非零计数 + failed/errors（`3 tests failed`、`2 errors`；**0 failed / 0 errors 不算**）；
- `tests failed`、`build failed`、`command failed`、`process failed`；
- 行首 `FAIL`/`FAILED`/`✗`/`×`/`❌`；
- 行首 `错误:`/`报错：`/`异常：`/`失败：`；「执行失败」「运行出错」「测试失败」；「退出码：1」「非零退出」；
- JSON `"ok": false`、`"isError": true`、`"error": "..."`。

注意这是启发式：工具输出里只提到「error」「failed」字样而没有失败形态（如「No errors found」「0 failed」「12 tests passed」）不会误判。反过来，工具输出里出现带堆栈的真实报错一般会被识别。

### 9. 追问「继续」

`CONTINUATION_RE` 锚定匹配：继续、继续吧、接着来/写/做/干、然后、go on、continue、keep going、carry on、retry、再试一次、重试、再来一次/一遍、下一步等。命中后向前找上一条非「继续」的真人消息重新做 `classifyText`，把这个档位继承下来（理由加 `continuation`）。如果前面没有可继承的任务，返回 `low`（`continuation-no-context`）。上一条任务若是翻译/寒暄，继续也继承 `off`。

### 10. 判定结果字段

`makeResult` 返回对象：

```json
{
  "effort": "high",
  "reasons": ["heavy:implement"],
  "heavyScore": 2,
  "lightScore": 0,
  "heavyHits": [{"id":"implement","weight":2,"match":"写一个 Python 脚本"}],
  "lightHits": [],
  "toolResults": 0,
  "toolErrors": 0,
  "assistantSteps": 0,
  "promptChars": 31,
  "preview": "帮我写一个 Python 脚本读取 CSV 并统计每个类别的平均值"
}
```

`reasons` 去重。`heavyHits`/`lightHits` 中强/弱轻信号带有 `strong`、`contentSensitive` 标记（用于大上下文判断）。

## 配置合并

`resolveConfig(raw)`：

- `enabled`: 只有显式 `false` 才关闭。
- `providers`: 非空字符串数组才采用，否则默认 `['qwen4-uncensored','qwen4-local','qwen4-lan','strata-local']`。
- `models`: 字符串数组过滤，默认 `[]`。
- `triggerEffort`: `null` 表示始终接管；非空字符串采用；否则默认 `'high'`。
- `autoXHighScore`: 有限正数才采用，默认 7。
- `minEffort`: 合法档位（`off/low/high/xhigh`）才采用，默认 `'off'`。
- `maxEffort`: 合法档位才采用，默认 `'xhigh'`；与 `minEffort` 冲突时上限优先。
- `log`: 显式 `false` 才关闭，默认 `true`。
- `logFile`: 非空字符串；否则 `DSH_THINK_ROUTER_LOG` 环境变量；否则 `%USERPROFILE%/.dsh/think-router.jsonl`（或 `$HOME`）。
- `maxLogBytes`: 有限正数，默认 2 MB。
- `debugPreview`: `true` 才开。

插件入口 `apply(ctx, config)` 先 `resolveConfig`，`enabled: false` 时直接 `return`，连监听器都不注册。

## 测试覆盖

`node --test "test/*.test.mjs"`，55 个测试，无外部依赖：

- **router.test.mjs（34）**：四档 LEVELS；寒暄与「问候开头但后面有正事」；翻译（含超长代码围栏载荷）；总结/润色/正式化改写/写邮件/写信/写文章/写诗；写代码不被误判为 prose writing（Python 脚本、读取 CSV、写函数、微信小程序、SQL、MySQL、邮件发送脚本）；读取/查看/列目录 → off；是什么/简短 → low；大代码块「看看」→ high；十类重信号逐条断言；多信号自动 xhigh 与 `autoXHighScore` 可调；无信号保守 high；快指令覆盖重信号（含「不要分析」「关闭深度思考」「Don't think」）；深指令抬档；最后指令胜出；无空格中文指令；`extractText`/`cleanHumanText`/`splitFences`；中英文重信号；「继续」继承与无上下文；忽略 `schedule`/`system-reminder` 源 user 消息；system-reminder 包裹中不放心的字眼不误伤；无真人文本返回 null；工具成功保持；一次工具失败 off→low；两次失败→high；重任务失败不降；「0 failed / No errors found」不误判；`detectToolFailure` 各种形态；`resolveConfig` 默认与非法值回退；**v0.2.0 新增**：泛泛的「帮我看看这段代码」不再被当成检索（low，且 debug 场景 high）、「看一下近几年的运势。」由 forecast 判 high、advice 单独 low / 叠加 high、`minEffort`/`maxEffort` 夹逼（含 min>max 上限优先与 `clamp:*` 理由）、工具失败升级受 `maxEffort` 上限约束、非法上下限回退默认。
- **plugin.test.mjs（15）**：导出元数据与 disabled；简单问候经真实 waterfall 模拟从 high 改 off 且**只调用一次适配器**；冻结的 options/messages 可路由且不改原对象；默认 `triggerEffort` 下手动 off/low 被放行；`triggerEffort: null` 下离线请求被判 high 升档并写 override/keep 日志；手动 xhigh/medium/low 放行、等于 triggerEffort 的请求参与路由；其它 provider、不匹配 model、`purpose` 内部调用放行；四个 provider 别名全部生效；没有真人消息原样放行；流式块与内层错误原样转发；`debugPreview` 默认隐藏、开启后记录前 160 字；日志写失败不影响模型调用；`writeLogLine` 轮转与 `log:false`；工具失败让轻请求 off→low 经 waterfall 生效并记录 `toolErrors: 1`；**v0.2.0 新增**：`minEffort: 'low'` 把问候从 off 抬到 low 经 waterfall 生效并记录 `clamp:min`，`maxEffort: 'low'` 把高难请求压到 low 并记录 `clamp:max`。
- **bin.test.mjs（6）**：`explain --json` 的档位/原因/命中；`explain` 可读文本与 stdin 输入；`--max-effort`、`--min-effort=low`、`--min-effort` 空格写法生效且非法档位退出 2；`stats --json` 聚合 `total`/`sessions`/`byEffort`/`byAction`/`overrideRate`/`toolErrors`/`topReasons`/`firstTs`/`lastTs`/`malformed`，文本输出含统计与损坏行提示；日志文件缺失时退出 0 并提示「还没有决策记录」（`exists: false`, `total: 0`）；`--help`、`--version` 与未知命令退出 2。

## 限制与后续可调点

- 关键词/结构启发式没有学习能力；误判时先用 `node bin/think-router.mjs explain "原句"` 离线复现，看日志/输出 `reasons`，在 `HEAVY_SIGNALS` / `LIGHT_SIGNALS` 增删词或调权重即可，不涉及判定流程改动；`stats` 能看线上档位/接管分布。
- `clipForMatch` 对超过 16000 字的正文只取头 10000 + 尾 5000 字做信号匹配，中间部分只计入长度；极端情况中段才有关键词可能漏判，会落回保守 `high`。
- 泛泛的「看看 / 看一下 / 检查一下」只给 `inspect` 弱信号（`low`）；只有明确的机械读取对象才命中强 `retrieval`（`off`）。如果用户「看看」一大段代码，由 `large-context` 升 `high`，不会仅因字数升 `xhigh`。
- 工具失败识别只看文本形态；部分自定义工具的纯文本报错若不含上述特征可能漏报（不会误升，最多少升一次）。
- 插件只改 DSH 请求的 `reasoningEffort`；如果 DSH 某版本不再用 `llm/stream`、或适配器忽略该字段，路由日志仍会记录决定但效果取决于宿主版本。已在 DSH `0.4.0-rc.1` 上对照源码核对 `GenerateOptions`（`provider / model / reasoningEffort / messages / purpose / sessionId`）、`LlmRuntime.stream` 的 `ctx.waterfall(this, 'llm/stream', options, …)` 分发与嵌套 `ctx.llm.stream(rerouted)` 重入；真实 pi-ai/qwen4_dialect 链路对字段的接受情况仍需在线验证（上一版 `0.3.0-rc.4` 上核对过字段名）。
- 目前不改非本地 provider（DeepSeek 等）；它们的思考档位仍由 DSH 自己决定。

## v0.2.0 离线调参 CLI

`bin/think-router.mjs` 与路由器共享 `lib/router.js`，不联网、不读配置：`explain` 接受位置参数、`--` 后参数或 stdin 文本，支持 `--json`、`--min-effort`、`--max-effort`、`--auto-xhigh-score`；`stats` 读取 JSONL 决策日志（默认与插件同路径，可用 `--log` 或 `DSH_THINK_ROUTER_LOG` 覆盖），按档位、action、reasons 聚合，输出纯文本或 `--json`。日志缺失时给出提示并正常退出（退出码 0，JSON 中 `exists: false`、`total: 0`），损坏行计入 `malformed` 而不会让聚合失败；非法命令或档位参数退出 2。CLI 决策日志中的 `preview` 只来自日志本身（默认不记录），不会额外收集对话内容。

## v0.2.1 与 DSH 0.4.0-rc.1 的兼容核对

- `llm/stream` 仍是 `ctx.waterfall(this, 'llm/stream', options, next)` 的 waterfall；`LlmRuntime.stream` 里再调 `ctx.llm.stream(rerouted)` 会重新进入同一瀑布，`routing` WeakSet 保证只重路由一次。
- `GenerateOptions.purpose` 对内部调用非空（标题、压缩等），插件继续以 `purpose !== undefined` 整体放行；`sessionId`、`signal`、`messages` 在新对象中原样保留。
- `0.4.0-rc.1` 的 `dsh-llm/src/call-config.ts` 新增 `markAgentLoopRequest` / `isAgentLoopRequest`（进程内 WeakSet）：只有 agent loop 组装的原始请求对象带标记。插件重路由时 `{ ...options, reasoningEffort }` 生成新对象，不携带标记。核对当前安装包后，`llm/stream` 监听器里只有 `dsh-session-title` 消费该标记，且它以 `{ global: true, prepend: true }` 注册、在 `next()` 之前就处理了外层已标记的原始请求；因此正常挂载顺序下标题生成不受影响。若未来有监听器改为只在 `next()` 之后检查该标记，需要重新评估。
- 其余 `llm/stream` 监听器（`dsh-session-checkpoint-policy`、`dsh-timeline`）依赖的 `sessionId`、`purpose`、`signal` 在新对象上保持不变，嵌套请求也能正常匹配。
- 一次性契约验证（脚本未入库，依赖本机安装路径）：真实 cordis `Context` 挂载插件 + 安装包 `dsh-llm` 的 `markAgentLoopRequest` / `isAgentLoopRequest` + 假 LLM 适配器，9 项检查通过：等待 `llm` 注入后激活、真实 waterfall 重路由一次、冻结且已标记的请求原样透传、prepend 监听器观察到的外层/嵌套顺序、`purpose` 放行、手动 `off` 与非生效 provider 放行、流式错误透传与 WeakSet 清理、`enabled: false`。
