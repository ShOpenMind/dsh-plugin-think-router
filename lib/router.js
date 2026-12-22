/**
 * Think Router — pure, dependency-free decision engine.
 *
 * It reads the same `GenerateOptions.messages` array the model is about to see
 * and answers one question: how much reasoning effort does THIS call deserve?
 * The routing policy is deliberately transparent: keyword plus structure
 * heuristics, each decision carries the reasons that produced it.
 *
 * Levels are DSH/pi-ai reasoning-effort ids:
 *   off   — thinking disabled          (fastest, no chain of thought)
 *   low   — brief thinking
 *   high  — standard "big think"
 *   xhigh — deepest reasoning
 */

/** Levels in ascending order. */
export const LEVELS = Object.freeze(['off', 'low', 'high', 'xhigh'])

/** Effort used when nothing is recognised: staying at DSH's own default is safest. */
const FALLBACK_EFFORT = 'high'

// ---------------------------------------------------------------------------
// Directives: the user explicitly asks to think little, carefully, or hard.
// ---------------------------------------------------------------------------

const TRIVIAL_RE = /^(?:(?:thank you|thankyou|thanks|thx|hello|hi|hey|okay|ok|ping|你好|您好|嗨|哈喽|早上好|上午好|中午好|下午好|晚上好|晚安|在吗|谢谢你|谢谢|多谢|感谢|不客气|没事|没关系|哈哈+|haha+|好的|好滴|好|嗯+|行|可以|是的|对的|对|收到|明白了|知道了|了解|继续吧|继续|接着来|go on|continue|测试|试一下|一下|呀|啊|吧|呢|哦|哈|嘛|啦|了|的|👍|🙏)(?:[\s,!！。.，~～、?？:：;；]*))+$/iu

const CONTINUATION_RE = /^(?:继续|接着(?:来|写|做|干)?|接着往下|然后(?:呢)?|go on|continue|keep going|carry on|retry|再试(?:一次)?|重试|再来(?:一次|一遍)?|往下|下一步)(?:[呀啊吧呢哦哈嘛啦了的]|[\s,!！。.，~～、?？])*$/iu

const FAST_DIRECTIVES = [
  /(?:不要|别|不用|无需|不需要|先别|停止)(?:再)?(?:进行|做|去|过度)?(?:深入|深度|认真)?(?:思考|推理|推敲|琢磨|想太多|多想|分析|论证|展开|推导|解释)(?:了|啦)?(?=[\s,，。.!！?？~～]|$)/giu,
  /(?:不要|别|不用|无需|不需要|先别)(?:再)?(?:想|动脑|费脑)(?:了|啦)?(?=[\s,，。.!！?？~～]|$)/gu,
  /(?:关闭|关掉|禁用|停用)(?:深度)?(?:思考|推理|思考模式)/giu,
  /no (?:need (?:to|for) )?(?:to )?(?:think|thinking|reasoning)\b/giu,
  /don'?t (?:think|reason|overthink)\b/giu,
  /without (?:any )?(?:thinking|reasoning)\b/giu,
  /disable(?:d)? (?:thinking|reasoning)\b/giu,
  /\b(?:thinking|reasoning) (?:off|disabled|mode off)\b/giu,
  /\b(?:fast mode|skip thinking|answer directly without thinking)\b/giu,
  /快答|极速回答/gu,
]
const MAX_DIRECTIVES = [
  /(?:深度思考|极限思考|超深度|最深度|最大(?:程度)?(?:地)?思考|深度推理|超强思考|全力思考|穷尽(?:地)?思考|反复推敲|深思熟虑|多角度(?:深入)?(?:思考|分析|论证)|从多个角度(?:深入)?分析|好好想清楚|想透彻)/gu,
  /\b(?:ultrathink|think (?:really|very) (?:hard|deeply)|maximum (?:thinking|reasoning|effort)|extended thinking|reasoning effort (?:xhigh|max)|use maximum effort|deep think(?:ing)?|think as hard as you can)\b/giu,
]
const DEEP_DIRECTIVES = [
  /(?:仔细|认真|好好|深入|严谨|严密|系统|彻底)(?:地)?(?:想(?:想|一想|清楚|透彻)?|思考|分析|推理|推敲|论证|琢磨)/gu,
  /一步一步(?:地)?(?:想|思考|推理|分析|来)|一步步(?:思考|分析|推理)|逐步(?:思考|分析|推理)|请推理|开(?:启|始)(?:深度)?思考|启用思考/gu,
  /\b(?:think (?:hard|deeply|carefully|step[- ]by[- ]step)|reason (?:carefully|step[- ]by[- ]step|through)|deep analysis|chain[- ]of[- ]thought|take your time)\b/giu,
]

// ---------------------------------------------------------------------------
// Signals. Each signal counts at most once per request. Weights encode how
// strongly that kind of task calls for deliberate reasoning.
// ---------------------------------------------------------------------------

const HEAVY_SIGNALS = [
  {
    id: 'math',
    weight: 3,
    patterns: [
      /证明|推导|求解|解方程|解不等式|求(?:导|积分|极限|偏导)|微积分|积分|微分方程|极限|级数|概率(?:题|论|分布|密度)?|期望值|方差|排列组合|数列|不等式|平面几何|立体几何|数论|矩阵|行列式|特征值|线性代数|数学题|奥数|应用题|算术/giu,
      /\b(?:prove|proof|derive|derivation|solve (?:for|the equation|the inequality)|equations?|integrals?|derivatives?|limits?|probability|combinatorics|permutations?|matrices|matrix|eigenvalues?|theorems?|lemma|geometry|number theory|calculus|inequalit(?:y|ies))\b/giu,
    ],
  },
  {
    id: 'algorithm',
    weight: 3,
    patterns: [
      /算法|数据结构|时间复杂度|空间复杂度|动态规划|递归|回溯|贪心|图论|并查集|线段树|红黑树|平衡树|二叉(?:树|搜索树)|广度优先|深度优先|拓扑排序|最短路径|二分查找|二分搜索|哈希表|哈希冲突|字典树|单调栈|滑动窗口|双指针|LeetCode|力扣|编程题|机试题/giu,
      /\b(?:algorithms?|data structures?|dynamic programming|time complexity|space complexity|recursion|recursive|backtracking|greedy|graph theory|union[- ]find|segment tree|red[- ]black tree|binary search|hash table|hash map|trie|monotonic stack|sliding window|two pointers|leetcode|topological sort|dijkstra)\b/giu,
    ],
  },
  {
    id: 'design',
    weight: 3,
    patterns: [
      /架构|系统设计|方案设计|设计方案|技术选型|选型|权衡|取舍|优缺点|利弊|对比(?:分析|评估|一下)|重构|模块划分|接口设计|数据库设计|表结构设计|(?:迁移|升级|改造|部署|实施)方案|路线图|总体设计|概要设计|详细设计|如何设计|怎么设计|怎样设计|设计(?:一个|一套|个|下)/giu,
      /\b(?:architect(?:ure|ural)?|system design|trade-?offs?|pros and cons|refactor(?:ing)?|schema design|database design|interface design|migration plan|roadmap|how (?:would|should|do|can) (?:i|you|we) design|design (?:a|an|the|my|our) )\b/giu,
    ],
  },
  {
    id: 'debug',
    weight: 3,
    patterns: [
      /调试|排查|根因|根本原因|定位(?:问题|bug|错误|故障)|诊断|哪里错了|错在哪|有啥问题|有什么问题|出了什么问题/giu,
      /修复|修正|修\s*bug|修bug|(?:改|修|解决|处理)(?:一下)?[^。！？\n]{0,16}(?:bug|错误|报错|问题|故障|异常)/giu,
      /(?:看看|看下|看一下|排查|修复|解决|处理)(?:一下)?[^。！？\n]{0,12}(?:报错|错误|异常|失败|bug|问题)/giu,
      /(?:分析|解释)(?:一下)?[^。！？\n]{0,12}(?:报错|错误|异常|失败|bug)/giu,
      /为什么[^。！？\n]{0,30}(?:报错|出错|失败|异常|崩|闪退|卡顿|超时|不(?:工作|生效|起作用|运行|能运行|行|对|正常|显示|通过|编译|启动|响应|成功)|跑不起来|启动不了|打不开|无输出|没反应|找不到)/giu,
      /\b(?:debug(?:ging)?|troubleshoot(?:ing)?|diagnos(?:e|is)|root cause|stack trace|traceback|exception|segfault|memory leak|deadlock|race condition|infinite loop|off[- ]by[- ]one|regression|bug)\b/giu,
      /\b(?:why (?:does|did|is|are|won't|doesn't|isn't) .{0,50}(?:fail|error|crash|not work|broken|wrong|throw|undefined|null|nan|hang|freeze))/giu,
      /\b(?:fix|fixing|resolve|solve) (?:the |this |a |my |an )?(?:bug|issue|error|failure|failing|broken|crash|leak|test|tests|problem)\b/giu,
      /\b(?:test|tests|build|compilation|CI)\s+(?:is\s+|are\s+)?(?:failing|failed|broken)\b/giu,
      /\b(?:traceback \(most recent call last\)|\w*Error:|panicked at|FAIL(?:ED)?:|Segmentation fault)\b/giu,
    ],
  },
  {
    id: 'optimize',
    weight: 2,
    patterns: [
      /优化|性能(?:瓶颈|调优|分析|提升|优化)?|提速|加速|运行(?:得)?(?:太|很|比较)?慢|太慢了|卡顿|耗时(?:太长|过长)?|吞吐量?|降低延迟|减少(?:内存|显存)|内存占用|内存泄漏/giu,
      /\b(?:optimi[sz](?:e|ing|ation)|speed (?:it |things |this )?up|performance|latency|throughput|memory usage|benchmark(?:ing)?|slow(?:er|ly)?)\b/giu,
    ],
  },
  {
    id: 'implement',
    weight: 2,
    patterns: [
      /实现|搭建|编码实现|重构代码/gu,
      // "写一个 Python 脚本读取…" / "写个函数" / "写一段读取 CSV 的脚本":
      // the tech object must sit at the end of its clause (punct/end) or be
      // followed by a continuation verb — so "写一篇关于函数的文章" is not code.
      /(?:编写|写|敲)[^，。！？\n]{0,30}?(?:脚本|程序(?!员|设计|题)|代码|函数|插件|组件|网页|页面|爬虫|工具|应用(?!程序)|APP|app|网站|服务|接口|API|类|模块|算法|功能|系统|游戏|机器人|bot|CLI|命令行|SQL|查询(?:语句)?|正则|表达式|公式|测试用例|配置文件|生成器)(?=(?:\s*(?:[，。.!！?？;；:：]|$))|(?:\s*(?:来|去|以|用于|读取|写入|统计|计算|处理|实现|完成|解析|抓取|爬取|并|把|将|给|帮|吧|啊|呢|该|这个|语句)))/gu,
      /\b(?:implement(?:ing|ation)?|develop(?:ing)?|code up|write (?:a|an|the|some) (?:[a-z]+\s+){0,3}(?:function|script|program|class|module|component|tool|app|cli|service|test|code|plugin|bot|page|api|query)|create (?:a|an|the) (?:[a-z]+\s+){0,3}(?:function|script|program|class|module|component|tool|app|cli|service|plugin|bot|page|api|query)|build (?:a|an|the) (?:[a-z]+\s+){0,3}(?:function|script|program|class|module|component|tool|app|cli|service|plugin|bot|page|api|query|web))\b/giu,
    ],
  },
  {
    id: 'analysis',
    weight: 2,
    patterns: [
      /分析|剖析|论证|评估|评价|审查|审计|评审|复盘|解读|洞察|推理|研判|推断|推测|推敲|思辨|对比(?:一下)?|比较(?:一下|这|那|两|几|三者|二者|不同|差异|区别)|如何看待|怎么看待|批判|反驳|质疑/giu,
      /\b(?:analy[sz]e|analysis|evaluat(?:e|ion)|assess(?:ment)?|review|audit|critique|criticize|compar(?:e|ison|ing)|interpret(?:ation)?|in[- ]depth|implications?|examine)\b/giu,
    ],
  },
  {
    id: 'systems',
    weight: 2,
    patterns: [
      /并发|并行|多线程|多进程|死锁|竞态|锁竞争|分布式|一致性|共识|微服务|集群|负载均衡|高可用|容错|限流|熔断|消息队列|缓存策略|数据库事务|事务隔离|索引优化|分库分表|幂等|Raft|Paxos|Kubernetes/giu,
      /\b(?:concurren(?:t|cy)|multi-?thread(?:ed|ing)?|distributed|consensus|raft|paxos|microservices?|kubernetes|load balanc(?:er|ing)|high availability|message queue|sharding|idempoten(?:t|cy)|transaction isolation|cache invalidation|rate limit(?:er|ing))\b/giu,
    ],
  },
  {
    id: 'security',
    weight: 2,
    patterns: [
      /安全漏洞|安全审计|渗透测试|漏洞扫描|越权|注入攻击|XSS|CSRF|SSRF|权限提升|提权|加密(?:算法|方案|协议)?|解密|密码学|签名验证|认证授权|OAuth|JWT|零信任|威胁建模/giu,
      /\b(?:security (?:audit|review|issue|vulnerabilit(?:y|ies)|risk)|vulnerabilit(?:y|ies)|penetration test(?:ing)?|xss|csrf|ssrf|privilege escalation|cryptograph(?:y|ic)|encryption|authentication|authorization|threat model(?:ing)?|exploit)\b/giu,
    ],
  },
  {
    id: 'research',
    weight: 2,
    patterns: [
      /论文|文献综述|研究设计|实验设计|假设检验|显著性检验|统计推断|回归分析|机器学习|深度学习|神经网络|模型训练|预训练|微调|损失函数|梯度下降|反向传播|强化学习|数学建模|博弈论|机制设计|物理题|化学题/giu,
      /\b(?:paper|thesis|literature review|research design|experimental design|hypothesis test(?:ing)?|statistical inference|regression analysis|machine learning|deep learning|neural networks?|fine[- ]tun(?:e|ing)|gradient descent|backpropagation|reinforcement learning|game theory|mathematical modeling)\b/giu,
    ],
  },
  {
    // Predictive reasoning and traditional divination: these requests ask for
    // a calculated interpretation of a chart / trend, not a mechanical lookup.
    // Triggered by real Qwen logs where "看一下近几年的运势" used to be sent
    // to the model with thinking switched off because of the word "看一下".
    id: 'forecast',
    weight: 2,
    patterns: [
      /运势|命理|命盘|命宫|八字|四柱|紫[微薇]|斗数|生辰|五行|占卜|卜卦|解卦|卦象|起卦|摇卦|六爻|塔罗|风水|相面|手相|面相|星盘|本命盘|流年|大运|小运|吉凶|趋吉避凶|择日|合婚|推命|算命|看相|玄学|术数|占星|推演|推算|预测|预判|预卜/giu,
      /\b(?:astrology|horoscope|natal chart|birth chart|bazi|zi wei|fortune[- ]?tell(?:ing)?|tarot|divination|i[- ]?ching|hexagram|prognosticat(?:e|ion)|predict(?:ion|ive)?|foresee|foresight|(?:financial|sales|demand|revenue|market|trend)\s+forecast(?:ing)?)\b/giu,
    ],
  },
  {
    // Asking for advice / what to watch out for is a small judgement call on
    // its own (low); combined with a heavy domain it pushes the request over
    // the "high" threshold.
    id: 'advice',
    weight: 1,
    patterns: [
      /要注意(?:什么|哪些|哪些方面)?|注意什么|该不该|值不值得|要不要|怎么选(?:择)?|如何选择|怎么办|如何应对|怎么应对|怎么解决|如何解决|有什么建议|给(?:点|个|一些)?建议|建议一下|如何规划|怎么规划|规划一下|怎么开始|从哪(?:里|儿)?开始|如何入手/gu,
      /\b(?:what should i (?:do|watch out for|consider|choose)|should i\b|what to watch out for|any (?:advice|suggestions?)|how (?:should|do|can) i (?:choose|plan|start|handle|deal with|approach))\b/giu,
    ],
  },
  {
    id: 'why',
    weight: 1,
    patterns: [
      /为什么|为何|怎么会|究竟是什么/gu,
      /\bwhy\b/giu,
    ],
  },
  {
    id: 'quality',
    weight: 1,
    patterns: [
      /一步一步|一步步|分步(?:讲解|说明|推导|分析)|详细(?:说明|解释|分析|讲解|阐述|论证|步骤|方案|过程|介绍|推演|推理|预测|研究|评估|对比|梳理|规划|设计)|全面(?:分析|评估|考虑|梳理|总结|研究|规划|设计)|系统(?:地)?(?:分析|梳理|学习|讲解|设计|评估)|严谨|严密|深入(?:浅出)?(?:地)?(?:讲解|解释|分析|研究|探讨)|透彻|完整(?:方案|流程|步骤|分析|代码)|多角度|多方面|多维度|综合考虑|约束条件|多个要求|务必准确|不能有错/gu,
      /\b(?:step[- ]by[- ]step|in detail|detailed (?:explanation|analysis|plan|steps)|thorough(?:ly)?|rigorous(?:ly)?|comprehensive|from first principles|consider all|multi[- ]step|constraints?|double[- ]check)\b/giu,
    ],
  },
]

// Strong light tasks are transformations: their payload may be large or
// technical, yet little deliberation is needed. They get `off` when no heavy
// signal is found in the instruction itself.
const LIGHT_SIGNALS = [
  {
    id: 'translate',
    weight: 2,
    strong: true,
    contentSensitive: false,
    patterns: [
      /翻译|译成|译为|英译中|中译英|汉译英|英译汉/gu,
      /\b(?:translate|translation|translate this|translate the following)\b/giu,
    ],
  },
  {
    id: 'summarize',
    weight: 2,
    strong: true,
    contentSensitive: false,
    patterns: [
      /总结|摘要|概括|提炼(?:要点|一下)?|归纳(?:一下)?|tl;?\s*dr/giu,
      /\b(?:summar(?:ize|ise|y)|overview of|key points|highlights?)\b/giu,
    ],
  },
  {
    id: 'rewrite',
    weight: 2,
    strong: true,
    contentSensitive: false,
    patterns: [
      /润色|改写|重写|精简|缩写|校对|错别字|改错别字|格式化|排版|规范化|转成\s*(?:json|yaml|markdown|表格|csv)|转换为\s*(?:json|yaml|markdown|表格|csv)|转换成\s*(?:json|yaml|markdown|表格|csv)|(?:语法|拼写|用词|标点)(?:错误|问题)|语病|病句|(?:改|修改|调整)(?:得|成|为)?(?:更)?(?:正式|口语化?|书面化?|简洁|简短|通顺|自然|礼貌|委婉|通俗|易懂|流畅|地道|专业|友好)/giu,
      /\b(?:rewrite|polish|proofread|format (?:this|the|it)|pretty[- ]print|convert (?:this|it|the)|fix (?:the )?(?:typos?|spelling|formatting|indentation)|typos?)\b/giu,
    ],
  },
  {
    id: 'writing',
    weight: 2,
    strong: true,
    contentSensitive: false,
    patterns: [
      /写(?:一封|一篇|一段|一份|一条|一个|个|首)?\s*[^，。！？\n]{0,16}?(?:邮件|信件|一封信|封信|写信|感谢信|道歉信|辞职信|推荐信|请假信|文章|文案|作文|诗|诗歌|故事|祝福语|通知|公告|简历|周报|日报|标题|名字|标语|朋友圈|小红书|推文|帖子|情书|演讲稿|发言稿|主持词)(?![\s\S]{0,8}?(?:程序|脚本|代码|函数|插件|工具|应用|网站|服务|接口|API|模块|算法|系统|游戏|机器人|生成器))|起草|做一首诗|对联/gu,
      /\b(?:write (?:a|an|the) (?:email|letter|essay|poem|story|post|article|copy|resume|cv|report|message|tweet|caption)|draft (?:a|an|the) )\b/giu,
    ],
  },
  {
    id: 'small-edit',
    weight: 2,
    strong: true,
    contentSensitive: false,
    patterns: [
      /(?:改|修改|修正|修|fix|correct|change)[^。！？\n]{0,10}(?:错别字|拼写|typo|标点|格式|缩进|空格|大小写|注释|名字|名称|路径)|(?:重命名|改名|rename)\b/giu,
    ],
  },
  {
    id: 'retrieval',
    weight: 2,
    strong: true,
    contentSensitive: true,
    patterns: [
      /读取|读一下|打开(?:文件|目录|文件夹|配置|日志|代码)?|显示内容|打印(?:内容|出来)?|列出(?:文件|目录)?|列一下|目录结构|文件列表|git\s+(?:status|log|diff|show|branch)|(?:看一眼|看一下|看看|看下|查看)\s*(?:文件|目录|文件夹|日志|配置|代码|源码|文档|表格|路径|端口|进程|状态|输出|结果|版本|依赖|界面|页面|图片?|附件)/gu,
      /\b(?:read (?:the |this |that )?(?:file|contents?|config)|show (?:me )?(?:the )?(?:file|contents?)|list (?:the )?(?:files|directory|folder)|open (?:the |this )?(?:file|folder|directory)|cat\b|grep\b|find\b|search for|git (?:status|log|diff|show|branch))\b/giu,
    ],
  },
  {
    // Generic "have a look" is a weak, light hint, NOT proof that the task is
    // mechanical retrieval: "帮我看看这段代码" or "看一下运势" still need a
    // little (or a lot of) thinking. A large pasted payload promotes it via
    // the `large-context` rule below.
    id: 'inspect',
    weight: 1,
    strong: false,
    contentSensitive: true,
    patterns: [
      /看看|看一下|看下|查看|瞧瞧|检查(?:一下)?|审视|过目/gu,
      /\b(?:take a look|have a look|look at|check (?:this|the|it))\b/giu,
    ],
  },
];

// Weak light signals: simple definitions, short factual questions, explicit
// brevity requests. They only yield `low` (brief thinking) when alone, and
// never override any heavy signal.
const WEAK_LIGHT_SIGNALS = [
  {
    id: 'simple-explain',
    weight: 1,
    patterns: [
      /什么是|是什么|是谁|谁是|叫什么|什么意思|的含义|的定义|解释(?:一下)?|介绍一下|简介|现在几点|今天(?:是)?(?:几号|星期几|周几|什么日子)|今年是哪一?年/gu,
      /\b(?:what is|what's|who is|who was|define|definition of|meaning of|explain briefly|tell me about)\b/giu,
    ],
  },
  {
    id: 'brief',
    weight: 1,
    patterns: [
      /简短地?|简要(?:地)?|简单(?:说|回答|介绍|讲讲)|一句话|几个字|直接回答|直接说|直接给(?:出)?答案|只(?:需要|要)?(?:回答|答案|结论|结果)|不要解释|无需解释|不用解释|省流|不超过\s*\d+\s*(?:字|词|句)/gu,
      /\b(?:briefly|short answer|one[- ](?:word|line|sentence) answer|in one sentence|just (?:answer|tell me|say)|no explanation|keep it short)\b/giu,
    ],
  },
]

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/**
 * Join the text blocks of a message. Non-text blocks (thinking, images, tool
 * calls, …) are ignored.
 * @param {unknown} content - string or content-block array.
 * @returns {string}
 */
export function extractText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') out += block.text
  }
  return out
}

/**
 * Remove harness-injected context wrappers that are not the human's words.
 * @param {string} raw
 * @returns {string}
 */
export function cleanHumanText(raw) {
  let text = typeof raw === 'string' ? raw : ''
  text = text.replace(/<(system-reminder|memory-share|environment_details|available_skills|skill_content)\b[^>]*>[\s\S]*?<\/\1>/giu, ' ')
  text = text.replace(/<\/?(?:system-reminder|memory-share)\b[^>]*>/giu, ' ')
  return text.replace(/\r\n/g, '\n').trim()
}

/**
 * Split fenced code blocks out of prose. Returns the prose (for intent
 * keywords) and the amount of code (for context-size heuristics).
 * @param {string} text
 * @returns {{ prose: string, codeChars: number }}
 */
export function splitFences(text) {
  let codeChars = 0
  const prose = text.replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, (block) => {
    codeChars += block.length
    return ' '
  })
  return { prose, codeChars }
}

function lastIndexOfAny(patterns, text) {
  let last = -1
  for (const re of patterns) {
    re.lastIndex = 0
    for (const m of text.matchAll(re)) {
      last = Math.max(last, m.index + m[0].length)
    }
  }
  return last
}

function pickDirective(text) {
  const candidates = []
  for (const [id, patterns, priority] of [['fast', FAST_DIRECTIVES, 1], ['deep', DEEP_DIRECTIVES, 2], ['max', MAX_DIRECTIVES, 3]]) {
    const spans = []
    for (const re of patterns) {
      re.lastIndex = 0
      for (const m of text.matchAll(re)) {
        if (m[0].length > 0) spans.push({ start: m.index, end: m.index + m[0].length })
      }
    }
    if (spans.length === 0) continue
    // The last directive wins. When two directives end at the same spot the
    // longer one wins, so "别深入思考了" is read as a fast directive rather
    // than as the nested "深入思考" (and "关闭深度思考" as fast, not max).
    const best = spans.reduce((a, b) => (b.end > a.end || (b.end === a.end && (b.end - b.start) > (a.end - a.start))) ? b : a)
    candidates.push({ id, priority, ...best })
  }
  if (candidates.length === 0) return undefined
  candidates.sort((a, b) => b.end - a.end || (b.end - b.start) - (a.end - a.start) || b.priority - a.priority)
  return candidates[0]
}

function collectHits(signals, text) {
  const hits = []
  for (const signal of signals) {
    let match
    for (const re of signal.patterns) {
      re.lastIndex = 0
      const m = re.exec(text)
      if (m) { match = m[0].trim().slice(0, 48); break }
    }
    if (match !== undefined) {
      hits.push({
        id: signal.id,
        weight: signal.weight,
        match,
        ...(signal.strong === undefined ? {} : { strong: signal.strong, contentSensitive: signal.contentSensitive }),
      })
    }
  }
  return hits
}

function clipForMatch(text) {
  if (text.length <= 16000) return text
  // Keep both ends: instructions usually lead, pasted payloads trail.
  return `${text.slice(0, 10000)}\n${text.slice(-5000)}`
}

function makeResult(effort, reasons, fields) {
  return {
    effort,
    reasons: [...new Set(reasons)],
    heavyScore: fields.heavyScore,
    lightScore: fields.lightScore,
    heavyHits: fields.heavyHits,
    lightHits: fields.lightHits,
    toolResults: fields.toolResults ?? 0,
    toolErrors: fields.toolErrors ?? 0,
    assistantSteps: fields.assistantSteps ?? 0,
    promptChars: fields.promptChars ?? 0,
    preview: fields.preview ?? '',
  }
}

/**
 * Classify one human prompt in isolation.
 * @param {string} rawText - the human's message text.
 * @param {{ autoXHighScore?: number, minEffort?: string, maxEffort?: string }} [config]
 * @returns {ReturnType<typeof makeResult> | null} null when there is no text.
 */
export function classifyText(rawText, config = {}) {
  const result = classifyTextRaw(rawText, config)
  return result ? applyClamp(result, config) : null
}

/**
 * Apply the configured effort floor / ceiling to an automatically chosen
 * level. The ceiling wins when minEffort is higher than maxEffort. Manual
 * profile levels that never reach the router are unaffected.
 * @param {ReturnType<typeof makeResult>} result
 * @param {{ minEffort?: string, maxEffort?: string }} [config]
 */
export function applyClamp(result, config = {}) {
  const minIndex = LEVELS.includes(config.minEffort) ? LEVELS.indexOf(config.minEffort) : 0
  const maxIndex = LEVELS.includes(config.maxEffort) ? LEVELS.indexOf(config.maxEffort) : LEVELS.length - 1
  const floor = Math.min(minIndex, maxIndex)
  const ceiling = maxIndex
  const current = LEVELS.indexOf(result.effort)
  if (current > ceiling) {
    return { ...result, effort: LEVELS[ceiling], reasons: [...new Set([...result.reasons, 'clamp:max'])] }
  }
  if (current < floor) {
    return { ...result, effort: LEVELS[floor], reasons: [...new Set([...result.reasons, 'clamp:min'])] }
  }
  return result
}

function classifyTextRaw(rawText, config = {}) {
  const cleaned = cleanHumanText(rawText)
  if (!cleaned) return null
  const autoXHighScore = Number.isFinite(config.autoXHighScore) ? config.autoXHighScore : 7
  const flat = cleaned.replace(/\s+/g, ' ').trim()
  const { prose, codeChars } = splitFences(cleaned)
  const preview = prose.replace(/\s+/g, ' ').trim().slice(0, 160)
  const base = { heavyScore: 0, lightScore: 0, heavyHits: [], lightHits: [], promptChars: flat.length, preview }

  if (TRIVIAL_RE.test(flat)) return makeResult('off', ['trivial-chat'], base)

  const directive = pickDirective(flat)
  const matchText = clipForMatch(prose)
  const heavyHits = collectHits(HEAVY_SIGNALS, matchText)
  const lightHits = collectHits([...LIGHT_SIGNALS, ...WEAK_LIGHT_SIGNALS], matchText)
  const heavySignalHits = heavyHits
  const strongLightHits = lightHits.filter(h => h.strong === true)
  const contentOnlyLight = lightHits.length > 0 && lightHits.every(h => h.contentSensitive === true)

  let heavyScore = heavyHits.reduce((n, h) => n + h.weight, 0)
  const lightScore = lightHits.reduce((n, h) => n + h.weight, 0)
  const reasons = []

  // Large payload with only "look at this" style instructions: not a simple
  // retrieval after all — treat as analysis-worthy context.
  if (heavyScore === 0 && contentOnlyLight && (codeChars > 200 || prose.length > 300)) {
    heavyScore += 2
    reasons.push('large-context')
  } else if (heavyScore > 0 && prose.length > 400 && strongLightHits.length === 0) {
    heavyScore += 1
    reasons.push('long-prompt')
  }

  const fields = { ...base, heavyScore, lightScore, heavyHits: heavySignalHits, lightHits }

  if (directive?.id === 'fast') return makeResult('off', ['directive:fast', ...reasons], fields)
  if (directive?.id === 'max') return makeResult('xhigh', ['directive:max', ...reasons], fields)
  if (directive?.id === 'deep') {
    const effort = heavyScore >= 4 ? 'xhigh' : 'high'
    return makeResult(effort, ['directive:deep', ...reasons], fields)
  }

  reasons.push(...heavyHits.map(h => `heavy:${h.id}`), ...lightHits.map(h => `light:${h.id}`))
  let effort
  if (heavyScore >= 2) effort = heavyScore >= autoXHighScore ? 'xhigh' : 'high'
  else if (heavyScore === 1) effort = 'low'
  else if (strongLightHits.length > 0) effort = 'off'
  else if (lightHits.length > 0) effort = 'low'
  else effort = FALLBACK_EFFORT
  if (directive?.id === undefined && reasons.length === 0) reasons.push('no-signal')
  return makeResult(effort, reasons, fields)
}

/**
 * True when the text is only a continuation nudge ("继续", "continue", "重试").
 * @param {string} rawText
 * @returns {boolean}
 */
export function isContinuation(rawText) {
  return CONTINUATION_RE.test(cleanHumanText(rawText))
}

// ---------------------------------------------------------------------------
// Tool-result failure detection
// ---------------------------------------------------------------------------

const TOOL_FAILURE_PATTERNS = [
  /\b(?:traceback \(most recent call last\)|panicked at|assertionerror|referenceerror|typeerror|syntaxerror|rangeerror|enoent|eacces|eperm|segmentation fault|core dumped|command not found|is not recognized as an internal or external command|permission denied|timed out|timeout exceeded)/iu,
  /\b(?:npm err!|fatal:|error:)/iu,
  /^\s*(?:error|exception|fatal|fail(?:ed)?)\b[:\s]/imu,
  /\b(?:exit(?:ed)?(?: with)? (?:code|status)|returned (?:exit )?code|exit code)\s*[:=]?\s*[1-9]\d*/iu,
  /\b[1-9]\d*\s+(?:failed|failing|errors?)\b/iu,
  /\b(?:tests?|build|command|script|process)\s+(?:failed|exited with errors)\b/iu,
  /^\s*(?:FAIL|FAILED|✗|×|❌)\b/mu,
  /(?:^|\n)\s*(?:错误|报错|异常|失败)\s*[:：]/mu,
  /(?:执行|运行|命令|构建|测试)(?:失败|出错|异常)/u,
  /退出码\s*[:：]?\s*[1-9]/u,
  /非零退出/u,
  /"(?:ok|success)"\s*:\s*false\b/iu,
  /"(?:isError|error)"\s*:\s*(?:true|".+?")/iu,
]

/**
 * Heuristically decide whether one tool result reports failure.
 * @param {any} message - a role:'tool' request message.
 * @returns {boolean}
 */
export function detectToolFailure(message) {
  if (!message || message.role !== 'tool') return false
  if (message.isError === true) return true
  const text = extractText(message.content).trim()
  if (!text) return false
  const probe = `${text.slice(0, 400)}\n${text.slice(-1500)}`
  return TOOL_FAILURE_PATTERNS.some(re => re.test(probe))
}

// ---------------------------------------------------------------------------
// Message-level decision
// ---------------------------------------------------------------------------

function humanTextOf(message) {
  if (!message || message.role !== 'user') return ''
  return cleanHumanText(extractText(message.content))
}

function isHumanMessage(message) {
  if (!message || message.role !== 'user') return false
  const kind = message.source?.kind
  return kind === undefined || kind === 'user'
}

function findLastHumanIndex(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isHumanMessage(messages[i]) && humanTextOf(messages[i])) return i
  }
  return -1
}

/**
 * Decide the reasoning effort for one model request.
 * @param {{ messages?: any[], purpose?: string }} options - DSH GenerateOptions (read-only).
 * @param {{ autoXHighScore?: number, minEffort?: string, maxEffort?: string }} [config]
 * @returns {ReturnType<typeof makeResult> | null} null when no human text is available.
 */
export function decide(options, config = {}) {
  const messages = Array.isArray(options?.messages) ? options.messages : []
  let humanIndex = findLastHumanIndex(messages)
  if (humanIndex < 0) return null

  let humanText = humanTextOf(messages[humanIndex])
  let continuation = false
  if (isContinuation(humanText)) {
    continuation = true
    // "继续" carries its meaning from the previous human task.
    let picked = ''
    for (let i = humanIndex - 1; i >= 0; i--) {
      if (!isHumanMessage(messages[i])) continue
      const prior = humanTextOf(messages[i])
      if (!prior || isContinuation(prior)) continue
      picked = prior
      break
    }
    if (!picked) {
      const steps = messages.slice(humanIndex + 1).filter(m => m?.role === 'assistant').length
      return applyClamp(makeResult('low', ['continuation-no-context'], {
        heavyScore: 0, lightScore: 0, heavyHits: [], lightHits: [],
        promptChars: humanText.length, preview: humanText.slice(0, 160), assistantSteps: steps,
      }), config)
    }
    humanText = picked
  }

  const analysis = classifyText(humanText, config)
  if (!analysis) return null
  const after = messages.slice(humanIndex + 1)
  const assistantSteps = after.filter(m => m?.role === 'assistant').length
  const toolMessages = after.filter(m => m?.role === 'tool')
  const toolErrors = toolMessages.filter(m => detectToolFailure(m)).length

  const fields = {
    heavyScore: analysis.heavyScore,
    lightScore: analysis.lightScore,
    heavyHits: analysis.heavyHits,
    lightHits: analysis.lightHits,
    toolResults: toolMessages.length,
    toolErrors,
    assistantSteps,
    promptChars: analysis.promptChars,
    preview: analysis.preview,
  }

  if (toolMessages.length === 0) {
    const reasons = continuation ? ['continuation', ...analysis.reasons] : analysis.reasons
    return applyClamp(makeResult(analysis.effort, reasons, fields), config)
  }

  const base = analysis.effort
  const mustThinkHard = base === 'high' || base === 'xhigh'
  if (toolErrors > 0) {
    let effort
    if (base === 'xhigh') effort = 'xhigh'
    else if (base === 'high') effort = 'high'
    else if (toolErrors >= 2) effort = 'high'
    else effort = 'low'
    const switchReason = effort === base ? 'tool-error:kept' : `tool-error:${base}->${effort}`
    const reasons = [...(continuation ? ['continuation'] : []), ...analysis.reasons, switchReason]
    return applyClamp(makeResult(effort, reasons, fields), config)
  }

  // Successful tool output: keep the task's base level. A heavy task still
  // needs its reasoning after reading files; a mechanical lookup does not.
  return applyClamp(makeResult(base, [...(continuation ? ['continuation'] : []), ...analysis.reasons, mustThinkHard ? 'tool-ok:kept-think' : 'tool-ok:kept-light'], fields), config)
}

// ---------------------------------------------------------------------------
// Plugin config
// ---------------------------------------------------------------------------

function defaultLogFile() {
  if (process.env.DSH_THINK_ROUTER_LOG) return process.env.DSH_THINK_ROUTER_LOG
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return `${home.replace(/[\\/]+$/, '')}/.dsh/think-router.jsonl`.replace(/\\/g, '/').replace(/\//g, (process.platform === 'win32' ? '\\' : '/'))
}

/** Built-in defaults; override fields with a `config:` block in cordis.patch.yml. */
export const DEFAULTS = Object.freeze({
  enabled: true,
  providers: Object.freeze(['qwen4-uncensored', 'qwen4-local', 'qwen4-lan', 'strata-local']),
  models: Object.freeze([]),
  triggerEffort: 'high',
  autoXHighScore: 7,
  minEffort: 'off',
  maxEffort: 'xhigh',
  log: true,
  logFile: '',
  maxLogBytes: 2 * 1024 * 1024,
  debugPreview: false,
})

/**
 * Merge caller config over the built-in defaults.
 * @param {unknown} config
 * @returns {object}
 */
export function resolveConfig(config) {
  const source = config && typeof config === 'object' ? config : {}
  const stringArray = (value, fallback) => Array.isArray(value) && value.every(v => typeof v === 'string') && value.length > 0
    ? [...value]
    : [...fallback]
  let triggerEffort = DEFAULTS.triggerEffort
  if (source.triggerEffort === null) triggerEffort = null
  else if (typeof source.triggerEffort === 'string' && source.triggerEffort.length > 0) triggerEffort = source.triggerEffort
  const autoXHighScore = Number.isFinite(source.autoXHighScore) && source.autoXHighScore > 0
    ? source.autoXHighScore
    : DEFAULTS.autoXHighScore
  const maxLogBytes = Number.isFinite(source.maxLogBytes) && source.maxLogBytes > 0
    ? source.maxLogBytes
    : DEFAULTS.maxLogBytes
  const minEffort = LEVELS.includes(source.minEffort) ? source.minEffort : DEFAULTS.minEffort
  const maxEffort = LEVELS.includes(source.maxEffort) ? source.maxEffort : DEFAULTS.maxEffort
  return {
    enabled: source.enabled !== false,
    providers: stringArray(source.providers, DEFAULTS.providers),
    models: Array.isArray(source.models) ? source.models.filter(v => typeof v === 'string') : [],
    triggerEffort,
    autoXHighScore,
    minEffort,
    maxEffort,
    log: source.log !== false,
    logFile: typeof source.logFile === 'string' && source.logFile.length > 0 ? source.logFile : defaultLogFile(),
    maxLogBytes,
    debugPreview: source.debugPreview === true,
  }
}
