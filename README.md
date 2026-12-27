# 思考路由器 · dsh-plugin-think-router

> 作者：**ShOpenMind** · 仓库：<https://github.com/ShOpenMind/dsh-plugin-think-router> · MIT License

给本地千问（Qwen4 · Strata 等本机 provider）用的 **DeepSeek Harness 插件**：每一次请求进来，它读一眼你这句话要干什么，然后替这次请求选好思考强度。

- 寒暄、翻译、润色、总结、查文件、列目录 → **off：不思考，直接答**，首字更快。
- 概念解释、简单问答 → **low：想一点点**。
- 写代码、修 bug、做设计、证数学题、读论文、推演/运势/择日等研判类请求 → **high：正常大思考**。
- 明确要求深想，或一道题同时踩中多个硬核领域 → **xhigh：最深档**。

它不改模型权重、不改 Strata 启动参数，只在 DSH 的 `llm/stream` 瀑布上，按每次请求重写 `reasoningEffort` 字段。同一场对话里，上一句是翻译、下一句是架构设计，也会各用各的档位。

## 0.2.0 新东西

- **修掉「看一下 → 关思考」的一刀切误判**：真实日志里「看一下近几年的运势。」曾被判 `off`。现在 `看看 / 看一下 / 检查一下` 只是弱轻信号 `inspect`（小任务给 `low`），只有明确的机械读取（读文件/看日志/看配置/git status 等）才是强检索 `off`；大段代码仍由 `large-context` 抬到 `high`。
- **新增 `forecast`（运势/命理/八字/紫微/占星/塔罗/推演/预测…）与 `advice`（要注意什么/该不该/怎么选/如何规划…）两个重信号**，并扩充了推理、研判等分析词。
- **思考档位上下限**：配置 `minEffort` / `maxEffort` 可给自动判定加地板和天花板（比如只想省钱设 `maxEffort: high`）。
- **新增离线调参 CLI**：`node bin/think-router.mjs explain "…"` 看某句话会怎么判；`node bin/think-router.mjs stats` 聚合真实日志。

## 四档怎么分

| 档位 | 传给千问的 effort | 你在 DSH 里看到的效果 | 典型请求 |
| --- | --- | --- | --- |
| `off` | `reasoningEffort: 'off'`（模板关闭 thinking） | 秒回，没有思考链 | 「你好」「谢谢」「OK」「把这句话翻译成英文：…」「总结下面这段」「帮我写封请假邮件」「列出当前目录下的文件」「读一下 /tmp/a.txt」 |
| `low` | `reasoningEffort: 'low'` | 短思考，适合小问题 | 「什么是闭包？」「现在几点？」「用一句话说明 HTTP 和 HTTPS 的区别」 |
| `high` | `reasoningEffort: 'high'` | 正常大思考 | 「帮我写一个 Python 脚本读取 CSV 并统计平均值」「帮我修复这个 bug：TypeError…」「设计一个高并发消息队列，讨论取舍」「证明根号 2 是无理数」「看一下近几年的运势。」「帮我看看这段代码有什么问题」 |
| `xhigh` | `reasoningEffort: 'xhigh'` | 最深档 | 「深度思考：证明根号 2 是无理数」「请仔细思考并深入分析：证明并推导这个动态规划算法的复杂度」；或自动累计得分 ≥ 7 的多信号难题，如「对比分析 PostgreSQL 和 MySQL 在事务隔离上的优缺点」 |

**说人话的开关：**

- 「不要思考，直接回答」「别想太多，直接给结论」「关闭深度思考」「Don't think, just answer」→ 强制 `off`，即使问题本身很难。
- 「深度思考」「仔细思考并逐步分析」「ultrathink」「think as hard as you can」→ 抬高到 `high` / `xhigh`。
- 同一句里既有快指令又有深指令时，**以靠后的那条为准**；两条指令重叠时（「别深入思考了」「关闭深度思考」），按整条否定指令算。
- 「继续」「接着写」「重试」→ 继承上一个真人任务的档位；没有历史任务时给 `low`。

## 不会抢你的手动选择

默认只接管 **没有指定 effort，或 effort 恰好是 `high`** 的请求（DSH 本地千问 provider 默认 `reasoning: high`）。

- 你在 DSH 里手动选了 `off` / `low` / `xhigh` → 插件原样放行，不动。
- 你在 DSH 里手动选了 `high` → 插件照常判断，该降就降、该升就升。
- 想让插件**永远接管**（无视手动档位）→ 配置 `triggerEffort: null`。
- 只接管某个 provider 或某个模型 → 配置 `providers` / `models`。
- 插件只碰本地千问那四个 provider：`qwen4-uncensored`、`qwen4-local`、`qwen4-lan`、`strata-local`。DeepSeek 等其它 provider、标题生成/压缩等 `purpose` 非空的内部调用，一律不碰。

## 安装与启用

本仓库本身就是一个 DSH 插件包（`package.json` 里的 `dsh.bundle.patch` 指向 `cordis.patch.yml`），零运行时依赖。

1. 克隆或下载本仓库到本地：

   ```powershell
   git clone https://github.com/ShOpenMind/dsh-plugin-think-router.git
   ```

2. 安装到你的 DSH 档案（把 `<档案名>` 换成 `desktop` 等，把路径换成本仓库的绝对路径）：

   ```powershell
   dsh plugin --profile <档案名> add "file:<本仓库的绝对路径>"
   ```

   也可以直接在 DSH 的插件管理入口（`plugin_manager` 工具或桌面端插件管理）里选择本仓库目录安装。
3. 安装后在插件列表里启用 `think-router`。
4. 直接和本地千问对话即可，不需要重启 Strata。

安装后决定日志默认写到用户主目录下的 `.dsh/think-router.jsonl`（Windows 即 `%USERPROFILE%\.dsh\think-router.jsonl`，Linux / macOS 即 `~/.dsh/think-router.jsonl`），看最后几条：

```powershell
Get-Content "$env:USERPROFILE\.dsh\think-router.jsonl" -Tail 5
```

每行一条 JSON：

| 字段 | 含义 |
| --- | --- |
| `ts` | 决定时间（ISO） |
| `provider` / `model` / `sessionId` | 这次请求属于谁 |
| `requested` | DSH 原本要传的 effort（`null` 表示没指定） |
| `effort` | 插件最终选定的 effort |
| `action` | `override` = 改了；`keep` = 判断结果与原本一致 |
| `reasons` | 判定依据，如 `["heavy:debug","heavy:optimize"]`、`["directive:fast"]`、`["light:translate"]`、`["trivial-chat"]` |
| `heavyScore` / `lightScore` / `heavyHits` / `lightHits` | 命中的信号与得分，方便调参排查 |
| `toolResults` / `toolErrors` / `assistantSteps` | 这条真人消息之后工具调用的情况 |
| `promptChars` | 清洗掉注入包裹后的提问长度 |
| `preview` | 默认不写；`debugPreview: true` 时才写入前 160 字 |

日志超过 `maxLogBytes`（默认 2 MB）会轮转成 `think-router.jsonl.1`。日志写失败绝不会影响模型调用。

## 兼容性

- **DSH**：`0.4.0-rc.1`（已验证）。`package.json` 的 `engines.dsh` 为 `^0.4.0-rc.1`：接受 0.4.0-rc.1 / 0.4.0 / 0.4.x，不接受 0.3.x 与 0.5.0。
- **Node.js**：`>=22`（`engines.node`，测试在 v24.14.0 下通过）；零运行时依赖，纯 Host 插件，无构建步骤。
- 插件只用到 Host 插件面：`inject: ['llm']`、`ctx.on('llm/stream', …)` waterfall、`GenerateOptions` 的 `provider / model / reasoningEffort / messages / purpose / sessionId`、`ctx.llm.stream(rerouted)` 重入与 `ctx.logger`。0.4.0-rc.1 上已对照安装包源码逐项核对，并用真实 cordis + 假 LLM 适配器做过 9 项契约验证：嵌套 `ctx.llm.stream` 仍会再次进入 `llm/stream` 瀑布，插件用 `WeakSet` 防重入；重路由生成的是 `{ ...options, reasoningEffort }` 新对象，不改原请求；`purpose` 非空、手动档位、非本地 provider/model 都原样放行。
- 已知细节：0.4.0-rc.1 用 `markAgentLoopRequest`（WeakSet 身份标记）识别「由 agent loop 组装的请求」，重路由后的副本不带该标记；当前唯一消费方是会话标题生成，它以 `prepend` 监听器在原始请求上先运行，所以正常顺序下不受影响（见 `docs/DETAIL.md`）。若未来新增依赖该标记的 `llm/stream` 监听器，需要重新核对。

## 离线调参：`think-router` CLI

仓库自带零依赖命令行，不调用模型、不改配置，只运行路由器规则或聚合日志：

```powershell
# 这句话会被分到哪档？为什么？
node bin/think-router.mjs explain "看一下近几年的运势。"

# 调参预演：假如把上限压到 high，这句难题会怎么判？
node bin/think-router.mjs explain --max-effort high "证明并分析这个动态规划算法的时间复杂度，并推导下界"
node bin/think-router.mjs explain --json "帮我看看这段代码有什么问题"

# 从标准输入读文本
echo "帮我看看这段代码有什么问题" | node bin/think-router.mjs explain

# 聚合决策日志：档位分布、接管率、原因排行
node bin/think-router.mjs stats
node bin/think-router.mjs stats --log "$env:USERPROFILE\.dsh\think-router.jsonl" --json
```

```
$ node bin/think-router.mjs explain "看一下近几年的运势。"
档位: high（深想）
得分: 重信号 2 / 轻信号 1（自动升 xhigh 阈值 7，可通过配置 autoXHighScore 调整）
原因: heavy:forecast, light:inspect
重信号: forecast(+2)
轻信号: inspect(+1)
命中词: 运势、看一下
```

`explain` 还支持 `--min-effort`、`--max-effort`、`--auto-xhigh-score` 做 what-if 调参；`stats` 遇到日志缺失会友好提示，遇到损坏的 JSONL 行会忽略并在结果里报告 `malformed` 数量。

## 配置

默认值在 `lib/router.js` 的 `DEFAULTS`。要覆盖就在 profile 的 `cordis.patch.yml` 里给 `think-router` 加 `config:`（插件包自带 `cordis.patch.yml` 里已有注释示例）：

```yaml
- id: think-router
  name: dsh-plugin-think-router
  config:
    enabled: true
    providers: [qwen4-uncensored, qwen4-local, qwen4-lan, strata-local]
    models: []                 # 留空 = 上述 provider 的全部模型；可填模型 id 精确限制
    triggerEffort: high        # 只接管未指定或等于该值的请求；null = 永远接管
    autoXHighScore: 7          # 重信号累计达到多少分自动升 xhigh
    minEffort: off             # 自动判定的最低档位（off/low/high/xhigh）
    maxEffort: xhigh           # 自动判定的最高档位；与 minEffort 冲突时以它为准
    log: true
    logFile: ''               # 留空 = 用户主目录下 .dsh/think-router.jsonl；也可填绝对路径
    maxLogBytes: 2097152
    debugPreview: false
```

| 配置项 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | `false` 时完全不挂载 |
| `providers` | 四个本地千问 id | 生效的 provider 白名单 |
| `models` | `[]` | 生效的模型白名单，空 = 全部 |
| `triggerEffort` | `'high'` | 手动档位等于它才参与路由；其它手动档位直接放行；`null` 表示全部接管 |
| `autoXHighScore` | `7` | 重信号累计分门槛 |
| `minEffort` | `'off'` | 自动判定结果的地板；低于它会被抬起并记录 `clamp:min` |
| `maxEffort` | `'xhigh'` | 自动判定结果的天花板；高于它会被压回并记录 `clamp:max`；与 `minEffort` 矛盾时上限优先 |
| `log` | `true` | 是否写决定日志 |
| `logFile` | 用户主目录下 `.dsh/think-router.jsonl` | JSONL 日志路径；环境变量 `DSH_THINK_ROUTER_LOG` 可改默认值 |
| `maxLogBytes` | `2097152` | 超过后轮转为 `.1` |
| `debugPreview` | `false` | 日志是否附带 160 字提问预览 |

## 它是怎么判断的

纯规则、可解释、零依赖，判定顺序（全部只看**最后一条真人消息**，注入的 `<system-reminder>` / `<memory-share>` 包裹和代码块会被剥离后再判断意图）：

1. **纯寒暄/应答**（你好、谢谢、好的收到、OK、👍…）→ `off`。
2. **显式指令**：最后出现的「不要思考/别深入思考/关闭深度思考/直接回答」等 → `off`；「深度思考/ultrathink」→ `xhigh`；「仔细思考/逐步分析」→ 至少 `high`，带着硬核信号时 `xhigh`。
3. **重信号打分**（每个领域最多计一次）：
   - 数学 `math` 3 分、算法 `algorithm` 3 分、架构/取舍 `design` 3 分、调试/排错 `debug` 3 分；
   - 性能优化 `optimize` 2 分、写代码/实现 `implement` 2 分、分析/推理/对比/评估 `analysis` 2 分、并发/分布式/一致性 `systems` 2 分、安全 `security` 2 分、论文/机器学习/统计 `research` 2 分、运势/命理/术数/推演/预测 `forecast` 2 分；
   - 征求意见 `advice` 1 分（要注意什么、该不该、要不要、怎么选、如何规划、给点建议…）；「为什么」`why` 1 分；细致/严谨/完整 `quality` 1 分（「详细推演/详细预测/详细评估…」也算）；
   - 明确在**写代码**（「写一个 Python 脚本」「写个函数」「写一个微信小程序」「写个 SQL 查询」）算 `implement`；明确在**写文章**（「写一篇关于函数的文章」「写一首诗」「写一封请假邮件」）算轻任务 `writing`，不会被「函数」「文章」误伤。
4. **强轻任务**（翻译、总结、摘要、概括、润色、改写、精简、校对、正式/简洁改写、写邮件/文章/诗/文案、小改错别字，以及明确读取文件/看日志/看配置/看表格/git status/列出目录等机械检索）→ 只要**指令本身**没踩中重信号，直接 `off`。即使粘来一大段代码让翻译或总结，代码块里的 `algorithm`、`proof` 等字眼不会把档位抬高。
   - 泛泛的「看看 / 看一下 / 检查一下」不算机械检索，只是弱轻信号 `inspect`（给 `low`）；所以「帮我看看这段代码有什么问题」会命中 `debug` 给 `high`，「看一下近几年的运势」会命中 `forecast` 给 `high`。
   - 「帮我看看这段代码：<一大段代码>」这种只有查看、没有明确任务的，代码 > 200 字或正文 > 300 字时按 `large-context` 升到 `high`。
5. **弱轻信号**（「什么是…」「介绍一下」「现在几点」、要求「简短/一句话/不要解释」、泛泛的 `inspect`）→ 独立出现时 `low`，压不过任何重信号。
6. **重信号得分**：≥ 2 → `high`；≥ `autoXHighScore`（默认 7）→ `xhigh`；恰好 1 分 → `low`。
7. **什么都没命中** → 保守回退 `high`（DSH 的默认档位，不认识的任务不贸然关思考）。
8. **上下限夹逼**：自动判定结果（包括寒暄、工具失败升级后的最终档位）低于 `minEffort` 会被抬起（`clamp:min`），高于 `maxEffort` 会被压回（`clamp:max`）；两者矛盾时以 `maxEffort` 上限为准。

### 工具结果也会影响下一轮

同一条真人消息后面已经跑过工具时：

- **工具成功**：保持原任务的基础档位。读文件/列目录这类查完就答的任务仍是 `off`；写代码、修 bug 这类重任务读完文件后仍保持 `high`，不会因为已经读过文件就突然关思考。
- **工具失败**（`isError: true`、Traceback、`ENOENT`、`npm ERR!`、非零 exit code、`3 tests failed`、`Error:`/`错误：` 等）：
  - 基础档 `off`/`low` 且只挂了一次 → 升到 `low`；
  - 连续挂 2 次及以上 → 升到 `high`；
  - 本来就是 `high`/`xhigh` 的不降；
  - 带「0 failed」「All tests passed」「0 errors」这类成功字样不会误判成失败。
- 「继续」这类续写会回头找上一个真人任务，把它的档位继承过来。

更多设计细节、信号清单、边界用例和测试覆盖见 [docs/DETAIL.md](docs/DETAIL.md)。

## 开发与测试

零依赖，只需要 Node ≥ 22：

```powershell
git clone https://github.com/ShOpenMind/dsh-plugin-think-router.git
cd dsh-plugin-think-router
node --test "test/*.test.mjs"
```

当前 55 个测试全部通过：`test/router.test.mjs`（34 个，判定引擎、夹逼与边界）、`test/plugin.test.mjs`（15 个，用假的 Cordis ctx + 假适配器模拟 `llm/stream` 瀑布，覆盖不循环重入、冻结 options、手动档位放行、provider/model/purpose 过滤、日志写入与轮转、失败放行、工具失败升级、上下限夹逼等）和 `test/bin.test.mjs`（6 个，CLI explain/stats/help/version 与错误日志容错）。

```
think-router/
├─ index.js              # Cordis 插件入口：llm/stream 路由、日志、失败放行
├─ lib/router.js         # 纯函数判定引擎：信号、指令、得分、工具失败、配置合并
├─ bin/think-router.mjs  # 零依赖 CLI：explain 离线预演、stats 日志聚合
├─ cordis.patch.yml      # DSH bundle patch（带注释的配置示例）
├─ package.json          # dsh.bundle.patch、exports、files
├─ locale/{zh,en}.json   # 插件列表里的名称与描述
├─ icon.svg              # 仪表盘图标
├─ LICENSE               # MIT
├─ CHANGELOG.md          # 版本更新记录
├─ docs/DETAIL.md        # 设计细节
├─ .github/workflows/    # CI：Ubuntu + Windows 跑测试
└─ test/*.test.mjs       # node:test 零依赖测试
```

## 已知边界

- 判定是**可解释的中英文关键词 + 结构启发式**，不是再训一个分类器；措辞特别隐晦的请求可能落回保守的 `high`。命中原因在日志 `reasons` 里，调信号去 `lib/router.js` 即可；改完用 `node bin/think-router.mjs explain "…"` 离线验证，用 `stats` 看线上分布。
- 只看最后一条真人消息的文本；粘贴在消息里的超长代码只用于「查看类任务的大上下文」判断，不读工具返回的内容去改档（工具结果只分成功/失败）。
- 它决定的是 **DSH 请求里的 `reasoningEffort`**，最终是否以及如何思考仍由千问模板和 Strata 服务端执行。
