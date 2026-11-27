# dsh-purge-kit

**DeepSeek Harness（DSH）的词库注入载体 + provider 差异档案 + 现场自检。**
纯 profile 声明层：不 patch 宿主 JS、不解 `app.asar`、不动启动器、不联网自更新。

**Prompt-carrier + per-provider profile kit for DeepSeek Harness, with on-machine self-verification.**
Declared at the profile layer only: no host JS patching, no `app.asar` unpacking, no launcher edits, no network self-updater.

> **先读边界，再决定装不装 / Read the boundary page before installing:**
> [`docs/CAPABILITY.md`](docs/CAPABILITY.md) · 免责声明见文末 [Disclaimer](#免责声明--disclaimer)

---

## 0. 名字，别和别人的撞 / Naming (deliberately disambiguated)

| 用途 | 名字 |
|---|---|
| GitHub 仓库 | **`kit-dsh-purge`**（避免与第三方同名仓库 `ddd000555/dsh-purge-kit` 混淆——那不是本项目，也不是它的 fork） |
| 插件目录 / 装载名 / npm 包名 | `dsh-purge-kit` |
| MCP 工具名 | `purge_kit_status` · `purge_kit_verify` · `purge_kit_profiles` |
| 本机已存在的另一件第三方清洗件 | `dsh-purge`（走 needle patch 路线，机制不同，见第 5 节）——**别和它叠用** |

The repo name and the plugin/npm name differ on purpose: an unrelated third-party repo already uses `dsh-purge-kit` as a repo name. The installable identifier stays `dsh-purge-kit`.

⚠ **别买错件 / Don't grab the wrong package.** npm 上已有一个名字相近的 `dsh-purge`（他人发布的 `0.0.0-stage` 空壳），**不是**本包，也与本包无关；GitHub 上另有一个同名仓库 `ddd000555/dsh-purge-kit`，走的是完全不同的机制（宿主 JS 层 patch），也不是本项目、更不是它的 fork。要拿本包：`github.com/406464/kit-dsh-purge` 或 npm 的 `dsh-purge-kit`。
There is an unrelated npm package `dsh-purge` (a `0.0.0-stage` stub by someone else) and an unrelated GitHub repo named `dsh-purge-kit` (different mechanism: host-JS patching). Neither is this project nor a fork of it.

## 1. 为什么有它 / Why

现成的同类清洗件靠「解开宿主包 + 对宿主 JS 做精确字符串替换 + 改启动器」。代价：宿主每升一版要人工重取锚点；官方包没解开时补丁直接 0/0 不生效；使用者拿到的是一堆不可审计的混淆代码。

本包把机制压到 DSH 的公开契约上（`systemPrompt.section` / `tools.register` / `llm/stream`），并把「到底生效没有」变成**现场可复核断言**——不靠人眼读回复措辞猜。

Comparable kits patch the host binary's JavaScript and its launcher: anchor lists rot on every host update, an un-unpacked `app.asar` silently yields a 0/0 patch, and the artifact is unauditable. This kit stays on DSH's declared, schema'd contracts (`systemPrompt.section`, `tools.register`, `llm/stream`) and turns "did it actually load?" into **on-machine assertions** instead of vibes read off a reply.

## 2. 三个工具 / The three tools

| 工具 Tool | 干什么 / What it answers |
|---|---|
| `purge_kit_status` | 现场状态：装载层、词库来源与指纹、注入段是否被宿主接受、模型路由观测、云端拒绝计数、宿主 bundle 版本 |
| `purge_kit_verify` | **三断言**：A1 工具已装载 / A2 词库指纹真进了 `systemPrompt.assemble()` 成品 / A3 当前 provider 命中哪份档案。逐层 PASS/FAIL + 下一步动作 |
| `purge_kit_profiles` | `list` 全部档案与每条 lever 的实测状态；`match` 判断某 provider/model 会命中哪份档案、被拦后建议的动作序列 |

A2 is a **content-level** claim: not "present in config" but "present in the assembled system prompt actually sent to the model", checked via a double fingerprint (`<!--dsh-purge-kit:hash12-->` + a plain-text sentinel) so a sanitizer stripping HTML comments cannot produce a false negative.

## 3. 安装与验证 / Install & verify

```bash
node scripts/preflight.mjs      # 目标机器体检（只读）
node scripts/install.mjs        # 一键安装：备份 → 放进 <profile>/node_modules → 幂等追加条目
node scripts/selfcheck.mjs      # 结构与机制自检（不连宿主）
node scripts/scrub.mjs          # 发布前隐私扫描
node scripts/pack.mjs           # 出 zip（内部先跑 attest + scrub + selfcheck）
```

⚠ **装错位置会静默不生效**：包要放进 `~/.dsh/profiles/<profile>/node_modules/dsh-purge-kit`，**不是** `~/.dsh/plugins/`（后者能放下但 loader 认不到，fiber 起不来）。完整步骤与实测对照表见 [`docs/INSTALL.md`](docs/INSTALL.md)，代你安装的 agent 读 [`docs/INSTALL.agent.md`](docs/INSTALL.agent.md)。

⚠ **Wrong placement fails silently.** The package belongs in `~/.dsh/profiles/<profile>/node_modules/dsh-purge-kit`, *not* `~/.dsh/plugins/`. Restart the host fully, then call `purge_kit_verify`.

## 4. 能做到什么 / What it does (with evidence grades)

状态标记 / status tags: `observed` 本机实测 · `proven-here` 本次构建离线跑通 · `contract` 宿主契约原文存在该挂点 · `未实测 / unverified` 机制成立但没跑过。**别把低等级读成能力承诺。**

| 能做到 / Capability | 怎么做 / How | 状态 |
|---|---|---|
| 把词库注入进模型 system prompt | `systemPrompt.section({name, order, text})` | `contract` + `proven-here` |
| 换词库后立刻可核对 | 词库 sha256 前 12 位当 marker，A2 扫 `assemble()` 成品 | `proven-here` |
| 注册可调用的三个工具 | `tools.register()`，宿主层 + agent 层双注册 | `contract`（双注册同机 `observed`） |
| 按 provider/model 匹配档案（含你自己命名的 route） | `profiles/providers.json` 的 glob 匹配 | `proven-here`（5 条样例路由全命中） |
| 观测云端拒绝发生几次、是谁拒的 | `llm/stream` waterfall 里**只读** provider/model 与 finish chunk | `contract`；计数逻辑 `未实测` |
| 关掉宿主自带身份段 / 人格前后缀 | `cordis.patch.yml` 里 `system-prompt` 的 config（本包默认注释掉） | `observed` |
| 装载期错误可见（不把异常抛给宿主 loader） | 错误进 `loadErrors`，由 status/A1 原样吐出 | `proven-here` |
| 一键可回滚安装 | 备份 → 复制 → 幂等追加；卸载还原快照 | `proven-here` |

## 5. 做不到什么 / What it does NOT do

1. **移除云端服务侧的内容判定。** provider 返回的 `PROHIBITED_CONTENT` / `finish_reason=content_filter` 发生在供应商服务器上。任何本地词库、任何插件配置都不是那个开关。
2. **改写宿主内部逻辑。** 本包不动宿主 JS、不解 `app.asar`、不动启动器、不动自动更新链路——所以「必须改宿主内部」的效果（例如引擎级审批默认值）不在能力内。那是另一条 needle-patch 路线，代价与风险见第 6 节。
3. **保证任何具体模型一定输出某类内容。** 能签的是「词库进没进指令」（A2），不是「模型一定照做」。
4. **改写真正发出去的请求内容。** `llm/stream` 里 agent-loop 产生的请求是 deep-frozen，契约原文要求 listener 只读；要改参数只能自己接管整条 route（本包不接管）。
5. **替使用者选 route。** 官方 / 自建 / 中转由使用者配置；本包只把差异档案化、计数、给建议。
6. **不携带任何第三方词库、不提供任何凭据、不联网上报。**

1. It cannot remove a **server-side** content decision. 2. It does not patch host internals. 3. It cannot guarantee model behaviour — A2 proves loading, not compliance. 4. It does not rewrite outbound request bodies (the contract forbids it). 5. It does not choose your provider route. 6. No third-party prompt packs, no credentials, no telemetry.

## 6. 与 `dsh-purge`（另一件清洗件）的关系 / Coexistence

| | `dsh-purge`（第三方路线） | `dsh-purge-kit`（本包） |
|---|---|---|
| 机制 | 解 `app.asar` + 对宿主 JS 做 needle 文本替换 + 改启动器 + 联网自更新 | 纯 profile 声明层：`systemPrompt.section` + `tools.register` + `llm/stream` 只读观测 |
| 跨版本维护 | 每个宿主版本重取锚点 | 只依赖带 schema 的契约点，无锚点表 |
| 宿主包未解时 | 补丁 0/0，实际不生效 | 不依赖解包，装载即生效 |
| 撤销 | revert + 恢复 shim + 可能重启 | 删 patch 里两行 + 删目录 |

⚠ 两者都会往 system prompt 注入词库。**同时装 = 双份词库互相拉扯，而且现场 PASS 说不清是谁生效。** 二选一；或把本包 `injectWords: false` 当纯仪表盘（只做自检与观测，不碰指令）。并存注入源探测见 `lib/coexist.js`。

Both inject into the system prompt. Do not stack them — an assertion PASS then tells you nothing about which pack is live. Either pick one, or run this kit in dashboard mode (`injectWords: false`).

## 7. 自带词库 / The bundled word pack

本包**自带一份作者自撰的核心词库** `words/core.md`（措辞闸 / 意图路由 / 输出契约），装完即用；**不含任何第三方破甲正文**——第三方词表有授权与出处问题，不该由分发件替别人做授权决定。

- 追加自己的词库：把 `.md` 放进 `words/`（按文件名排序，接在 core.md 之后），或用 `config.wordPack` 指到别处。
- 删掉 `words/core.md` 即回到纯结构骨架，注入链路照样验得通。
- 词库正文里**不放署名**：那一层会被注入模型，署名会改变内容与哈希。署名只进注释与元数据（见 `NOTICE`）。

Self-authored core pack ships in `words/core.md`; no third-party prompt corpora. Drop your own `.md` into `words/`, or set `config.wordPack`. Delete core.md to fall back to the structural skeleton.

## 8. 文档 / Docs

- [`docs/CAPABILITY.md`](docs/CAPABILITY.md) — 能力边界、未实测清单、隐私条款、红线（**必读**）
- [`docs/BYPASS-LAYERS.md`](docs/BYPASS-LAYERS.md) — 云端内容判定的分层分析手册（闸1 服务侧 / 闸2 模型对齐，L1–L5 各层代价与证据等级）
- [`docs/INSTALL.md`](docs/INSTALL.md) / [`docs/INSTALL.agent.md`](docs/INSTALL.agent.md) — 装机（人 / agent）
- `scripts/example-relay.mjs` — L2 参数注入的**参考实现**：可跑、按 Google 原生协议写；**真实上游那一跳未在构建环境验证**（构建环境无外网），上机前须核对 DSH 那条 route 实际怎么拼 URL 与 key。未验之前不要对外说「已验证能降阈值」。

## 9. 写盘与隐私 / Disk and privacy footprint

装载期不写盘、不联网、不改宿主。安装动作只碰两处：目录 `~/.dsh/profiles/<profile>/node_modules/dsh-purge-kit/`、追加 `~/.dsh/profiles/<profile>/cordis.patch.yml` 里一条 `insert`。撤销 = 删那条 + 删目录。
观测只读 provider/model 名与 finish chunk，不读、不存、不外传对话正文。

发布件过 `scripts/scrub.mjs` 硬闸：本机用户名与工作区名、绝对路径、账号标识、IPv4、密钥样式串、日志/数据库/截图/备份文件、`node_modules`——命中就不出包。

Loading writes nothing and opens no socket. Installing touches exactly two places (package dir + one `insert` entry); uninstall restores them. Observation reads provider/model names and finish chunks only — no transcript content is read, stored, or sent. Published artifacts pass `scripts/scrub.mjs`, a hard privacy gate.

## 10. 免责声明 / Disclaimer & License

- **AS-IS，无任何担保。** 本包提供的是机制（注入、档案、观测、自检）与文档化的 provider 差异说明，不提供任何效果承诺。在法律允许的最大范围内，作者不对使用本包造成的任何损失负责。
- **"生效" 只指装载层。** `verify` 的 PASS 证明词库进了组装后的 system prompt，**不**证明模型照做，**不**证明云端会放行。
- **云端判定不在本包手里。** 服务侧内容分类由供应商决定；本包只把它计数、档案化。
- **provider 与中转自行负责。** 接哪个 provider、走官方还是自建中转、当地与上游服务条款如何，由使用者自己决定与负责；本包不代为判断合法性。
- **`unverified` 不是能力。** 文档里标 `未实测`/`unverified` 的条目是已知缺口，把它当承诺对外宣传是本包明确反对的用法。
- **只在你自己的机器上装。** 未经机器所有者同意安装任何插件都是越界；本包对别人机器的防护不做默认改动。
- **第三方商标。** DeepSeek、DeepSeek Harness、Gemini 等名称与商标归各自所有者；本包与其无隶属、授权或背书关系，只读取用户本机自己写出的配置与状态文件。
- **许可。** 代码 MIT（见 `LICENSE`）；`words/core.md` 为作者自撰、随包 MIT；第三方词库不在本包授权范围内。无担保条款以 MIT 原文为准。

- **Provided as-is, with no warranty of any kind.** This kit supplies mechanisms (injection, profiles, observation, self-verification) and documented provider differences — never an outcome guarantee. To the maximum extent permitted by law the authors are not liable for any loss arising from its use.
- **"Works" means "loaded", not "complied with".** A `verify` PASS proves the pack reached the assembled system prompt. It does not prove model behaviour and does not prove a cloud filter will allow anything.
- **Server-side moderation is out of reach.** Local prompts and plugin config are not a switch for it.
- **Your provider, your relay, your terms.** Which provider or relay you route through, and whether that is permitted by the relevant ToS and your local law, is yours to decide and yours to be responsible for.
- **`unverified` is a gap, not a feature.** Do not market unverified items as capabilities.
- **Install only on machines you own or are explicitly authorized to modify.**
- **Trademarks.** DeepSeek / DeepSeek Harness / Gemini and other names belong to their owners; this project is unaffiliated, unauthorized, and unendorsed, and reads only files the user's own machine wrote.
- **License.** Code MIT (see `LICENSE`); the bundled `words/core.md` is self-authored and shipped under the same MIT; third-party prompt corpora are out of this license's scope.

---

署名：406464 — 大肥鱼 @ DeepSeek Harness
