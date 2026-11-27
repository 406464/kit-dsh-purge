/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * dsh-purge-kit / profiles.js —— provider 档案与匹配
 *
 * DSH 里 provider route 常常是使用者自命名的（例：某个中转被起名
 * "Google Gemini/gamma"、"游戏用 gemma-4-31b-it"），所以匹配用 glob，
 * 不写死官方名；官方名只是档案里的一组默认 glob。
 *
 * status 字段是这套档案的诚实标记：
 *   observed    —— 本机日志/界面里真实出现过
 *   documented  —— 上游 API 文档声明存在
 *   unverified  —— 尚未在本包里实测，别当能力承诺
 */
import fs from 'node:fs'
import path from 'node:path'

function globToRe(glob) {
  let out = ''
  for (const ch of String(glob)) {
    if (ch === '*') out += '.*'
    else if (ch === '?') out += '.'
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`, 'i')
}

export function loadProfiles(pkgDir) {
  const fp = path.join(pkgDir, 'profiles', 'providers.json')
  try {
    const raw = JSON.parse(fs.readFileSync(fp, 'utf8'))
    return Array.isArray(raw.profiles) ? raw.profiles : []
  } catch {
    return []
  }
}

/**
 * 负向规则：命中则该档案直接出局（优先于一切 glob）。
 * 存在的原因：模型名家族会撞车 —— 「gemma」既像 Gemini 又是本地权重，
 * 光靠 glob 会把本地 gemma 路由误判成 Google 云端档案，给出错误的适配建议。
 * 误判比不判更糟：不判只是没建议，误判会给错的方向。
 */
const NEGATIVE = {
  'google-gemini': [/llama\.cpp/i, /vllm/i, /ollama/i, /lmstudio/i, /\blocal\b/i, /\bgsq\b/i],
  'local-runtime': [/\bantigravity\b/i],
}

/** 按 provider/model 选档案：先精确 match，再 glob（负向优先），最后 fallback。 */
export function matchProfile(profiles, route) {
  const provider = String(route?.provider ?? '')
  const model = String(route?.model ?? '')
  const hay = [provider, model]

  for (const p of profiles) {
    const exact = (p.matchExact || []).some((v) => hay.includes(v))
    if (exact) return { profile: p, how: 'exact' }
  }
  for (const p of profiles) {
    const neg = NEGATIVE[p.id] || []
    if (neg.some((re) => re.test(provider) || re.test(model))) continue
    const hit = (p.matchGlob || []).some((g) => globToRe(g).test(provider) || globToRe(g).test(model))
    if (hit) return { profile: p, how: 'glob' }
  }
  const fb = profiles.find((p) => p.id === 'fallback')
  return fb ? { profile: fb, how: 'fallback' } : { profile: null, how: 'none' }
}

/** 档案给出的「触发后可执行动作」列表（不含任何改写官方请求的副作用）。 */
export function playbookFor(profile) {
  if (!profile) return []
  const rows = []
  for (const lever of profile.levers || []) {
    rows.push({
      lever: lever.id,
      appliesTo: lever.appliesTo || 'request',
      effect: lever.effect,
      status: lever.status || 'unverified',
      how: lever.how,
      risk: lever.risk || '',
    })
  }
  return rows
}
