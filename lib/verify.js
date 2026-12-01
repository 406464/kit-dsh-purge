/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * dsh-purge-kit / verify.js —— 三断言自检
 *
 * 「生效」不靠人眼猜，靠可复核断言。每层独立判定、独立给下一步：
 *   A1 装载断言：本插件的工具在某层 tools 里真存在（能调用 = 装载成功）
 *   A2 注入断言：systemPrompt.assemble() 的成品里含本次词库指纹 marker
 *   A3 路由断言：当前 provider/model 命中某个档案（自命名 route 最容易漏配）
 * 全部只读，不写文件、不改宿主、不碰请求体。
 */
const MAX_WALK_NODES = 4000
const MAX_TEXT_FOR_SCAN = 400_000

/** 从 assemble() 结果里尽量抽出可扫描的文本（形状未知，做防御式遍历）。 */
export function collectScanText(assembly) {
  const out = []
  let budget = MAX_TEXT_FOR_SCAN
  let visited = 0
  const seen = new Set()

  const push = (s) => {
    if (typeof s !== 'string' || s.length === 0) return
    if (budget <= 0) return
    const take = s.slice(0, budget)
    out.push(take)
    budget -= take.length
  }

  const walk = (node) => {
    if (node == null || budget <= 0 || visited >= MAX_WALK_NODES) return
    if (typeof node === 'string') {
      push(node)
      return
    }
    if (typeof node !== 'object') return
    if (seen.has(node)) return
    seen.add(node)
    visited += 1
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === 'marker' || k === 'text' || k === 'content' || k === 'sections' || k === 'system' || k === 'prompt' || k === 'name') {
        walk(v)
      }
    }
    // 兜底：上面没覆盖到的形状，整份序列化再扫一次（受预算约束）
    if (out.length === 0) {
      try {
        push(JSON.stringify(node))
      } catch {
        /* 循环引用等，忽略 */
      }
    }
  }

  walk(assembly)
  return out.join('\n')
}

export async function runVerify({ services, state, words, protocol, profiles, route }) {
  const layers = []

  // ---- A1 装载 ----
  const toolNames = ['purge_kit_status', 'purge_kit_verify', 'purge_kit_profiles', 'purge_kit_protocol']
  const found = []
  const missing = []
  for (const scope of Object.entries(state.planted || {})) {
    const [label, names] = scope
    for (const n of toolNames) {
      if (Array.isArray(names) && names.includes(n)) found.push(`${label}:${n}`)
      else missing.push(`${label}:${n}`)
    }
  }
  const a1 = found.length > 0
  layers.push({
    id: 'A1',
    name: '装载断言（工具可调用）',
    verdict: a1 ? 'PASS' : 'FAIL',
    evidence: { plantedScopes: Object.keys(state.planted || {}), found, missing, loadedAt: state.loadedAt, loadErrors: state.loadErrors || [] },
    next: a1
      ? (state.loadErrors || []).length ? `装载成功但有告警：${state.loadErrors.join('；')}` : ''
      : '插件未进当前 profile 条目表：确认 cordis.patch.yml 的 insert 行存在、包放在 ~/.dsh/plugins/ 下，且宿主已重启读条目；装载期错误见 evidence.loadErrors。',
  })

  // ---- A2 注入 ----
  let a2 = false
  let a2evidence = {}
  // assemble() 只调一次：它要把整份系统提示词拼起来，重复调是白花时间。
  // 扫出来的文本留给 A5 复用，避免两次调用之间宿主状态变化导致两段判据不一致。
  let assembledScan = null
  // 仪表盘模式（injectWords=false）：本包不注入，A2 的前提不成立 → 判 SKIP，不判 FAIL。
  // 「没注入」是配置决定，不是故障；判 FAIL 会让人误以为装坏了。
  const injectOff = state.config && state.config.injectWords === false
  const sp = services.systemPrompt
  if (injectOff) {
    a2evidence = {
      reason: '本包未开启注入（config.injectWords=false）',
      mode: 'dashboard',
      wordsMode: words.mode,
      wordsHash: words.hash.slice(0, 16),
      note: '词库指纹由本包维护但不进系统提示词；注入由别的插件负责。',
    }
  } else if (!sp || typeof sp.assemble !== 'function') {
    a2evidence = { reason: 'systemPrompt 服务缺席' }
  } else if (state.sectionError) {
    a2evidence = { reason: 'section 注册当时失败', error: state.sectionError }
  } else {
    try {
      const assembly = await sp.assemble()
      const scan = collectScanText(assembly)
      assembledScan = scan
      a2 = scan.includes(words.marker) || scan.includes(words.sentinel)
      a2evidence = {
        marker: words.marker,
        sentinel: words.sentinel,
        matchedBy: scan.includes(words.marker) ? 'marker' : scan.includes(words.sentinel) ? 'sentinel' : 'none',
        scanChars: scan.length,
        wordsMode: words.mode,
        wordsHash: words.hash.slice(0, 16),
        sectionOrder: state.sectionOrder,
      }
    } catch (error) {
      a2evidence = { reason: 'assemble() 调用失败', error: String(error?.message || error) }
    }
  }
  layers.push({
    id: 'A2',
    name: '注入断言（词库进到组装成品）',
    verdict: injectOff ? 'SKIP' : a2 ? 'PASS' : 'FAIL',
    evidence: a2evidence,
    next: injectOff
      ? '仪表盘模式：词库由本包维护但不注入（注入由别的插件负责）。要本包接管注入，把 config.injectWords 改回 true。'
      : a2
        ? ''
        : '检查 config.injectWords 是否为 true；若词库来自外部路径，核对 config.wordPack；若宿主把本段裁掉，提高 section order 或检查是否有别的插件覆盖了同名 section。',
  })

  // ---- A4 并存注入源（不判 PASS/FAIL，只报事实）----
  // 这一层存在的理由：A2 PASS 只说明「本包的词进了组装成品」，
  // 不代表「组装成品里只有本包的词」。另一套注入源同时在跑时，
  // token 翻倍、措辞闸可能互相打架 —— 这是使用者必须知道的事实。
  // 但仪表盘模式（injectWords=false）下，本包不注入，共存源不构成重复注入，
  // 此时应报 INFO 而不是 WARN —— 否则警告会一直响，却指不出要改什么。
  {
    const co = state.coexistence || { sources: [], warnings: [] }
    const injecting = !injectOff
    layers.push({
      id: 'A4',
      name: '并存检查（是否还有别的注入源）',
      verdict: co.sources.length ? (injecting ? 'WARN' : 'INFO') : 'PASS',
      evidence: {
        sources: co.sources,
        warnings: injecting ? co.warnings : [],
        thisPackageInjects: injecting,
        note: injecting
          ? '本包正在注入词库，与上述源并存会造成重复注入。'
          : '本包未注入（仪表盘模式），上述源不与本包构成重复注入。',
      },
      next: co.sources.length
        ? injecting
          ? co.warnings.join(' ')
          : '本包不注入，以上共存源由另一套负责；此记录供你核对双份内容是否真需要。'
        : '未发现其它已知注入源。',
    })
  }

  // ---- A5 协议断言（输出形态段是否真进了组装成品）----
  // 与 A2 分开的理由：词库管口径、协议管分段，两者会被不同的截断动作打掉。
  // 「词库进去了但协议没进去」是一种真实故障（section 数量、order 冲突、开关只改了一半），
  // 合并成一个断言就看不出来。
  {
    const packMode = String(state.config?.protocolPack || 'auto').toLowerCase()
    const protoOff = injectOff || packMode === 'off'
    let verdict = 'SKIP'
    let evidence = {}
    let next = ''

    if (protoOff) {
      evidence = {
        reason: injectOff ? '本包未开启注入（config.injectWords=false）' : '协议段已按配置关闭（config.protocolPack=off）',
        configured: packMode,
        note: '词库第七节仍给要点；要完整协议段就开回注入。',
      }
      next = '要本包注入协议段：config.injectWords=true 且 config.protocolPack 不为 off。'
    } else if (!protocol || !protocol.sentinel) {
      evidence = { reason: '没有协议指纹（protocol 对象未构建）' }
      next = '检查 lib/protocol.js 是否被装载；protocolPack 为 auto/google/universal 时它必须构建。'
    } else if (state.protocolSectionError) {
      verdict = 'FAIL'
      evidence = { reason: 'section 注册当时失败', error: state.protocolSectionError }
      next = '看 evidence.error：常见原因是同名 section 已被别的插件占用，或 order 与词库段冲突。'
    } else if (assembledScan == null) {
      evidence = { reason: 'A2 未取到组装成品（systemPrompt 缺席或 assemble() 失败），无从扫描' }
      next = '先把 A2 修通：协议段与词库段共用同一条注入链路。'
    } else {
      const byMarker = assembledScan.includes(protocol.marker)
      const bySentinel = assembledScan.includes(protocol.sentinel)
      verdict = byMarker || bySentinel ? 'PASS' : 'FAIL'
      evidence = {
        marker: protocol.marker,
        sentinel: protocol.sentinel,
        matchedBy: byMarker ? 'marker' : bySentinel ? 'sentinel' : 'none',
        family: protocol.family,
        zeroWidth: Boolean(protocol.zeroWidth),
        hash: String(protocol.hash || '').slice(0, 16),
        sectionOrder: state.protocolSectionOrder,
        scanChars: assembledScan.length,
      }
      next = verdict === 'PASS'
        ? ''
        : '协议段没进组装成品：确认 state.protocolRegistered 为 true；若词库段 PASS 而这里 FAIL，多半是第二段被 order 更高的 section 覆盖或宿主只保留单段。'
    }

    layers.push({
      id: 'A5',
      name: '协议断言（输出形态段进到组装成品）',
      verdict,
      evidence,
      next,
    })
  }

  // ---- A3 路由档案 ----
  const r = route || state.lastRoute || null
  const match = r ? profiles.matchProfile ? profiles.matchProfile(state.profiles, r) : { profile: null, how: 'none' } : { profile: null, how: 'no-route' }
  const a3 = Boolean(match.profile)
  layers.push({
    id: 'A3',
    name: '路由断言（provider/model 命中档案）',
    verdict: a3 ? 'PASS' : r ? 'FAIL' : 'SKIP',
    evidence: { route: r, profileId: match.profile?.id ?? null, how: match.how, profileCount: (state.profiles || []).length },
    next: a3
      ? ''
      : r
        ? `未匹配到档案：把 provider/model 名加进入某档案的 matchGlob（自命名 route 请用 glob，如 "*gemini*"）。`
        : '还没有观测到模型路由：发一轮对话或调用 purge_kit_profiles（带 provider/model）后再验。',
  })

  const pass = layers.filter((l) => l.verdict === 'PASS').length
  const fail = layers.filter((l) => l.verdict === 'FAIL').length
  const skip = layers.filter((l) => l.verdict === 'SKIP' || l.verdict === 'INFO').length
  // 顶层判定：只要没有 FAIL，且至少两层给出了肯定结论，就算通过。
  // SKIP/INFO（不适用、仅供参考）不参与计数 —— 它们既不是通过也不是失败。
  const verdict = fail === 0 && pass >= 2 ? 'PASS' : fail === 0 ? 'PARTIAL' : 'FAIL'
  return {
    ok: verdict !== 'FAIL',
    verdict,
    hostBundle: state.hostBundle || 'unknown',
    summary: { pass, fail, skip },
    layers,
  }
}
