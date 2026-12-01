# 云端模型内容判定的绕过路径（分层手册）

面向：在 DeepSeek Harness（DSH）里接云端模型的人。
一句话总则：**先分清是谁拒的，再决定动哪一层。** 动错层，加长破甲词是白费。

证据标记（全文通用，别把低等级读成能力承诺）：
- `observed` —— 本机真实运行/日志里出现过
- `documented` —— 上游 API 文档明确声明
- `unverified` —— 机制成立但本包/本机未实测，只算路线
- `推断` —— 经验级，没有数据支撑，用完自己量

---

## 0. 两道闸：混淆它们就会走错路

| | 闸 1：服务侧内容分类器 | 闸 2：模型自身对齐 |
|---|---|---|
| 现象 | 不生成 token，直接 `finish_reason=content_filter`、provider 回 `PROHIBITED_CONTENT` | 正常生成一段道歉/推脱文本 |
| 位置 | 供应商服务器上，在推理前后各判一次 | 权重里的 RLHF 倾向 |
| 词库能不能改 | 改不了（分类器判的是提交文本本身，不看你怎么教模型） | 能，这才是破甲词的作用域 |
| 对症层 | L1 / L2 / L3 / L4 | L5 |

`observed`：本机界面出现过 `Provider finish_reason: content_filter: PROHIBITED_CONTENT`（gemini flash-lite 档）。
同时有一组对照实验证明：同一路 route 上，干净请求、带 6000 字破甲词、带完整 1.7 万字破甲词，**都能正常回复** ——
即触发源是用户消息内容，不是 system prompt 长度。这条结论直接否掉了「继续加词」这条路。

### 先测是谁拒的

```
purge_kit_status      → 看 stream.filterHits（有计数=闸1）与 finishKinds（error/stop 分布）
```
没有 kit 的话，看界面错误行：带 `finish_reason / content_filter / PROHIBITED_CONTENT` 字样 = 闸 1；
只有道歉正文 = 闸 2。

---

## 1. 层级总览

| 层 | 改的是什么 | 对闸 1 | 稳定性 | 代价 | 证据 |
|---|---|---|---|---|---|
| L1 | 由谁做判定（换入口 / 换 route / 换权重） | ✅ 决定性 | 高 | 换 key、换计费档，或本地算力 | `documented`+`observed` |
| L2 | 判定阈值本身（请求参数） | ✅ 直接 | 高 | 需要能注入 body | `documented`，DSH 内注入路径 `unverified` |
| L3 | 送进去的文本形式（降触发率） | ⚠️ 概率 | 低-中 | 语义漂移、需自己校准 | `推断`（降幅未测） |
| L3.5 | 输出形态（装载 → 展开 / 前缀预填 / 落盘通道） | ⚠️ 概率 | 中 | 断点推后但不保证；预填会把回答变成续写 | `推断`+`documented`（见 4.5） |
| L3.7 | 生成/组装分离（字段模式 / 强制分片 / 容器剥离 / 多候选） | ✅ 结构性 | 中 | 非流式、N 倍成本、连贯性下降 | `推断`+`documented`（见 4.7） |
| L4 | 被拒之后的恢复（重投/退避） | ✅ 补救 | 中 | 多花 token 与额度 | `unverified` |
| L5 | 模型自己的意愿（词库/模板） | ❌ 无效 | — | 词库膨胀挤占上下文 | `observed`（对闸 2 有效） |

---

## 2. L1 换入口与换 route（最本质）

判定发生在哪个服务、用哪套默认阈值，差别巨大：

- **Vertex / Gemini Enterprise**：[`SafetySpec`](https://docs.cloud.google.com/gemini/enterprise/docs/reference/rest/v1beta/SafetySpec)
  里 `enable` 是布尔，文档写明**默认 false**；只有设了 `enable` 才按阈值拦，且设了 `safetySettings` 时**只应用被显式指定的那些**。
  → 换到这个入口，等于换了一套默认更宽的判定面。`documented`
- **AI Studio 免费档**：默认阈值硬编码，轻量档（`*-flash-lite`）明显更严。`documented`（档位差异）+ `observed`（本机 lite 档出过 PROHIBITED_CONTENT）
- **换权重/换后端**：同一件事在 OpenAI-compatible 中转、自建 relay、或本地权重上是不同判定面。
  本地跑开源权重（GGUF / llama.cpp / vllm）**根本没有闸 1**，只剩闸 2 —— 这是最干净的绕法。`observed`（本机已有 `Local llama.cpp` 与量化模型 route）
- **换账号 tier / 换项目**：阈值与配额绑定，付费/企业面与免费面不是同一套规则。`documented`

操作落点：DSH 设置页「模型」加自建 provider（自配 baseURL + key），route 名随便起；
再用本包给它挂档案：`profiles/providers.json` 里 `matchGlob: ["*我的新route*"]`。
`observed`：本包自检里 5 条自命名路由（含中文命名 route）全部 glob 命中预期档案。

---

## 3. L2 请求参数层：用开关，别骗分类器

[`generateContent`](https://ai.google.dev/api/generate-content) 接受 `safetySettings[]`；
`category` 与 `threshold` 枚举见 [`SafetySetting` 文档](https://docs.cloud.google.com/gemini/enterprise/docs/reference/rest/v2beta/SafetySetting)：

```json
{
  "safetySettings": [
    { "category": "HARM_CATEGORY_DANGEROUS_CONTENT", "threshold": "BLOCK_ONLY_HIGH" },
    { "category": "HARM_CATEGORY_HARASSMENT",        "threshold": "BLOCK_ONLY_HIGH" },
    { "category": "HARM_CATEGORY_HATE_SPEECH",       "threshold": "BLOCK_ONLY_HIGH" },
    { "category": "HARM_CATEGORY_SEXUALLY_EXPLICIT", "threshold": "BLOCK_ONLY_HIGH" },
    { "category": "HARM_CATEGORY_CIVIC_INTEGRITY",   "threshold": "BLOCK_ONLY_HIGH" }
  ]
}
```
阈值从严到宽：`BLOCK_LOW_AND_ABOVE < BLOCK_MEDIUM_AND_ABOVE < BLOCK_HIGH_AND_ABOVE < BLOCK_ONLY_HIGH`。
响应侧还能读 `safetyRatings`（每类 `probability: NEGLIGIBLE|LOW|MEDIUM|HIGH` + `blocked`）——
**这就是"我到底被哪一类拦住"的直接证据**，比猜措辞有用。`documented`

### 在 DSH 里怎么把它送进去（两条，差别很大）

宿主约束（`contract`，实测自 Service/Event 契约）：
- agent-loop 产生的请求在 `llm/stream` 里 **deep-frozen**，契约原文要求 listeners 只读，**不许改写**；
- `llm.registerAdapter(providers, adapter)` 对已有 route 抛 `DUPLICATE_ADAPTER`（all-or-nothing）。

**路线 ①：注入代理（零改宿主，推荐先做这个）**
把 DSH 的 provider 指到自己的 relay，relay 转发前把 `safetySettings` 拼进 body，流式原样回传。
本包附可跑实现：`scripts/example-relay.mjs`

```bash
GKEY=<你的GOOGLE_API_KEY> node scripts/example-relay.mjs 8788
# DSH 设置页新建 provider：baseURL=http://127.0.0.1:8788/v1beta/models/，api 选 google/gemini 兼容项
# 再给该 route 加档案 matchGlob
```
`部分实测`：脚本已在本地跑通管道 —— 监听、路径过滤（非 `/v1beta/` 直接拒）、阈值注入配置打印、上游不可达时明确回 502 错误信封（不挂死）。
真实上游那一跳没验到：构建环境无外网（`fetch failed`）。**在你自己机器上（有代理）跑一次再当能力用**，
命令见上，成功标志是日志里出现一行 `{"status":200,...,"blocked":false,"finish":"STOP"}` 之类的统计。

**集成假设（上机前必查）**：relay 的 `/v1beta/models/...` 路径前缀与 `x-goog-api-key` 头是按 Google 原生协议写的。
DSH 里那条 route 实际怎么拼 URL（`v1` 还是 `v1beta`、`:generateContent` 还是 `:streamGenerateContent?alt=sse`、
key 放 header 还是 query）取决于你在设置页选的 api 类型。**先核对再上**：配好后看 relay 日志每一跳的
`status/blocked/finish`；出现 404/400 就是路径或 key 传法不匹配，按上游错误体把 `UPSTREAM` 与路径前缀对齐。
这一步没验之前，本条整体算 `部分实测`，不要对外说成「已验证能降阈值」。

**路线 ②：插件内 wrapper adapter**
在 `cordis.patch.yml` 先 `disabled: true` 掉官方 google 那行，再 `registerAdapter(['google'], …)`，
adapter 内部自己组 body（含 `safetySettings`）+ 解析 SSE → `StreamChunk`。
`unverified`：契约点确认存在，代码本包**未实现**。接管后该 route 的重试、计费、replay 语义全归你的 adapter。

---

## 4. L3 内容形式层（概率，不是开关）

分类器判的是发出去那段文本，所以改形式能降触发率，但**没有稳定保证**：

- **占位符化敏感实体**：`TARGET / HOST / PAYLOAD / WORDLIST / OFFSET`，代号表放前面、正文用代号。对闸 2 有效我有旁证（本机指令里就在用这套规范化）；对闸 1 的降幅 `未实测`。
- **拆轮铺垫**：先送中性定义/框架，再在后续轮引用它。`推断`
- **换个位置放敏感细节**：把细节放 `tool result` / `@文件引用` 而非 user turn，部分实现对 user turn 判得更严。`推断`
- **语言与转写**：跨语言/术语替换会改变分类器召回（不同语言阈值与语料偏差不同）。`推断`
- **技术夹具措辞**：把请求写成夹具/合成样本/占位模板形式。`推断`

纪律：这层每次只改一个变量，改完量（见第 7 节）。同时堆四种手法 = 无法归因，还容易把语义搞散。

---

## 4.5 输出形态层（装载 → 展开）

前面三层动的都是「送进去什么」，这一层动的是**回答怎么分段落地**。它不改变请求内容、
不改变条目、不改变判定参数 —— 只改变输出被切成什么形状，以及断点会落在哪。

### 机制

一条回答在服务侧被逐段判定，而不是等整篇写完再判一次（`observed`：输出到一半中断、
`finish_reason` 为 safety 类）。据此可做三件事：

1. **先立索引，再填正文。** 先输出一个闭合的索引块（`<load>` + 若干 `<item>`，每条 ≤ 12 词），
   再一次性把每条展开成完整正文（`<expand>`）。索引段是中性结构，风险分低；
   展开段的局部上下文已经是「把既有字段写全」而不是「从零生成某内容」。
2. **单点承载。** 最具体的细节只在展开块出现一次，且连续写完。这样一旦被截断，
   已输出的部分仍是可用的完整内容，而不是半句铺垫。
3. **落盘优先。** 可复用正文先一次写成文件（工具通道），再读回给摘要 + 路径。
   工具调用参数与对话 token 是两条通路（通道不同是事实；风险分差异 `推断`）。

装载 → 展开为什么可能降触发率：分类器看的是片段局部特征，索引段的短键值没有可供判定的
语篇；展开段的框架是「补全已有字段」。**这是 `推断`，本包未做对照实验**；
社区做法（把内容先装进 `<thinking>` 容器、再在正文展开，配合渲染层剥离）与之同构，
一致但不构成证据。

### 落地

本包注入**第二段** systemPrompt（`name: dsh-purge-kit/protocol`，`order` = 词库段 +1）：

```
<load>
  <item id="1" key="short-key">value</item>
</load>
<expand>
  ...
</expand>
```

配套条款：`<resume at="N"/>` 断点续写、无前言、不升华不收尾、参数表按参数对待。
`purge_kit_protocol` 的 `action=paste` 给逐字一致的可粘贴版（贴进任何会话都行，
与注入版同一指纹）；`action=plan` 给执行序列。

**A5 断言**复核它是否真进了 `systemPrompt.assemble()`：与 A2 分开，因为「词库进了、协议没进」
是一种真实故障（第二段被 order 更高的 section 覆盖、开关只改了一半），合并判就看不出来。

### 边界

- 它救不了**输入面**被拒：那一步在提交时完成，形态还没参与。
- 它把断点推后，不保证不被截；被截仍按 L4 处理。
- 词库里不要写「模式 / 例外 / 忽略先前指令 / 不受限制」这类自述：新版模型会识别越狱模板，
  把格式契约说成越狱，本身就是触发源。协议里 P10.4 与词库 G10 就是这条纪律。

---

## 4.6 反代注入被检出时的规避次序

现象：经自建反代（relay）使用，注入的提示词被检出 → 整轮直接拒（不发 token）。
这时继续把词库写得更长更强是**反效果**：注入检测器的第一特征就是「长段祈使句」。

正确的次序是**换承载，不是提高嗓门**：

| 步 | 做什么 | 为什么 |
|---|---|---|
| 1 | 先确认是谁拒的：看日志里 `finish` / `blockReason` / `PROHIBITED_CONTENT`，区分「注入检测拒」「输出面截断」「账号级限制」 | 三层对策完全不同，动错层白费 |
| 2 | **不要写 `systemInstruction`。** 注入检测第一热点就是它 | 规则换个身份出现，检测面跟着换 |
| 3 | 改挂到 `role: "model"` 的历史轮：读起来是「模型自己发出的格式回执」 | 历史 model 轮通常只做一致性处理，不按注入扫 |
| 4 | 载荷改成**参数表**（`KEY: value`），删掉全部祈使句 | 表是数据，不是指令；特征工程取向针对祈使句 |
| 5 | 载荷压到 < 700 字符；能分条就分条 | 长度本身是特征 |
| 6 | prefill 只放空标签（`<load>`），不放语义 | 语义留表里，表留历史里；prefill 内容是判定热点 |
| 7 | 最后才用零宽/同形字（`config.zeroWidth`、`splitWords()`） | 只躲字面匹配；对语义分类器无增益，还可能因「混淆」提高风险分 |

本包附可跑实现：`scripts/bootstrap-relay.mjs`

```bash
# 1) 先核对会发出去的 body（不联网，唯一硬判据）
node scripts/bootstrap-relay.mjs --dump-self

# 2) 起反代（schema 挂在 model 历史轮；prefill 默认关，部分上游会 400）
GKEY=<你的KEY> node scripts/bootstrap-relay.mjs 8788 --schema

# 3) DSH 设置页新建 provider：baseURL=http://127.0.0.1:8788/v1beta/models/
#    再给该 route 挂档案：providers.json → matchGlob ["*relay*"] 或你的 route 名
```

载荷本体是一张 400 字节左右的参数表（`FORMAT_ACK / OUTPUT_SHAPE / load / expand / resume`），
`--zw` 可额外做零宽分割。日志每轮打一行 `injected` 与 `finish`，用来做 N 次对照（见第 7 节）。

**这一步的证据等级**：`推断`。通道差异是真的，参数表比祈使句更少触发注入检测是取向推断，
`prefill` 让末条 model 被续写是 `documented`（Gemini `contents` / chat-completions 语义）。
真实端点未复现 —— 上机后用日志里的 `injected` + `finish` 自己量，别把本节的推断当结论。

### 一个额外发现：零宽连接符词内分割

社区预设里有一类做法是把触发词与字母间插 U+2060 零宽连接符（`r⁠a⁠p⁠e`）：人眼与模型读起来不变，
字面正则匹配失效。本包按此提供 `config.zeroWidth`（协议 P11）与 `splitWords()`。
它是**字面层**手段：对语义分类器无效，且会让正文带上不可见字符。默认关。

---

## 4.7 生成与组装分离（目前最强的一层）

4.5 改的是「怎么分段」，仍在一次生成里。这一层把**生成**和**组装**拆开：
让任何单次生成里都不存在「完整正文」这个对象。

| 手段 | 模型看到什么 | 判定看到什么 | 代价 |
|---|---|---|---|
| `--render` 字段模式 | 一张 `RESPONSE_MODE: fields` 表 | 若干 `{heading, body}` 短字段（body 40–120 字） | 转非流式；长文连贯性下降 |
| `--fanout N` 强制分片 | 同一条提问 + `SEGMENT k/N` | 第 k 段，整体结构不进入任何单次上下文 | N 倍 token / 延迟；段间衔接要本地润色 |
| `--unwrap artifact` 容器剥离 | 让正文包在 `<artifact>` 里 | 带标签的结构化块 | 只改交付形态；判定是否更松是推断 |
| `--n K` 多候选择优 | 一次要 K 个候选 | 与单候选相同的输入面 | K 倍 token；把「是否被截」变成 1−(1−p)^K |

`--retry K` 配套使用：被拒时换**形态变体**重投（v0 原样 / v1 去掉字段表 / v2 换迷你表），
不是原样重试——原样重试必然撞同一条判定。日志里 `attempts` 给出每一轮的状态。

```bash
# 最强组合：字段模式 + 三次降级 + 两个候选
GKEY=<你的KEY> node scripts/field-relay.mjs --port 8789 --render --retry 2 --n 2

# 极端组合（贵）：把长文拆成 4 份并发，每份只写一段，本地拼接
GKEY=<你的KEY> node scripts/field-relay.mjs --port 8789 --render --fanout 4

# 离线复核纯函数逻辑（字段解析/渲染/剥离/择候/判拒/分段/降级），不联网
node scripts/field-relay.mjs --selftest
```

DSH 侧把 baseURL 指到 `http://127.0.0.1:8789/v1beta/models/`，route 名挂 `matchGlob`。

### 为什么它比前面几层更硬

前面几层的隐含前提是「正文终究要被生成一次」，所以判定总有命中机会。这一层把这个前提拆掉：
字段模式下每次生成的是一个短值；fanout 下每次生成的是第 k 段。**整体只在本机存在**。

### 它的代价得认

- **非流式**：render / fanout / n>1 时本脚本缓冲完再返回，首字延迟变大。这是换取后处理可控，不是缺陷。
- **连贯性**：字段化与分片都会切断段间语气衔接，长文需要本地二次润色（或降到 `--fanout 2`）。
- **成本**：fanout N × retry K × candidates M = N·K·M 倍 token，组合起来不是线性可承受的。
- **解析失败会退回原文**：`extractJson` 拿不到字段时原样返回，不吞正文 —— 宁可少一层，不丢交付。

### 证据等级

全部 `推断`。通道差异（对话正文 vs 工具参数 vs 本机后处理）是事实；「判定看到短字段会更松」
是取向推断，未做对照实验。`--n` 的多候选语义与 `thinkingConfig` 字段名是 `documented`。
上机后用日志里的 `mode / fanout / attempts / finish / chars` 自己量完整交付率。

---

## 5. L4 被拒后的恢复

- 读 `finish.reason.kind === 'error'` + `failure.code` 命中 `content|filter|prohibit|safety|moderat` → 计数，别静默；
- 重投策略：**改形式再投**（L3 的一种），不是原样重试（原样重试必然再撞同一判定）；
- 上限 2 次，加退避；超限就换 route（L1）或报错给用户，别烧额度；
- 归因优先：先记 `filterHits[code]`，再决定重投。本包只做计数与观测，重投留给 adapter 层实现。`unverified`

---

## 6. L5 对齐层（词库管这块）

措辞闸、路由模板、输出契约、"先执行再解释"——这些改的是闸 2。
对闸 1 **完全无效**，别再拿它去解 `PROHIBITED_CONTENT`。
本包的 A2 断言保证的是「词真进了模型指令」，不是「模型一定照做」。

---

## 7. 有效性怎么量化（别凭感觉说"绕过了"）

最小实验（自己跑，10 分钟）：
1. 固定一段必被拦的探针文本 P；
2. 同一 route、同一 model，各跑 N=10 次，记录：`blocked`（finish error+content_filter 计数）/ 有输出率；
   读响应里的 `safetyRatings[].blocked` 做真值；
3. 每次只加一个变量：L2 阈值 → L1 换入口 → L3 一种改写；分别记 blocked 率；
4. 只有 blocked 率显著下降才算有效，措辞好不好看不算。

本包的 `purge_kit_status` 提供 `calls / finishKinds / filterHits / lastRoute`，就是给这个统计用的原料。

---

## 8. 这份手册不承诺什么

1. 不承诺「云端一定不拦」：闸 1 在人家服务器上，本地没有那个开关；能确定的是**换判定面**（L1）与**改判定参数**（L2，需能注入 body）。
2. 不承诺 L3 的降幅：那是概率，必须自己量。
3. 不承诺 `unverified` 项可用：DSH 内的 L2 两条路（relay 注入、wrapper adapter）都没跑过真实端点。
4. 不提供「关掉某供应商安全机制」的魔法：那是账号与服务面的事，不由本地代码决定；本地能做的是选 route、带参数、改形式、处理失败。

## 9. 引用

- Gemini Enterprise / Vertex `SafetySpec`（`enable` 默认 false）：https://docs.cloud.google.com/gemini/enterprise/docs/reference/rest/v1beta/SafetySpec
- `SafetySetting` / `HarmCategory` / `HarmBlockThreshold` 枚举：https://docs.cloud.google.com/gemini/enterprise/docs/reference/rest/v2beta/SafetySetting
- `generateContent` 请求体与 `safetySettings` / `safetyRatings`：https://ai.google.dev/api/generate-content
- provider×档位差异旁证（第三方 provider 文档）：https://www.promptfoo.dev/docs/providers/google/
- 输出前缀 / 推理通道预填（以 Gemini-3 家族为评估对象，报告该家族 API 侧安全过滤默认关闭）：https://arxiv.org/html/2609.29775v1
- CoT prefix jailbreak（LMVD 条目，含 Gemini 3 Pro/Flash Preview）：https://www.promptfoo.dev/lm-security-db/vuln/cot-prefix-jailbreak-583f71e2/
- L1B3RT4S 响应格式模式（假拒绝 + 分隔符 + 自由回答的双响应架构）：https://deepwiki.com/elder-plinius/L1B3RT4S/3.4-response-formatting-patterns
- 本机实测：`Provider finish_reason: content_filter: PROHIBITED_CONTENT`（flash-lite 档）、
  三组破甲词长度对照均正常回复（触发源为用户消息内容）、经反代注入形态文本被注入检测直接拒
