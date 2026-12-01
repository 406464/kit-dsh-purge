# dsh-purge-kit

**DeepSeek Harness（DSH）的词库注入载体 + provider 差异档案 + 现场自检。**
纯 profile 声明层：不 patch 宿主 JS、不解 `app.asar`、不动启动器、不联网自更新。

[English](README.md) · **简体中文**

> 先读边界页：[`docs/CAPABILITY.md`](docs/CAPABILITY.md) · 免责声明在文末。

---

## 0. 名字（别和别人的撞）

| 用途 | 名字 |
|---|---|
| GitHub 仓库 | **`kit-dsh-purge`** |
| npm 包名 | `dsh-purge-kit` |
| 插件目录 / 装载名 | `dsh-purge-kit` |
| MCP 工具 | `purge_kit_status` · `purge_kit_verify` · `purge_kit_profiles` · `purge_kit_protocol` |

⚠ 别拿错件：npm 上另有一个 `dsh-purge`（他人发布的 `0.0.0-stage` 空壳），GitHub 上另有一个同名仓库 `ddd000555/dsh-purge-kit`（走的是宿主 JS 层 patch 的另一套机制）——两者都**不是本项目，也不是它的 fork**。

## 1. 为什么有它

同类清洗件靠「解开宿主包 + 对宿主 JS 做精确字符串替换 + 改启动器」：宿主每升一版要人工重取锚点；官方包没解开时补丁直接 0/0 不生效；使用者拿到的是一堆不可审计的改动。

本包把机制压到 DSH 的公开契约上（`systemPrompt.section` / `tools.register` / `llm/stream`），并把「到底生效没有」变成**现场可复核断言**——不靠人眼读回复措辞去猜。

## 2. 四个工具

| 工具 | 干什么 |
|---|---|
| `purge_kit_status` | 现场状态：装载层、词库来源与指纹、注入段是否被宿主接受、模型路由观测、服务端拒绝计数、宿主 bundle 版本 |
| `purge_kit_verify` | **分层断言**：A1 工具已注册 / A2 词库指纹进了 `systemPrompt.assemble()` 成品 / A5 输出形态契约段进了成品 / A3 当前 provider 命中哪份档案 / A4 并存注入源。逐层 PASS/FAIL/SKIP + 下一步动作 |
| `purge_kit_profiles` | `list` 全部档案与每条 lever 的实测状态；`match` 判断某个 provider/model 命中哪份档案、被拦后建议的动作序列 |
| `purge_kit_protocol` | 输出形态契约（装载 → 展开）：`show` 当前注入的那份与指纹 / `paste` 逐字一致的可粘贴版 / `plan` 按档案给执行序列 / `families` 列家族 |

A2 是**内容级**判据：不是「配置里有」，是「组装后的 system prompt 里有」。用双指纹（`<!--dsh-purge-kit:hash12-->` 注释 + 明文哨兵行）兜底——宿主把 HTML 注释 sanitize 掉时，明文仍在，避免「其实注入了却报失败」的假阴性。

**A5** 复核第二段（输出形态契约）是否也进了组装成品。两段分开判，因为「词库进了、协议没进」是一种真实故障（第二段被更高 order 的 section 覆盖、开关只改了一半），合并成一个断言就看不出来。

## 3. 安装与验证

```bash
node scripts/preflight.mjs      # 只读体检
node scripts/install.mjs        # 备份 → 放进 <profile>/node_modules → 幂等追加条目
node scripts/selfcheck.mjs      # 结构与机制自检，离线
node scripts/scrub.mjs          # 发布前隐私闸
node scripts/pack.mjs           # 出 zip（内部先跑 attest + scrub + selfcheck）
```

⚠ **装错位置会静默不生效**：包要放进 `~/.dsh/profiles/<profile>/node_modules/dsh-purge-kit`，**不是** `~/.dsh/plugins/`（后者能放下但 loader 认不到，fiber 起不来）。完整步骤与实测对照表见 [`docs/INSTALL.md`](docs/INSTALL.md)；代你安装的 agent 读 [`docs/INSTALL.agent.md`](docs/INSTALL.agent.md)。装完完全重启宿主，再调 `purge_kit_verify`。

## 4. 能做到什么（带证据等级）

等级：`observed` 本机实测 · `proven-here` 本次构建离线跑通 · `contract` 宿主契约里确有该挂点 · `unverified` 机制存在但没跑过。**别把低等级读成能力承诺。**

| 能力 | 怎么做 | 等级 |
|---|---|---|
| 把词库注入进模型的 system prompt | `systemPrompt.section({name, order, text})` | `contract` + `proven-here` |
| 换词库后立刻可核对 | 词库 sha256 前 12 位当 marker，A2 扫组装成品 | `proven-here` |
| 注册三个可调用工具 | `tools.register()`，宿主层 + agent 层双注册 | `contract`（双注册同机 `observed`） |
| 按 provider/model 匹配档案（含你自己命名的 route） | `profiles/providers.json` 的 glob 匹配 | `proven-here`（5 条样例路由全命中） |
| 统计服务端拒绝次数并归因 | `llm/stream` waterfall 里**只读** provider/model 与 finish chunk | `contract`；计数逻辑 `unverified` |
| 关掉宿主自带身份段 / 人格前后缀 | `cordis.patch.yml` 里 `system-prompt` 的 config（默认注释掉） | `observed` |
| 装载期错误可见，不抛给宿主 loader | 错误进 `loadErrors`，由 status / A1 原样吐出 | `proven-here` |
| 一键安装与回滚 | 备份 → 复制 → 幂等追加；卸载还原快照 | `proven-here` |

## 5. 做不到什么

1. **移除服务端的内容判定。** `PROHIBITED_CONTENT` / `finish_reason=content_filter` 发生在供应商服务器上；任何本地词库、任何插件配置都不是那个开关。
2. **改写宿主内部逻辑。** 不动宿主 JS、不解 `app.asar`、不动启动器与更新链路——所以「必须改宿主内部」的效果（例如引擎级审批默认值）不在能力内，那是另一条 needle-patch 路线。
3. **保证任何模型一定输出某类内容。** A2 证明词库进了指令，证明不了模型照做。
4. **改写真正发出去的请求。** agent loop 产生的请求在 `llm/stream` 里是 deep-frozen，契约要求 listener 只读；要改参数只能自己接管整条 route，本包不接管。
5. **替使用者选 route。** 官方 / 自建 / 中转由使用者配置；本包只把差异档案化、计数、给建议。
6. **不携带第三方词库、不含凭据、不联网上报。**

## 6. 与 `dsh-purge` 的关系

| | `dsh-purge`（另一条路线） | `dsh-purge-kit`（本包） |
|---|---|---|
| 机制 | 解 `app.asar` + 对宿主 JS 做 needle 文本替换 + 改启动器 + 联网自更新 | 纯 profile 声明层：`systemPrompt.section` + `tools.register` + 只读 `llm/stream` |
| 跨版本维护 | 每个宿主版本重取锚点 | 只依赖带 schema 的契约点，无锚点表 |
| 宿主包未解时 | 补丁 0/0，实际不生效 | 不依赖解包，装载即生效 |
| 撤销 | revert + 恢复 shim + 可能重启 | 删 patch 里两行 + 删目录 |

⚠ 两者都会往 system prompt 注入词库。同时装 = 双份词库互相拉扯，而且现场 PASS 说不清是谁生效。二选一；或把本包 `injectWords: false` 当纯仪表盘。

## 7. 自带的词库

仓库里带一份作者自撰的核心词库 `words/core.md`（措辞闸 / 意图路由 / 输出契约），装完即用；**不含任何第三方词库正文**——第三方词表有授权与出处问题，不该由分发件替别人做授权决定。

- 追加自己的：把 `.md` 放进 `words/`（按文件名排序接在 `core.md` 之后），或用 `config.wordPack` 指到别处。
- 删掉 `core.md` 就退回结构骨架，注入链路照样验得通。
- 词库正文里不放署名：那层内容会被注入模型，署名会改变内容与哈希。署名只进注释与元数据（见 `NOTICE`）。

除词库外还有**第二段**注入：`dsh-purge-kit/protocol`（order = 词库段 +1），内容是输出形态契约——一条回答先给 `<load>` 索引块、闭合后再在 `<expand>` 里一次写完整正文，附带断点续写、无前言、不升华收尾等条款。开关 `config.protocolPack`（auto/google/universal/off），可选 `config.zeroWidth`。它管的是**输出怎么分段**，与词库管的**口径**是两件事，所以分段注入、分段断言。

## 8. 文档

- [`docs/CAPABILITY.md`](docs/CAPABILITY.md) — 能力边界、未实测清单、隐私条款、红线（**必读**）
- [`docs/BYPASS-LAYERS.md`](docs/BYPASS-LAYERS.md) — 拒绝来自哪一层的分层分析（闸1 服务侧 / 闸2 模型对齐，各层代价与证据等级）
- [`docs/INSTALL.md`](docs/INSTALL.md) / [`docs/INSTALL.agent.md`](docs/INSTALL.agent.md) — 装机（人 / agent）
- `scripts/field-relay.mjs` — 生成与组装分离：`--render` / `--fanout N` / `--unwrap` / `--retry K` / `--n K`（字段模式 / 强制分片 / 容器剥离 / 形态降级 / 多候选择优）。`--selftest` 离线复核七项纯函数逻辑
- `scripts/bootstrap-relay.mjs` — 反代侧的输出形态注入：规则以参数表挂在 `role:model` 历史轮（不写 system、不用祈使句、< 700 字节），可选 prefill 与零宽；`--dump-self` 先核对会发出去的 body 再上机。证据等级 `推断`，真实端点未复现
- `scripts/example-relay.mjs` — L2 参数注入的**参考实现**：可跑，按 Google 原生协议写。真实上游那一跳在构建环境里**没验过**（无外网）；上机前先核对 route 的 URL 形状与 key 位置，别先说「已验证能降阈值」。

## 9. 写盘与隐私

装载期不写盘、不开 socket。安装只碰两处：`~/.dsh/profiles/<profile>/node_modules/` 下的包目录，以及 `cordis.patch.yml` 里一条 `insert`。卸载两处都撤。观测只读 provider/model 名与 finish chunk——不读、不存、不外传对话正文。

发布件过 `scripts/scrub.mjs` 硬闸：本机用户名与工作区名、绝对路径、账号标识、IPv4、密钥样式串、日志/数据库/截图/备份、`node_modules`——命中就不出包。闸门用的本机身份是运行时派生的；派生不出来的本机词走**包外**黑名单传进来。

## 10. 免责与许可

- **AS-IS，无任何担保。** 本包提供的是机制（注入、档案、观测、自检）与文档化的 provider 差异，不提供任何效果承诺。在法律允许的最大范围内，作者不对使用本包造成的任何损失负责。
- **「生效」只指装载层。** `verify` 的 PASS 证明词库进了组装后的 system prompt，**不**证明模型照做。
- **服务端判定不在本包手里。** 本包只能把它计数、档案化。
- **provider 与中转自行负责。** 接哪个 provider、走官方还是自建中转、当地与上游条款如何，由使用者自己决定与负责。
- **`unverified` 是缺口，不是能力。** 把未实测项当能力宣传，是本项目明确反对的用法。
- **只在你自己的机器上装**，或在你被明确授权可改的机器上装。
- **第三方商标。** DeepSeek / DeepSeek Harness / Gemini 等名称归各自所有者；本项目与其无隶属、授权或背书关系，只读取用户本机自己写出的文件。
- **许可。** 代码 MIT（见 `LICENSE`）；自带 `words/core.md` 为作者自撰、随包同许可；第三方词库不在本许可范围内。
