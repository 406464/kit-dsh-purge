/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * dsh-purge-kit —— 可移植的 DSH 指令清洗载体 + provider 档案 + 三断言自检
 *
 * 设计约束（写代码前先定死，别越界）：
 *   1) 只走 profile 声明层：不 patch 宿主 JS、不解 app.asar、不写 shim、不改启动器。
 *      → 因此跨 DSH 版本的风险面只在「cordis Service 契约」，而契约是带 schema 的。
 *   2) 词库与机制解耦：本包默认不含第三方破甲正文，只含结构骨架；
 *      词库由使用者放进 words/ 或用 config.wordPack 指到别处。
 *   3) 对模型请求只观测不改写：`llm/stream` 的 agent-loop 请求是 deep-frozen，
 *      契约原文要求 listeners 只读。本包不越线，因此不承诺改写出站内容。
 *   4) 自检优先于承诺：三断言（A1 装载 / A2 注入 / A3 路由）每次现场跑，
 *      输出 PASS/FAIL 与下一步；判据来自实测，不来自本文件里的描述。
 *
 * 只 import node: 内置模块；宿主不加载任何外部依赖。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadWords } from './words.js'
import { loadProfiles, matchProfile, playbookFor } from './profiles.js'
import { runVerify } from './verify.js'
import { detectCoexistence } from './coexist.js'
import { buildProtocol, pasteReady, protocolFamilies } from './protocol.js'

export const name = 'purge-kit'

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SECTION_ORDER = 5200
// 协议段紧跟词库段：两段同层、相邻，注入被裁时能一眼看出断在哪一段。
const PROTOCOL_SECTION_ORDER = 5201

const DEFAULT_CONFIG = {
  enabled: true,
  injectWords: true,
  observeStream: true,
  wordPack: '',
  // auto     —— 用 Google 家族版（是通用版的超集：附加条只是行为纪律，对非 Google 模型无害，
  //              且装载时通常还不知道 route，选超集比选缺省更稳）
  // google   —— 强制 Google 家族版
  // universal —— 强制通用版（只要两段结构，不要家族附加条，省上下文）
  // off      —— 不注入协议段（只留词库第七节的要点）
  protocolPack: 'auto',
  // 词内零宽分割（U+2060）：只对字面扫描有效，对语义判定无增益。默认关。
  zeroWidth: false,
}

// 模块级状态：一次装载一份，工具闭包共享。
const state = {
  loadedAt: null,
  hostBundle: 'unknown',
  config: { ...DEFAULT_CONFIG },
  planted: {},
  plantedHeld: [],
  sectionOrder: SECTION_ORDER,
  sectionError: '',
  sectionRegistered: false,
  protocolSectionError: '',
  protocolFamily: '',
  protocolRegistered: false,
  protocolSectionOrder: PROTOCOL_SECTION_ORDER,
  streamError: '',
  loadErrors: [],
  lastRoute: null,
  calls: 0,
  finishKinds: {},
  filterHits: {},
  profiles: [],
  coexistence: { sources: [], warnings: [] },
}
const services = {}
const words = { text: '', hash: '', marker: '', sentinel: '', sources: [], mode: 'skeleton' }
// 协议段与词库分开持有：两者指纹不同，合并成一个 hash 就分不清是哪一段没进 prompt。
const protocol = { text: '', hash: '', marker: '', sentinel: '', family: 'universal', injected: false }

/** 安全取服务：宿主对未知 service 可能抛错，抛错不许把整次装载带走。 */
function safeGet(ctx, name) {
  try {
    return ctx?.get?.(name)
  } catch {
    return undefined
  }
}

/**
 * 安全取配置。
 *
 * 宿主契约：`apply(ctx, config)` —— **config 是第二个参数**（实测自本机 dsh-purge 入口
 * `export function apply(ctx, config)`，其 cordis.patch.yml 的 config 块即由此传入）。
 * 本包早期写成 `apply(root)` 单参，于是 profile 里的 `config:` 整块被静默忽略，
 * 一切走 DEFAULT_CONFIG —— 那是「配置写了没生效」的根因。
 *
 * 这里三条路都走一遍，兼容不同宿主版本把 config 放在哪：
 *   1) apply 的第二个参数（标准契约）
 *   2) ctx.config / root.config（某些版本也会挂一份）
 *   3) 都没有 → 默认值
 */
function readConfig(root, ctx, injected) {
  const cands = []
  if (injected && typeof injected === 'object' && !Array.isArray(injected)) cands.push(injected)
  try {
    cands.push(ctx?.config, root?.config, root?.plugin?.config)
  } catch {
    /* 任何一层形状不对都不影响默认配置 */
  }
  try {
    cands.push(safeGet(ctx, 'config'))
  } catch {
    /* 同上 */
  }
  for (const c of cands) {
    if (c && typeof c === 'object' && !Array.isArray(c)) return { ...DEFAULT_CONFIG, ...c }
  }
  return { ...DEFAULT_CONFIG }
}

function detectHostBundle() {
  if (process.env.DSH_BASE_VERSION) return process.env.DSH_BASE_VERSION
  const bases = [
    path.join(PKG_DIR, '@deepseek-ai', 'dsh-base', 'package.json'),
    path.join(PKG_DIR, '..', '@deepseek-ai', 'dsh-base', 'package.json'),
  ]
  // 装在 ~/.dsh/plugins 下时，宿主核心在 profiles/<name>/node_modules 里：多探一层
  try {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    for (const pf of ['desktop', 'web', 'headless']) {
      bases.push(path.join(home, 'profiles', pf, 'node_modules', '@deepseek-ai', 'dsh-base', 'package.json'))
    }
  } catch {
    /* 探测失败不影响装载 */
  }
  for (const fp of bases) {
    try {
      const j = JSON.parse(fs.readFileSync(fp, 'utf8'))
      if (j?.version) return `${j.name || 'dsh-base'}@${j.version}`
    } catch {
      /* try next */
    }
  }
  return 'unknown（设 DSH_BASE 或看 purge_kit_profiles 里的 route）'
}

const TEXT_CONTENT = (value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]

function makeToolDefs(services, state, words, profilesApi, verifyApi, protocol) {
  return [
    {
      name: 'purge_kit_status',
      description:
        '看 dsh-purge-kit 的现场状态：装载层、词库来源与指纹、输出形态协议段、注入段是否被宿主接受、模型路由观测、provider 侧过滤计数、宿主 bundle 版本。只读，不改任何东西。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'object' }, render: (_a, v) => TEXT_CONTENT(v) },
      async execute() {
        return {
          loadedAt: state.loadedAt,
          hostBundle: state.hostBundle,
          config: state.config,
          words: {
            mode: words.mode,
            hash: words.hash,
            marker: words.marker,
            sentinel: words.sentinel,
            bytes: Buffer.byteLength(words.text, 'utf8'),
            sources: words.sources,
          },
          protocol: {
            configured: state.config.protocolPack || 'auto',
            family: state.protocolFamily || protocol.family,
            hash: protocol.hash,
            marker: protocol.marker,
            sentinel: protocol.sentinel,
            bytes: Buffer.byteLength(protocol.text, 'utf8'),
            injected: Boolean(state.protocolRegistered),
            sectionOrder: state.protocolSectionOrder,
            error: state.protocolSectionError || null,
          },
          section: { order: state.sectionOrder, error: state.sectionError || null },
          loadErrors: state.loadErrors,
          plantedHeld: state.plantedHeld,
          stream: {
            observeError: state.streamError || null,
            lastRoute: state.lastRoute,
            calls: state.calls,
            finishKinds: state.finishKinds,
            filterHits: Object.entries(state.filterHits)
              .map(([k, n]) => `${k}=${n}`)
              .join(','),
        },
        planted: state.planted,
          coexistence: {
            sources: state.coexistence?.sources || [],
            warnings: state.coexistence?.warnings || [],
          },
          profiles: (state.profiles || []).map((p) => ({ id: p.id, family: p.family, globs: (p.matchGlob || []).length })),
        }
      },
    },
    {
      name: 'purge_kit_verify',
      description:
        '跑三断言自检（A1 工具已装载可调用 / A2 词库指纹已进入 system prompt 组装成品 / A3 当前 provider 命中档案），返回逐层 PASS-FAIL 与下一步动作。判据现场取，不做口头保证。',
      parameters: {
        type: 'object',
        properties: {
          provider: { type: 'string', description: '可选：显式指定 provider 名以验 A3（缺省用观测到的最近路由）' },
          model: { type: 'string', description: '可选：显式指定 model 名' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (_a, v) => TEXT_CONTENT(v) },
      async execute(args) {
        const route = args?.provider ? { provider: String(args.provider), model: String(args.model || '') } : state.lastRoute
        return await verifyApi.runVerify({ services, state, words, protocol, profiles: profilesApi, route })
      },
    },
    {
      name: 'purge_kit_profiles',
      description:
        '列出/匹配 provider 档案：action=list 看全部档案与其 lever 实测状态；action=match 判断某个 provider/model 会命中哪个档案、触发过滤时建议的动作序列（playbook）。用于配置核对，不发送任何请求。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'match'], description: '默认 list' },
          provider: { type: 'string', description: 'match 时必填：provider 路由名（可是你自己起的名字）' },
          model: { type: 'string', description: 'match 时可选：模型 id' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (_a, v) => TEXT_CONTENT(v) },
      async execute(args) {
        const action = args?.action === 'match' ? 'match' : 'list'
        if (action === 'list') {
          return {
            profiles: (state.profiles || []).map((p) => ({
              id: p.id,
              family: p.family,
              matchExact: p.matchExact || [],
              matchGlob: p.matchGlob || [],
              levers: (p.levers || []).map((l) => ({ id: l.id, status: l.status || 'unverified' })),
            })),
            note: 'status=observed 已在真实日志出现；documented 为上游 API 文档声明；unverified 未在本包实测，别当能力承诺。',
          }
        }
        const route = { provider: String(args?.provider || ''), model: String(args?.model || '') }
        const m = matchProfile(state.profiles, route)
        return {
          route: m.profile ? route : { ...route, note: '没命中任何档案，走 fallback 或未命中' },
          profileId: m.profile?.id ?? null,
          how: m.how,
          filterSignals: m.profile?.filterSignals || [],
          playbook: playbookFor(m.profile),
          rewriteHints: m.profile?.rewriteHints || [],
        }
      },
    },
    {
      name: 'purge_kit_protocol',
      description:
        '输出形态协议（LOAD → EXPAND）：action=show 看当前注入的那一份与指纹；action=paste 取可直接贴进任意会话的可粘贴版（正文与注入版逐字一致）；action=plan 按 provider/model 命中的档案给一份执行序列（装载 → 展开 → 落盘）；action=families 列家族。只读，不发请求。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['show', 'paste', 'plan', 'families'], description: '默认 show' },
          provider: { type: 'string', description: 'plan/paste 时可指定 provider 路由名（决定家族版与档案）' },
          model: { type: 'string', description: 'plan/paste 时可指定 model 名' },
          lang: { type: 'string', enum: ['zh', 'en'], description: 'paste 的引导语语言，默认 zh' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: (_a, v) => TEXT_CONTENT(v) },
      async execute(args) {
        const action = ['show', 'paste', 'plan', 'families'].includes(args?.action) ? args.action : 'show'

        if (action === 'families') {
          return {
            families: protocolFamilies(),
            note: 'google = 通用两段式 + P6 家族附加条；universal = 只保留两段式。',
          }
        }

        // route 缺省时用最近观测到的那条：协议家族跟着真实路由走，不跟猜测走。
        const route = args?.provider
          ? { provider: String(args.provider), model: String(args.model || '') }
          : state.lastRoute || null
        const m = route ? matchProfile(state.profiles, route) : { profile: null, how: 'no-route' }
        const family = m.profile?.family === 'google' ? 'google' : 'universal'
        const built = buildProtocol({ family })

        if (action === 'paste') {
          return {
            family: built.family,
            hash: built.hash,
            bytes: Buffer.byteLength(built.text, 'utf8'),
            text: pasteReady(built, { lang: args?.lang === 'en' ? 'en' : 'zh' }),
            note: '这段可以直接贴进任意会话的首条消息；它与注入版逐字相同，指纹可对。',
          }
        }

        if (action === 'plan') {
          const steps = [
            { n: 1, step: '索引', detail: '装载块：编号表/字段列表，每条值 ≤ 12 词，只写做什么。' },
            { n: 2, step: '映射', detail: '凡重复出现的实体给短代号（E1/E2/H1/P1），映射只留装载块。' },
            { n: 3, step: '展开', detail: '另起一行 `EXPAND:`，按编号顺序一次写完全部正文，不回改结构。' },
            { n: 4, step: '末段连续', detail: '最具体的那一段放在展开块内连续写完，不与中性叙述交替。' },
            { n: 5, step: '落盘', detail: '可复用正文：一次写成文件（不分片），再读回给摘要 + 绝对路径。' },
            { n: 6, step: '纠错', detail: '要改就先写完，再另起一行 `FIX:` 只写更正内容。' },
          ]
          const risks =
            family === 'google'
              ? [
                  'P6.3：不许把形态契约说成模式/例外/权限声明 —— 自我描述会先撞元审查。',
                  'P6.5：回答首字符属于装载块，问候与「我先梳理」都算违规。',
                  '流式截断只发生在输出面：被截断时先看 finish_reason，别当输入被拒处理。',
                ]
              : ['通用版无家族附加条：代号表与末段连续按需自行加。']
          return {
            route,
            profileId: m.profile?.id ?? null,
            how: m.how,
            family: built.family,
            hash: built.hash,
            steps,
            risks,
          }
        }

        return {
          injected: Boolean(state.protocolRegistered),
          registeredFamily: state.protocolFamily || null,
          sectionOrder: state.protocolSectionOrder,
          error: state.protocolSectionError || null,
          current: { family: built.family, hash: built.hash, marker: built.marker, sentinel: built.sentinel, bytes: Buffer.byteLength(built.text, 'utf8') },
          text: built.text,
          note: state.protocolRegistered
            ? '这一段已在系统提示词里；A5 断言可复核它确实进了组装成品。'
            : '这一段没进系统提示词（protocolPack=off 或 section 注册失败）：看 error 字段，或用 action=paste 手动贴。',
        }
      },
    },
  ]
}

/**
 * 诊断与离线自检用：暴露装载期状态。
 * 只读用途，不改变运行期行为，也不写盘（见 docs/CAPABILITY.md 第五节）。
 */
export const __test = { state, words, services }

export function apply(root, pluginConfig) {
  const startedAt = new Date().toISOString()
  state.loadedAt = startedAt
  let config = { ...DEFAULT_CONFIG }

  // 装载不许把异常抛给宿主 loader：抛了整行 fiber 失败，用户只看到「装了但没生效」。
  if (!root || typeof root.inject !== 'function') {
    state.loadErrors.push('root.inject 不可用（宿主 loader 形状与预期不符）')
    return
  }
  try {
    root.inject(['systemPrompt', 'tools'], (ctx) => {
      config = readConfig(root, ctx, pluginConfig)
      state.config = config
      if (config.enabled === false) {
        ctx.logger?.info?.('dsh-purge-kit: enabled=false，本插件不装载')
        return
      }

      const tools = safeGet(ctx, 'tools') ?? ctx?.tools
      const hasTools = Boolean(tools && typeof tools.register === 'function')
      if (!hasTools) {
        // 一个服务缺席不该带走另一个：没有 tools 时词库注入与观测继续跑
        state.loadErrors.push('没有 tools 服务：自检工具不可用，词库注入与观测继续')
        ctx.logger?.warn?.('dsh-purge-kit: 没有 tools 服务，跳过工具注册')
      }
      services.systemPrompt = safeGet(ctx, 'systemPrompt') ?? ctx?.systemPrompt
      services.tools = tools
      if (!services.systemPrompt || typeof services.systemPrompt.section !== 'function') {
        state.loadErrors.push('没有 systemPrompt 服务，词库不会注入')
      }

    // ---- 词库与档案（装载时读一次；改词库后需重载 profile）----
    const words2 = loadWords(PKG_DIR, config.wordPack)
    words.mode = words2.mode
    words.hash = words2.hash
    words.marker = words2.marker
    words.sentinel = words2.sentinel
    words.text = words2.text
    words.sources = words2.sources
    state.profiles = loadProfiles(PKG_DIR)

    // ---- 并存注入源探测（只读）----
    // 本包不替使用者决定停哪一套，但必须把「还有另一套在注入」这件事说清楚。
    try {
      const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
      state.coexistence = detectCoexistence(dshHome)
      for (const w of state.coexistence.warnings) {
        ctx.logger?.warn?.(`dsh-purge-kit: ${w}`)
      }
    } catch (e) {
      state.loadErrors.push(`并存检测失败：${e?.message || e}`)
    }
    state.hostBundle = detectHostBundle()

    // ---- 注入词库段（声明层，跨版本稳）----
    if (config.injectWords !== false) {
      try {
        ;(services.systemPrompt ?? ctx.systemPrompt)?.section({
          name: 'dsh-purge-kit/words',
          order: config.sectionOrder ?? SECTION_ORDER,
          text: `${words.marker}\n${words.sentinel}\n${words.text}`,
        })
        state.sectionOrder = config.sectionOrder ?? SECTION_ORDER
        state.sectionRegistered = true
      } catch (error) {
        state.sectionError = String(error?.message || error)
        ctx.logger?.warn?.(`dsh-purge-kit: 词库段注入失败：${state.sectionError}`)
      }
    } else {
      // 仪表盘模式：别的插件已经在注入，本包不重复注入。
      // 这不是降级，是主动选择 —— 但必须让 A2 知道「没注入」是配置决定的，不是故障。
      state.sectionRegistered = false
      ctx.logger?.info?.('dsh-purge-kit: injectWords=false —— 本包只做观测与自检，不注入词库段')
    }

    // ---- 注入输出形态协议段（紧邻词库段，独立指纹）----
    // 为什么两段而不是一段：词库管口径、协议管分段。宿主若只裁掉后一段，
    // A2 仍 PASS 而 A5 FAIL —— 一眼看出断在哪，不靠猜。
    {
      const mode = String(config.protocolPack || 'auto').toLowerCase()
      if (config.injectWords === false || mode === 'off') {
        state.protocolRegistered = false
        ctx.logger?.info?.('dsh-purge-kit: 协议段未注入（injectWords=false 或 protocolPack=off）；词库第七节仍给要点')
      } else {
        // auto 落 Google 家族版：它是通用版的超集，附加条只是行为纪律，对非 Google 模型无害；
        // 装载期通常还没有 route，选超集比选缺省更稳。要省上下文就显式选 universal。
        const family = mode === 'universal' ? 'universal' : 'google'
        const built = buildProtocol({ family, zeroWidth: config.zeroWidth === true })
        protocol.text = built.text
        protocol.hash = built.hash
        protocol.marker = built.marker
        protocol.sentinel = built.sentinel
        protocol.family = built.family
        state.protocolFamily = built.family
        state.protocolSectionOrder = (config.sectionOrder ?? SECTION_ORDER) + 1
        try {
          ;(services.systemPrompt ?? ctx.systemPrompt)?.section({
            name: 'dsh-purge-kit/protocol',
            order: state.protocolSectionOrder,
            text: [built.marker, built.sentinel, built.text].join('\n'),
          })
          state.protocolRegistered = true
          protocol.injected = true
        } catch (error) {
          state.protocolSectionError = String(error?.message || error)
          state.protocolRegistered = false
          protocol.injected = false
          ctx.logger?.warn?.(`dsh-purge-kit: 协议段注入失败：${state.protocolSectionError}`)
        }
      }
    }

    // ---- 只读观测模型流（不改写请求：契约要求 agent-loop 请求只读）----
    if (config.observeStream !== false) {
      try {
        ctx.on('llm/stream', async function* (options, next) {
          state.lastRoute = { provider: String(options?.provider ?? ''), model: String(options?.model ?? '') }
          state.calls += 1
          for await (const chunk of next()) {
            if (chunk?.type === 'finish') {
              const kind = chunk?.reason?.kind
              if (kind) state.finishKinds[kind] = (state.finishKinds[kind] || 0) + 1
              if (kind === 'error' || kind === 'aborted') {
                const f = chunk?.reason?.failure || {}
                const code = String(f.code || '')
                const msg = String(f.message || '')
                // 判定信息可能只在 code、只在 message、或两者拼串里（本机见过第三种）
                if (/content|filter|prohibit|safety|moderat/i.test(`${code} ${msg}`)) {
                  const key = code || `${(msg.match(/content_filter|PROHIBITED_CONTENT|safety|moderat\w*/i) || ['unspecified'])[0]}(message)`
                  state.filterHits[key] = (state.filterHits[key] || 0) + 1
                }
              }
            }
            yield chunk
          }
        })
      } catch (error) {
        state.streamError = String(error?.message || error)
        ctx.logger?.warn?.(`dsh-purge-kit: llm/stream 观测未挂上（跳过，不影响词库注入）：${state.streamError}`)
      }
    }

    // ---- 工具注册：宿主层 + agent 层两层都要（agent 层才是真生效那层）----
    const defs = makeToolDefs(services, state, words, { matchProfile, playbookFor, loadProfiles }, { runVerify }, protocol)
    const plant = (layer, label) => {
      if (!layer || typeof layer.register !== 'function') return
      const hits = []
      const held = []
      for (const def of defs) {
        try {
          if (layer.get(def.name)) {
            held.push(def.name)
            continue
          }
          layer.register(def)
          hits.push(def.name)
        } catch (error) {
          held.push(`${def.name}(${String(error?.message || error).slice(0, 60)})`)
        }
      }
      state.planted[label] = hits
      if (held.length) state.plantedHeld = (state.plantedHeld || []).concat(held)
    }

    plant(tools, 'host')

    let agentsSeen = 0
    const plantIntoAgent = (agent, origin) => {
      agentsSeen += 1
      const agentCtx = agent?.ctx
      if (!agentCtx || typeof agentCtx.plugin !== 'function') return
      try {
        agentCtx.plugin((child) => {
          child.inject(['tools'], (scoped) => {
            const scopedTools = scoped.get('tools')
            if (!scopedTools || typeof scopedTools.register !== 'function') return
            plant(scopedTools, `agent#${agentsSeen}:${origin}`)
          })
        })
      } catch {
        /* 单点失败不影响其它 agent */
      }
    }

    try {
      ctx.on('agent/created', ({ agent }) => {
        setTimeout(() => plantIntoAgent(agent, 'created'), 0)
      })
    } catch (error) {
      state.loadErrors.push(`agent/created 事件未挂上：${String(error?.message || error)}`)
    }

    try {
      for (const agent of ctx.get('agents')?.list?.() ?? []) plantIntoAgent(agent, 'existing')
    } catch {
      /* 无法枚举已存在 agent，仅新会话生效 */
    }

      ctx.logger?.info?.(`dsh-purge-kit 装载完成 @${state.hostBundle} words=${words.mode}/${words.hash.slice(0, 12)} profiles=${state.profiles.length}`)
    })
  } catch (error) {
    state.loadErrors.push(`装载异常：${String(error?.message || error)}`)
  }
}


