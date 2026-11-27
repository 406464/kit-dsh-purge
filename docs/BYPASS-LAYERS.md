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
- 本机实测：`Provider finish_reason: content_filter: PROHIBITED_CONTENT`（flash-lite 档）、
  三组破甲词长度对照均正常回复（触发源为用户消息内容）

---

署名：406464 — 大肥鱼 @ DeepSeek Harness
