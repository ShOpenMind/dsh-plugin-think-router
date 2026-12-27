# 更新记录

## 0.2.1 — 2026-12-27

只更新宿主兼容范围与验证记录；路由规则、配置、日志格式和 CLI 行为与 0.2.0 完全相同，运行时代码无改动。

### 兼容性

- `engines.dsh` 从 `^0.3.0-rc.1` 升到 `^0.4.0-rc.1`（Node 仍要求 `>=22`）：接受 0.4.0-rc.1 / 0.4.0 / 0.4.x，不再声明 0.3.x。
- 对照 DSH `0.4.0-rc.1` 源码核对插件用到的宿主面：`inject: ['llm']`、`ctx.on('llm/stream', …)` waterfall、`GenerateOptions.purpose / reasoningEffort / sessionId`、`ctx.llm.stream(rerouted)` 重入、`ctx.logger`。`LlmRuntime.stream` 仍经 `ctx.waterfall(this, 'llm/stream', options, …)` 分发，嵌套 `ctx.llm.stream` 会再次进入瀑布，`routing` WeakSet 防重入仍然必需且有效。
- 新增一次性契约验证（脚本未入库，依赖本机安装路径）：真实 cordis `Context` + 安装包 `dsh-llm` 的 `markAgentLoopRequest` / `isAgentLoopRequest` + 假 LLM 适配器，9 项通过（等待 `llm` 注入后激活、真实 waterfall 重路由且只调用一次适配器、冻结 options 不被修改、`purpose` 放行、流错误透传与 WeakSet 清理、`enabled: false` 等）。
- 记录一个与 `0.4.0-rc.1` 相关的细节：插件 `{ ...options, reasoningEffort }` 生成的新对象不是 `markAgentLoopRequest` 标记的同一对象，依赖该标记的 `dsh-session-title` 在新副本那次嵌套调用里会跳过；但它的监听器以 `{ prepend: true, global: true }` 注册并在 `next()` 之前处理原始（已标记）请求，正常挂载顺序下标题生成不受影响（详见 `docs/DETAIL.md`）。

### 测试

- `node --test "test/*.test.mjs"` 55 个测试全部通过（与 0.2.0 相同，未改判定或插件逻辑）。

## 0.2.0 — 2026-12-22

这一版来自真实运行日志：首版把「看一下 / 看看」一律当作机械检索，导致「看一下近几年的运势」这类需要研判的请求被关了思考；同时缺少可离线调规则的命令。

### 判定校准

- **「看一下 / 看看」不再等于关思考**：强检索 `retrieval` 收窄为明确的机械读取（读取、打开文件、看日志/配置/表格/代码、git status、read/show/list/cat/grep 等）；泛泛的「看看 / 看一下 / 检查一下」改为弱轻信号 `inspect`（`low`，小任务不会直接 `off`）。
- 大段代码 / 长正文仍然安全：只有 `inspect` 这类内容敏感轻信号且代码 > 200 字或正文 > 300 字时，`large-context` 规则照常把它抬到 `high`。
- **新增重信号 `forecast`（+2）**：运势、命理、八字、紫微/紫薇、占星、塔罗、风水、推演、预测、预判等推演/术数类请求；「看一下近几年的运势。」现在判 `high` 并记录 `heavy:forecast`。
- **新增重信号 `advice`（+1）**：要注意什么、该不该、要不要、怎么选、如何规划、给点建议等征求意见类请求；单独出现给 `low`，叠加其他重信号时帮助越过 `high` 门槛。
- `analysis` 补充推理、研判、推断、推测、推敲、思辨；`quality` 的「详细…」补充推演、推理、预测、研究、评估、对比、梳理、规划、设计。

### 新配置：思考档位上下限

- `minEffort`（默认 `off`）和 `maxEffort`（默认 `xhigh`）给自动判定加地板/天花板。例如只想省钱可设 `maxEffort: high`，完全不让模型少想可设 `minEffort: high`。
- 夹逼作用于自动判定结果（包括寒暄和工具失败升级），命中时 `reasons` 分别记录 `clamp:min` / `clamp:max`。
- 若 `minEffort` 高于 `maxEffort`，以 `maxEffort` 上限为准；手动档位若不是 `triggerEffort` 仍直接放行，不受影响。

### 新 CLI：`think-router`

零依赖、不调用模型、不启动服务：

```powershell
node bin/think-router.mjs explain "看一下近几年的运势。"
node bin/think-router.mjs explain --json --max-effort high "证明并分析这个动态规划算法的时间复杂度"
node bin/think-router.mjs stats
node bin/think-router.mjs stats --log "$env:USERPROFILE\.dsh\think-router.jsonl" --json
echo "帮我看看这段代码有什么问题" | node bin/think-router.mjs explain
```

- `explain`：离线查看档位、重/轻信号得分、原因和命中词；支持 `--min-effort`、`--max-effort`、`--auto-xhigh-score` 做 what-if 调参。
- `stats`：聚合决策日志，输出总请求、会话数、档位分布、接管率/override 比例、工具失败次数、原因排行；损坏的 JSONL 行会被忽略并计数。

### 测试与工程

- 测试从 44 个增加到 55 个：`router.test.mjs` 34 个、`plugin.test.mjs` 15 个、新增 `bin.test.mjs` 6 个。
- `package.json` 增加 `bin.think-router`，版本升到 `0.2.0`。

## 0.1.0 — 2026-12-22

首个公开版本：四档 `off / low / high / xhigh` 自动路由、显式快/深指令、工具失败升级、「继续」继承、可配置 provider/model 白名单、JSONL 决策日志与轮转、零运行时依赖。44 个测试；MIT License。
