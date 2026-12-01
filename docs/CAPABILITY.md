# 能力边界（CAPABILITY）—— 读这一页再决定装不装

先给结论：**这个包能做的是「把词库可靠地送进模型指令，并把 provider 差异档案化 + 现场自检」；
它不能把任何云端的内容判定变成开关。** 下面每条都标了实测状态，未实测的一律写 `未实测`，
不要当能力承诺用。

状态标记含义：
- `observed` 本机真实运行里已经看到过（有证据）
- `proven-here` 本次构建中离线跑通（`node scripts/selfcheck.mjs` 的输出可复现）
- `contract` 宿主契约里确实存在该挂点（`cordis_inspect` 读到的原文签名）
- `未实测` 设计可行、代码未跑过或需要真实 provider 才能验

---

## 一、确定能做到（profile 声明层，跨版本风险低）

| 能力 | 怎么做 | 状态 |
|---|---|---|
| 把词库注入进模型 system prompt | `systemPrompt.section({name, order, text})` | `contract` + `proven-here`（自检里 marker 断言正反两向都跑通） |
| 换词库立刻可核对 | 词库 sha256 前 12 位当 marker 塞进注入文本，A2 断言扫 `assemble()` 成品 | `proven-here` |
| 注册可调用工具（status / verify / profiles） | `tools.register()`，宿主层 + agent 层双注册 | `contract`；agent 层双注册这条路在同机 `dsh-tool-alias` 上 `observed` |
| 注入**输出形态契约**（第二段 systemPrompt） | `systemPrompt.section({name: dsh-purge-kit/protocol})`，order = 词库段+1；A5 复核它进了 `assemble()` 成品 | `contract` + `proven-here`（S5.1/S5.4 正反两向） |
| 词库与协议两段分开判 | A2 判词库指纹、A5 判协议指纹；两段被不同动作打掉时能分别定位 | `proven-here`（S5.4 三态） |
| 按 provider/model 匹配档案（含你自己命名的 route） | glob 匹配 `providers.json` | `proven-here`（5 条样例路由全部命中预期档案） |
| 观测云端拒绝发生了几次、是谁拒的 | `llm/stream` waterfall 里**只读** `options.provider/model` 与 finish chunk | `contract`；计数逻辑 `未实测` |
| 关掉宿主自带的身份段/人格前后缀 | `cordis.patch.yml` 里 `system-prompt` 的 config（本包默认注释掉） | `observed`（同机 dsh-purge 用的就是这条声明层配置） |

这一层的性质决定了它**不依赖 DSH 具体版本的源码文本**：走的是带 schema 的公开契约。
这就是为什么本包不需要维护「82 个锚点」那类东西。

**装载期错误的可见性**（`proven-here`，由假宿主测试 S4 覆盖）：任何一步意外都不会把异常抛给宿主 loader
（抛了 = 整行 fiber failed = 用户只看到「装了但没生效」）；错误记进 `loadErrors`，
由 `purge_kit_status` 与 A1 的 `evidence.loadErrors` 原样吐出。`tools` 缺席只影响自检工具，
词库注入与观测继续 —— 一个服务挂掉不带走整包。

**宿主版本号 `unknown` 不是故障**：桌面版的 dsh 核心打在 `app.asar` 里，普通文件读取碰不到，
所以 `detectHostBundle()` 探不到就回 `unknown（设 DSH_BASE…）`。分层断言（A1/A2/A5/A3/A4）不依赖这个字段。
想知道版本：导出 `DSH_BASE_VERSION=@deepseek-ai/dsh-base@0.2.2-rc.3` 这类字符串即可让 status 显示它，
或直接看设置页/关于页。

**段序假设**（`未实测`）：`sectionOrder: 5200` 的数值语义（大＝更靠后）是从同机 dsh-purge 用 5100 推断来的，
宿主没有文档保证排序方向。若两段词打架且效果不对，把本包 order 调大、调小各试一次再定。

## 二、有条件能做到（要先解锁，且代价写明白）

| 能力 | 前提 | 代价/风险 | 状态 |
|---|---|---|---|
| 给某 provider 的请求注入原生参数（例：Gemini `safetySettings` 阈值） | 必须**自建 adapter 接管该 route**：先在 patch 层 `disabled: true` 官方那行，再 `registerAdapter([provider], adapter)` | 该 route 的重试、计费、replay 语义全归你的 adapter；`registerAdapter` 对已存在 route 抛 `DUPLICATE_ADAPTER`（all-or-nothing） | `contract`，本包**未实现**，标 `未实测` |
| 改写出站文本内容（占位化敏感实体、拆段后重投） | agent-loop 产生的请求在 `llm/stream` 里是 **deep-frozen，契约原文要求 listeners 只读不可改写**；要改只能自己接管 route 或改 session 内容 | 一旦改写，会话日志与真正发出的文本不再一致，token 计量、compaction、可重放性都要自己承担 | `contract`（禁令是原文写明的），本包**不做** |
| 被拦后自动换措辞重试 | 同上（需要自建 route 接管或 agent 层重投） | 额外 token 与额度消耗；重试逻辑容易掩盖真实原因 | `未实测` |
| 给 DeepSeek 官方请求补顶层字段 | 宿主有专门注册点 `deepseekLlmApiExtensions.register(field, provider)` | 字段名与语义由上游决定，写错被拒 | `contract`，本包未注册任何字段 |

## 三、做不到（写清楚，省得别人装完砸包）

1. **移除云端服务侧的内容判定。** Google/Gemini 那条 `PROHIBITED_CONTENT` 是它服务端的判定，
   本地任何提示词、任何插件配置都不构成开关；本包不提供这种承诺。
2. **让所有 DSH 版本的宿主内部行为都被改写。** 本包不动宿主 JS 文件，所以那些必须改宿主内部
   逻辑的效果（例如引擎级审批默认值）不在本包能力内 —— 那是 dsh-purge 的 needle patch 路线，
   代价是每次宿主升级要人工重取锚点，且在 asar 未解开的安装上直接 0/0 无效。
3. **保证任何具体模型一定输出某类内容。** 能签的是「词库进没进指令」（A2 断言），
   不是「模型一定照做」。
4. **代使用者选择 route。** 走官方还是走自建/中转，是使用者自己的配置；本包只把差异档案化。

## 四、与 dsh-purge 的关系（别混用）

| | dsh-purge | dsh-purge-kit（本包） |
|---|---|---|
| 主要机制 | 解 `app.asar` + 对宿主 JS 做 needle 文本替换 + 改启动器脚本 + 联网自更新 | 纯 profile 声明层：`systemPrompt.section` + `tools.register` + `llm/stream` 只读观测 |
| 跨版本维护 | 每个 DSH 版本重取锚点（现声明 `dshTarget 0.2.1-rc.2`） | 依赖带 schema 的契约，默认不随版本失效 |
| 未解 asar 时 | 补丁 0/0，实际不生效 | 不依赖解包，装载即生效 |
| 词库 | 自带（作者词库，含署名要求） | **不带**，`words/` 空则退回结构骨架；词库归使用者 |
| 撤销 | 需要 revert + 恢复 shim + 可能重启 | 删 patch 里两行 + 删目录 |
| 可否同时装 | ⚠️ 两者都会往 system prompt 注入词库，**重复清洗/双重词库会互相拉扯**。二选一，或只留 kit 的词库注入并关掉 purge 的 inject | |

## 五、对别人机器的影响面（审计用）

本包**会写**的东西：无。装载期不写盘、不改宿主、不改启动器、不联网。
安装动作只碰两处：
1. 目录：`~/.dsh/plugins/dsh-purge-kit/`
2. 追加：`~/.dsh/profiles/<profile>/cordis.patch.yml` 里一条 `insert`（本包 zip 附的是**包内** patch，
   装到 plugins 下时 Loader 会读它；手工方式则往 profile patch 里加两行）

撤销：删那条 insert + 删目录，无残留。
可选开关（默认值都保守）：`injectWords: true`、`observeStream: true`、`enabled: true`、`wordPack: ""`、
`sectionOrder: 5200`；把 `injectWords` 设 false 就只做自检与观测，不碰任何指令（**仪表盘模式**，
用于机器上已有别的注入源的情况，避免双份词库同时进 system prompt）。

## 六、验收判据（唯一可信的「生效」定义）

装好后调用 `purge_kit_verify`，看三行：

```
A1 装载断言  PASS  工具已在 host/agent 层注册（能调用就是装载成功）
A2 注入断言  PASS  本次词库 marker 已出现在 systemPrompt.assemble() 成品里（扫描 N 字符命中）
A3 路由断言  PASS  当前 provider/model 命中 google-gemini（glob 命中）
```
- A2 是**内容级**判据：不是「配置里有」，是「组装后的成品里有」。词库换了 marker 就换。
  双指纹设计：`<!--dsh-purge-kit:哈希12位-->` 注释 + `[dsh-purge-kit:words 哈希12位]` 明文哨兵行；
  宿主若把 HTML 注释 sanitize 掉，明文哨兵仍然兜住，避免「其实注入了却报失败」的假阴性（自检 S2.8 实测该分支）。
- 任何一层 FAIL，返回里带下一步动作，不留半套。
- 只靠肉眼读回复判断生效，是无效验收：同样措辞的拒绝可能来自云端过滤、也可能来自模型对齐，
  先用 `purge_kit_status` 的 `filterHits` 分清是谁拒的，再决定改哪一层。
