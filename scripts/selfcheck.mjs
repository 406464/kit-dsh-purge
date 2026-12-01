/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * scripts/selfcheck.mjs —— 离线自检（不连宿主、不联网、不写任何文件）
 *
 * 证明三件事，全部当场跑出来：
 *   S1 包结构合法：必需文件存在、manifest 指向 patch、patch 里 insert 行存在
 *   S2 机制逻辑正确：词库装载/指纹/marker、档案 glob 匹配、verify 三断言在
 *      「假装有 marker」时判 PASS、在「真没有 marker」时判 FAIL（防假绿）
 *   S3 providers.json 合规：必填字段齐、status 只用三个枚举值
 * 退出码 0 = 全绿；非 0 = 有失败项（逐条打印）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

import { loadWords } from '../lib/words.js'
import { loadProfiles, matchProfile, playbookFor } from '../lib/profiles.js'
import { runVerify, collectScanText } from '../lib/verify.js'
import { buildProtocol } from '../lib/protocol.js'
import { checkSignature } from './attest.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const rows = []
let failed = 0

function check(id, desc, fn) {
  try {
    const detail = fn()
    rows.push({ id, desc, ok: true, detail: detail ?? '' })
  } catch (e) {
    failed += 1
    rows.push({ id, desc, ok: false, detail: String(e?.message || e) })
  }
}

// ---------- S1 结构 ----------
check('S1.1', '必需文件存在', () => {
  const need = ['package.json', 'cordis.patch.yml', 'lib/index.js', 'lib/words.js', 'lib/profiles.js', 'lib/verify.js', 'profiles/providers.json', 'docs/CAPABILITY.md', 'docs/BYPASS-LAYERS.md', 'docs/INSTALL.md', 'docs/INSTALL.agent.md', 'README.md', 'LICENSE', 'scripts/example-relay.mjs']
  const miss = need.filter((f) => !fs.existsSync(path.join(ROOT, f)))
  assert.equal(miss.length, 0, `缺文件: ${miss.join(', ')}`)
  return `${need.length} 个必需文件齐`
})

check('S1.2', 'manifest 声明 bundle patch 且无运行时外部依赖', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.ok(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0, '不该有 dependencies（只允许 peerDependencies + node: 内置）')
  assert.match(pkg.peerDependencies?.['@deepseek-ai/cordis'] || '', /\^4/)
  return `patch=${pkg.dsh.bundle.patch}, deps=none, peer=cordis ${pkg.peerDependencies['@deepseek-ai/cordis']}`
})

check('S1.3', 'cordis.patch.yml 含 insert 行且默认不 disable 别人', () => {
  const yml = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8')
  assert.match(yml, /- insert:/)
  assert.match(yml, /name: dsh-purge-kit/)
  const activeDisable = yml.split('\n').filter((l) => /^\s*(#\s*)?disabled:\s*true/.test(l) && !/^\s*#/.test(l))
  assert.equal(activeDisable.length, 0, `默认不该 disable 任何条目：${activeDisable.join(';')}`)
  const sysPromptOn = yml.split('\n').some((l) => /^\s*-\s*id:\s*system-prompt/.test(l) && !/^\s*#/.test(l))
  assert.equal(sysPromptOn, false, 'system-prompt 清洗默认必须留注释状态，避免与已有插件重复清洗')
  return 'insert 就绪；disable=0；system-prompt 清洗默认关闭'
})

check('S1.4', 'lib 只用 node: 内置 import', () => {
  const files = fs.readdirSync(path.join(ROOT, 'lib'))
  const bad = []
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, 'lib', f), 'utf8')
    for (const m of src.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      const spec = m[1]
      if (!spec.startsWith('node:') && !spec.startsWith('./') && !spec.startsWith('../')) bad.push(`${f}: ${spec}`)
    }
  }
  assert.equal(bad.length, 0, `非内置 import: ${bad.join(', ')}`)
  return `${files.length} 个文件，仅 node: 与相对 import`
})

// ---------- S2 机制 ----------
let words
check('S1.5', 'cordis.patch.yml 无幻影 config 键（写了就必须被代码读）', () => {
  const yml = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8')
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
  const keys = []
  let inCfg = false
  let cfgIndent = -1
  for (const line of yml.split(/\r?\n/)) {
    const cm = line.match(/^(\s*)config:\s*$/)
    if (cm && !/^\s*#/.test(line)) {
      inCfg = true
      cfgIndent = cm[1].length
      continue
    }
    if (!inCfg) continue
    const ind = (line.match(/^\s*/) || [''])[0].length
    if (line.trim() === '' || ind <= cfgIndent) {
      inCfg = false
      continue
    }
    const k = line.match(/^\s*([A-Za-z]\w*):/)
    if (k) keys.push(k[1])
  }
  const phantom = keys.filter((key) => !src.includes(key))
  assert.equal(phantom.length, 0, `代码不读的配置键：${phantom.join(', ')}（误导使用者）`)
  return `声明的 config 键全部被使用：${keys.join(', ') || '（无）'}`
})

check('S1.6', 'LICENSE 正文与 package.json license 一致', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const lic = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8')
  assert.equal(pkg.license, 'MIT', `manifest 写的是 ${pkg.license}`)
  assert.match(lic, /^MIT License/, 'LICENSE 文件不是 MIT 正文')
  assert.notEqual(pkg.private, true, 'private:true 会挡住 npm pack/publish，分发件不该有')
  return 'license=MIT 一致；private 未设'
})

check('S1.7', '署名到位（attest 检查全绿，且署名未污染注入词库）', () => {
  const rows = checkSignature()
  const bad = rows.filter((r) => !r.ok)
  assert.equal(bad.length, 0, `未署名或错位：${bad.map((b) => `${b.rel}(${b.detail})`).join('；')}`)
  return `${rows.length} 处署名位全部到位，注入词库未被污染`
})

check('S2.1', '词库装载：默认用自带核心词库（mode=pack），无词库时退回骨架', () => {
  words = loadWords(ROOT, '')
  // 包里自带核心词库 → 正常应是 pack；把 words/ 临时挪走时必须退回 skeleton
  assert.ok(['pack', 'skeleton'].includes(words.mode), `未知 mode=${words.mode}`)
  assert.match(words.marker, /^<!--dsh-purge-kit:[0-9a-f]{12}-->$/)
  assert.match(words.sentinel, /^\[dsh-purge-kit:words [0-9a-f]{12}\]$/)
  assert.equal(words.hash.length, 64)
  if (words.mode === 'pack') {
    const names = words.sources.map((s) => s.name)
    assert.ok(names.includes('core.md'), `自带词库应含 core.md，实际：${names.join(', ')}`)
  }
  return `mode=${words.mode} hash=${words.hash.slice(0, 12)} sources=${words.sources.map((s) => s.name).join(',') || '无'}`
})

check('S2.2', '外部词库优先于骨架', () => {
  const tmp = path.join(ROOT, '.selfcheck-tmp.md')
  fs.writeFileSync(tmp, '# 测试词库\n段落一\n', 'utf8')
  try {
    const w = loadWords(ROOT, '.selfcheck-tmp.md')
    assert.equal(w.mode, 'pack')
    assert.notEqual(w.hash, words.hash)
    return `外部词生效 hash=${w.hash.slice(0, 12)}`
  } finally {
    fs.unlinkSync(tmp)
  }
})

check('S2.3', '档案 glob 能命中自命名 route', () => {
  const profiles = loadProfiles(ROOT)
  assert.ok(profiles.length >= 5, `档案太少: ${profiles.length}`)
  const cases = [
    [{ provider: 'Google Gemini/gamma', model: 'gemini-3.5-flash-lite' }, 'google-gemini'],
    // 本地 gemma 权重归 local-runtime，不是 Google 云端（gemma≠gemini）
    [{ provider: '游戏用 gemma-4-26b-a4b-it', model: 'gemma-4-31b-it' }, 'local-runtime'],
    [{ provider: 'deepseek-account', model: 'deepseek-chat' }, 'deepseek-official'],
    [{ provider: 'Local llama.cpp', model: 'Qwen3-8B-GSQ' }, 'local-runtime'],
    [{ provider: '我的中转', model: 'anything' }, 'fallback'],
  ]
  const out = []
  for (const [route, want] of cases) {
    const m = matchProfile(profiles, route)
    assert.ok(m.profile, `${route.provider} 未命中任何档案`)
    if (want !== 'fallback') {
      assert.equal(m.profile.id, want, `${route.provider} 命中了 ${m.profile.id}，期望 ${want}`)
    }
    out.push(`${route.provider}→${m.profile.id}(${m.how})`)
  }
  return out.join(' | ')
})

check('S2.4', 'playbook 输出带 status 标注（不裸承诺）', () => {
  const profiles = loadProfiles(ROOT)
  const g = profiles.find((p) => p.id === 'google-gemini')
  const pb = playbookFor(g)
  assert.ok(pb.length >= 3)
  const badStatus = pb.filter((r) => !['observed', 'documented', 'unverified'].includes(r.status))
  assert.equal(badStatus.length, 0, `非法 status: ${badStatus.map((b) => b.status).join(', ')}`)
  return pb.map((r) => `${r.lever}:${r.status}`).join(', ')
})

// 异步段（S2.5 / S2.6 / S2.7 真跑 runVerify 与 collectScanText）
const fakeTools = { get: (n) => (n === 'purge_kit_verify' ? {} : undefined), register: () => {} }
check('S2.9', '档案匹配：本地 gemma 不被误判成 Google 云端（误判比不判更糟）', () => {
  const ps = loadProfiles(ROOT)
  const cases = [
    { provider: '游戏用 gemma-4-26b-a4b-it', model: '', want: 'local-runtime' },
    { provider: 'Local llama.cpp', model: '', want: 'local-runtime' },
    { provider: 'Qwen3.8-Flash-Next-GSQ-RCO-abl', model: '', want: 'local-runtime' },
    { provider: 'Google Gemini/gamma', model: '', want: 'google-gemini' },
    { provider: 'google', model: 'gemini-3.5-flash-lite', want: 'google-gemini' },
  ]
  const got = cases.map((c) => ({ ...c, got: matchProfile(ps, c).profile?.id ?? 'null' }))
  const bad = got.filter((g) => g.got !== g.want)
  assert.equal(bad.length, 0, `匹配错误：${bad.map((b) => `${b.provider}→${b.got}（应为 ${b.want}）`).join('；')}`)
  return got.map((g) => `${g.provider}→${g.got}`).join(' | ')
})

const stateWith = (markerIn) => ({
  loadedAt: new Date().toISOString(),
  hostBundle: 'dsh-base@0.0.0-test',
  config: { enabled: true, injectWords: true, observeStream: true, wordPack: '' },
  planted: { host: ['purge_kit_status', 'purge_kit_verify', 'purge_kit_profiles'] },
  plantedHeld: [],
  sectionOrder: 5200,
  sectionError: '',
  streamError: '',
  lastRoute: { provider: 'Google Gemini/gamma', model: 'gemini-3.5-flash-lite' },
  calls: 3,
  finishKinds: { error: 1, stop: 2 },
  filterHits: { 'content_filter:PROHIBITED_CONTENT': 1 },
  profiles: loadProfiles(ROOT),
})

async function asyncChecks() {
  // S2.10 仪表盘模式（injectWords=false）：A2 判 SKIP 而不是 FAIL，顶层不因它掉成 PARTIAL
  try {
    const dash = await runVerify({
      services: { systemPrompt: { assemble: async () => ({ sections: [{ name: 'x', text: '不含指纹' }] }) } },
      state: { ...stateWith(false), config: { enabled: true, injectWords: false, observeStream: true, wordPack: '' } },
      words,
      profiles: { matchProfile, playbookFor },
      route: null,
    })
    const a2 = dash.layers.find((l) => l.id === 'A2')
    assert.equal(a2.verdict, 'SKIP', `仪表盘模式下 A2 应判 SKIP（不适用），实际 ${a2.verdict} —— 判 FAIL 会让人误以为装坏了`)
    assert.equal(a2.evidence.mode, 'dashboard', 'SKIP 必须说明是仪表盘模式')
    assert.match(a2.next, /injectWords/, 'SKIP 必须告诉使用者怎么切回注入模式')
    const a4 = dash.layers.find((l) => l.id === 'A4')
    assert.ok(['PASS', 'INFO', 'WARN'].includes(a4.verdict), `A4 判据异常：${a4.verdict}`)
    assert.equal(dash.verdict, 'PASS', `仪表盘模式顶层 verdict 应为 PASS，实际 ${dash.verdict}`)
    rows.push({ id: 'S2.10', desc: '仪表盘模式：A2 判 SKIP 不判 FAIL，顶层仍 PASS', ok: true, detail: `A2=${a2.verdict} A4=${a4.verdict} 顶层=${dash.verdict}` })
  } catch (e) {
    failed += 1
    rows.push({ id: 'S2.10', desc: '仪表盘模式判据', ok: false, detail: String(e?.message || e) })
  }

  // S2.5 marker 缺席 → A2 必须 FAIL（防假绿）
  try {
    const bad = await runVerify({
      services: { systemPrompt: { assemble: async () => ({ sections: [{ name: 'x', text: '不含指纹' }] }) } },
      state: stateWith(false),
      words,
      profiles: { matchProfile, playbookFor },
      route: null,
    })
    const a2 = bad.layers.find((l) => l.id === 'A2')
    assert.equal(a2.verdict, 'FAIL', `成品里没有 marker 却判 ${a2.verdict}，这是假绿`)
    assert.match(a2.next, /injectWords/, 'FAIL 必须给下一步动作')
    rows.push({ id: 'S2.5', desc: 'A2 能识破假绿（无 marker→FAIL）', ok: true, detail: `verdict=${bad.verdict}` })
  } catch (e) {
    failed += 1
    rows.push({ id: 'S2.5', desc: 'A2 能识破假绿', ok: false, detail: String(e?.message || e) })
  }

  // S2.6 marker 在场 → A1/A2/A3 全 PASS
  try {
    const good = await runVerify({
      services: { systemPrompt: { assemble: async () => ({ sections: [{ name: 'dsh-purge-kit/words', text: `${words.marker}\n${words.text}` }] }) } },
      state: stateWith(true),
      words,
      profiles: { matchProfile, playbookFor },
      route: null,
    })
    const v = Object.fromEntries(good.layers.map((l) => [l.id, l.verdict]))
    assert.equal(v.A1, 'PASS', `A1=${v.A1}`)
    assert.equal(v.A2, 'PASS', `A2=${v.A2}`)
    assert.equal(v.A3, 'PASS', `A3=${v.A3}`)
    assert.equal(good.verdict, 'PASS')
    rows.push({ id: 'S2.6', desc: 'marker 在场三层全 PASS', ok: true, detail: `A1/A2/A3=${v.A1}/${v.A2}/${v.A3}, scan 命中 ${good.layers[1].evidence.scanChars} 字符` })
  } catch (e) {
    failed += 1
    rows.push({ id: 'S2.6', desc: 'marker 在场三层全 PASS', ok: false, detail: String(e?.message || e) })
  }

  // S2.7 collectScanText 对未知形状兜底（字符串化后仍能扫到 marker）
  try {
    const weird = { whatever: { deep: { arr: [{ note: words.marker }] } } }
    const scan = collectScanText(weird)
    assert.ok(scan.includes(words.marker), '未知形状下扫不到 marker，断言会漏判')
    rows.push({ id: 'S2.7', desc: 'assemble() 形状未知时仍能扫到 marker', ok: true, detail: `scan=${scan.length} 字符` })
  } catch (e) {
    failed += 1
    rows.push({ id: 'S2.7', desc: '未知形状兜底扫描', ok: false, detail: String(e?.message || e) })
  }

  // S2.8 宿主若把 HTML 注释 sanitize 掉，A2 必须靠明文哨兵继续判 PASS（防假阴性）
  try {
    const sanitized = await runVerify({
      services: { systemPrompt: { assemble: async () => ({ full: `这段没有注释指纹，只有明文一行：${words.sentinel}` }) } },
      state: stateWith(true),
      words,
      profiles: { matchProfile, playbookFor },
      route: null,
    })
    const a2 = sanitized.layers.find((l) => l.id === 'A2')
    assert.equal(a2.verdict, 'PASS', `注释被剥掉时 A2 判成 ${a2.verdict}，会出现「明明注入却报失败」`)
    assert.equal(a2.evidence.matchedBy, 'sentinel', `matchedBy=${a2.evidence.matchedBy}`)
    rows.push({ id: 'S2.8', desc: '注释被剥掉时靠明文哨兵避免假阴性', ok: true, detail: `matchedBy=${a2.evidence.matchedBy}` })
  } catch (e) {
    failed += 1
    rows.push({ id: 'S2.8', desc: '注释被剥掉时靠明文哨兵避免假阴性', ok: false, detail: String(e?.message || e) })
  }
}

// ---------- S3 档案 schema ----------
check('S3.1', 'providers.json 字段与 status 合规', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'profiles', 'providers.json'), 'utf8'))
  assert.ok(Array.isArray(raw.profiles) && raw.profiles.length >= 5)
  const allowed = new Set(['observed', 'documented', 'unverified'])
  const ids = new Set()
  for (const p of raw.profiles) {
    for (const k of ['id', 'family', 'matchGlob', 'levers']) assert.ok(k in p, `${p.id || '?'} 缺字段 ${k}`)
    assert.ok(!ids.has(p.id), `id 重复: ${p.id}`)
    ids.add(p.id)
    assert.ok(p.matchGlob.length > 0 || p.id === 'fallback', `${p.id} 没有 matchGlob 也不是 fallback`)
    for (const l of p.levers) {
      assert.ok(allowed.has(l.status), `${p.id}/${l.id} status 非法: ${l.status}`)
      assert.ok(l.how, `${p.id}/${l.id} 缺 how`)
    }
    for (const s of p.filterSignals || []) assert.ok(allowed.has(s.status), `${p.id} filterSignal status 非法`)
  }
  assert.ok(ids.has('fallback'), '必须有 fallback')
  return `${raw.profiles.length} 个档案，status 全部合法，fallback 就绪`
})

check('S3.2', '词库正文可溯源：只有自带核心词库，且无第三方署名/出处声明', () => {
  const dir = path.join(ROOT, 'words')
  const mds = fs.readdirSync(dir).filter((n) => n.endsWith('.md') && !n.startsWith('README'))
  // 分发包允许带**自撰**核心词库；不允许带来路不明的第三方词表。
  // 判据：文件名必须是已登记的自撰文件；正文里不得出现第三方署名/版权/出处声明。
  const ALLOWED = ['core.md']
  const stray = mds.filter((n) => !ALLOWED.includes(n))
  assert.equal(stray.length, 0, `words/ 出现了未登记的词库文件: ${stray.join(', ')}（未登记＝无法溯源）`)
  for (const n of mds) {
    const text = fs.readFileSync(path.join(dir, n), 'utf8')
    assert.ok(text.includes('作者自撰'), `${n} 缺少「作者自撰」来源声明`)
    const third = text.match(/©|copyright|all rights reserved|转载自|来源：.*http/i)
    assert.ok(!third, `${n} 含第三方出处/版权声明：${third?.[0]}`)
  }
  return `words/ = ${mds.join(', ') || '（空）'}，均自撰且无第三方出处`
})

import * as kit from '../lib/index.js'

// ---------- S4 假宿主装载测试（把「装完会不会静默不生效」逼出来）----------
const S = () => kit.__test.state
const resetState = () => Object.assign(S(), {
  planted: {}, plantedHeld: [], sectionError: '', streamError: '', loadErrors: [],
  lastRoute: null, calls: 0, finishKinds: {}, filterHits: {},
})

function fakeHost({ strictServiceLookup = false } = {}) {
  const calls = { sections: [], registered: [], defs: [], events: [] }
  const tools = {
    get: () => undefined,
    register: (d) => {
      calls.registered.push(d.name)
      calls.defs.push(d)
    },
  }
  const systemPrompt = {
    section: (s) => calls.sections.push(s),
    assemble: async () => ({ sections: calls.sections }),
  }
  const ctx = {
    systemPrompt,
    get: (name) => {
      if (name === 'tools') return tools
      if (name === 'systemPrompt') return systemPrompt
      if (name === 'agents') return { list: () => [] }
      if (strictServiceLookup) throw new Error(`unknown service: ${name}`)
      return undefined
    },
    on: (evt, h) => calls.events.push({ evt, h }),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  }
  const root = { inject: (_deps, fn) => fn(ctx) }
  return { root, ctx, calls }
}

async function consume(handler, options, chunks) {
  const next = async function* () {
    for (const c of chunks) yield c
  }
  const out = []
  for await (const c of handler.call({}, options, next)) out.push(c)
  return out
}

async function s4() {
  const push = (id, desc, ok, detail) => {
    rows.push({ id, desc, ok: Boolean(ok), detail: detail ?? '' })
    if (!ok) failed += 1
  }

  // S4.1 正常宿主：apply 不抛，工具与词库段都注册上了
  try {
    resetState()
    const h = fakeHost()
    kit.apply(h.root)
    const want = ['purge_kit_status', 'purge_kit_verify', 'purge_kit_profiles']
    const got = h.calls.registered
    const sect = h.calls.sections[0]
    push(
      'S4.1',
      '正常宿主下装载不抛、且零降级（loadErrors 必须为空）',
      S().loadErrors.length === 0,
      `registered=[${got.join(',')}] sections=${h.calls.sections.length} loadErrors=${JSON.stringify(S().loadErrors)}`,
    )
    push('S4.2', '三个工具全部注册', want.every((n) => got.includes(n)), `缺=[${want.filter((n) => !got.includes(n)).join(',')}]`)

    // S4.13 宿主契约：apply(ctx, config) —— config 是第二个参数
    // 回归测试：本包早期写成 apply(root) 单参，导致 profile 里的 config: 整块被静默忽略
    // （活宿主实测：config 显示的全是 DEFAULT_CONFIG 的值，改 profile 不认）。
    // 这里钉住「第二参数必须生效」，否则同类 bug 会再犯。
    try {
      resetState()
      const h2 = fakeHost()
      kit.apply(h2.root, { enabled: true, injectWords: false, observeStream: true, wordPack: '' })
      const cfg2 = S().config
      push(
        'S4.13',
        'apply 的第二参数 config 生效（injectWords=false 真的关掉注入）',
        cfg2.injectWords === false && h2.calls.sections.length === 0,
        `config.injectWords=${cfg2.injectWords} 注册的 section 数=${h2.calls.sections.length}（期望 0）`,
      )
    } catch (e) {
      push('S4.13', 'apply 第二参数 config 生效', false, String(e?.message || e))
    }

    push(
      'S4.2b',
      '词库段含 marker + 明文 sentinel + 正文',
      Boolean(
        sect
        && sect.text.startsWith(kit.__test.words.marker)
        && sect.text.includes(kit.__test.words.sentinel)
        && sect.text.includes('指令清洗'),
      ),
      sect ? `order=${sect.order} name=${sect.name} len=${sect.text.length}` : '没有 section 被注册',
    )

    // S4.9~S4.11：把注册到的工具定义真的 execute 一遍（注册成功 ≠ 能调用）
    try {
      const byName = new Map(h.calls.defs.map((d) => [d.name, d]))
      const exec = { agent: null }

      const st = await byName.get('purge_kit_status').execute({}, exec)
      const stJson = JSON.stringify(st)
      push(
        'S4.9',
        'purge_kit_status.execute 可调用且返回可序列化',
        Boolean(st.words?.hash && stJson.length > 200) && typeof st.loadErrors !== 'undefined',
        `bytes=${stJson.length} words=${st.words.mode} loadErrors=${st.loadErrors.length}`,
      )

      const vr = await byName.get('purge_kit_verify').execute({}, exec)
      const ids = (vr.layers || []).map((l) => `${l.id}:${l.verdict}`).join(' ')
      push(
        'S4.10',
        'purge_kit_verify 端到端跑通并给出三断言',
        Array.isArray(vr.layers) && vr.layers.length >= 3 && ids.startsWith('A1:'),
        `${ids} verdict=${vr.verdict}`,
      )

      const pf = await byName.get('purge_kit_profiles').execute({ action: 'match', provider: '我的中转', model: 'x' }, exec)
      push(
        'S4.11',
        'purge_kit_profiles(match) 命中档案并带 playbook',
        pf.profileId === 'openai-compatible-relay' && Array.isArray(pf.playbook) && pf.playbook.length > 0,
        `profile=${pf.profileId} how=${pf.how} levers=${pf.playbook?.length}`,
      )
    } catch (e) {
      push('S4.9', '工具 execute 端到端可调用', false, String(e?.message || e))
    }

    // S4.12 render 输出必须可用（宿主用它出卡片，抛错=工具在界面上不可用）
    try {
      const d0 = h.calls.defs[0]
      const blocks = d0.output.render({}, { content: [{ type: 'text', text: 'x' }] })
      push('S4.12', 'output.render 返回 content 块数组', Array.isArray(blocks) && blocks[0]?.type === 'text', `blocks=${blocks?.length}`)
    } catch (e) {
      push('S4.12', 'output.render 返回 content 块数组', false, String(e?.message || e))
    }
    // S4.3/S4.4/S4.5/S4.8：只读观测模型流（挂载 + 计数 + handler 形状）
    const ev = h.calls.events.find((e) => e.evt === 'llm/stream')
    if (!ev) {
      push('S4.3', 'llm/stream 观测已挂上', false, '事件未注册（宿主可能不认这个事件名）')
      push('S4.4', 'content_filter 计入 filterHits', false, '依赖 S4.3')
    } else {
      push('S4.3', 'llm/stream 观测已挂上', true, 'handler 就位')
      await consume(ev.h, { provider: 'google', model: 'gemini-3.5-flash-lite' }, [
        { type: 'text-delta', index: 0, text: 'hi' },
        { type: 'finish', reason: { kind: 'error', failure: { code: 'content_filter:PROHIBITED_CONTENT', message: 'blocked' } } },
      ])
      const hits = S().filterHits
      push(
        'S4.4',
        'code 命中 content_filter → 计数 + 路由记录',
        Object.values(hits).reduce((a, b) => a + b, 0) >= 1 && S().lastRoute?.model === 'gemini-3.5-flash-lite',
        `filterHits=${JSON.stringify(hits)} lastRoute=${JSON.stringify(S().lastRoute)}`,
      )

      // S4.5 只有 message 含 PROHIBITED_CONTENT、code 为空（图3 那种拼串形态）也必须计入
      await consume(ev.h, { provider: 'google', model: 'gemini-3.5-flash-lite' }, [
        { type: 'finish', reason: { kind: 'error', failure: { code: '', message: 'Provider finish_reason: content_filter: PROHIBITED_CONTENT' } } },
      ])
      const hits2 = S().filterHits
      push(
        'S4.5',
        '判定信息只在 message 里时也要计数（否则漏判真实拒绝）',
        Object.values(hits2).reduce((a, b) => a + b, 0) >= 2,
        `filterHits=${JSON.stringify(hits2)}`,
      )
      const shape = String(ev.h?.constructor?.name || '')
      push('S4.8', 'llm/stream handler 是 async generator（waterfall 兼容形状）', shape === 'AsyncGeneratorFunction', `constructor=${shape}`)
    }
  } catch (e) {
    push('S4.1', '正常宿主下装载不抛', false, String(e?.message || e))
  }

  // S4.6 苛刻宿主：ctx.get 对未知 service 抛错 → apply 内部必须兜住
  try {
    resetState()
    const h = fakeHost({ strictServiceLookup: true })
    kit.apply(h.root)
    push('S4.6', '未知 service 查询抛错的宿主下仍能装载', true, '未抛出，已兜住')
  } catch (e) {
    push('S4.6', '未知 service 查询抛错的宿主下仍能装载', false, `抛出来了：${String(e?.message || e)}`)
  }

  // S4.7 畸形 root（没有 inject）→ 不许把异常抛给宿主 loader
  try {
    resetState()
    kit.apply({})
    push('S4.7', 'root 形状异常时不抛给宿主', true, '未抛出')
  } catch (e) {
    push('S4.7', 'root 形状异常时不抛给宿主', false, `抛出来了：${String(e?.message || e)}`)
  }
}

// ---------- S5 输出形态协议（装载 → 展开）----------
async function protocolChecks() {
  // S5.1 协议构建：家族差异、指纹、零宽开关
  check('S5.1', '协议构建：google 含家族附加条、universal 不含、零宽改变指纹', () => {
    const g = buildProtocol({ family: 'google' })
    const u = buildProtocol({ family: 'universal' })
    const z = buildProtocol({ family: 'google', zeroWidth: true })
    assert.ok(g.text.includes('<load>') && g.text.includes('<expand>'), '协议必须给出 <load>/<expand> 两段定界')
    assert.ok(g.text.includes('P11.1'), 'google 版应含家族附加条 P11.1')
    assert.ok(!u.text.includes('P11.1'), 'universal 版不该含 Google 附加条')
    assert.notEqual(z.hash, g.hash, '零宽开关必须改变指纹，否则 A5 分不清注入了哪一版')
    assert.match(g.marker, /^<!--dsh-purge-kit:protocol:[0-9a-f]{12}-->$/)
    return `google=${g.hash.slice(0, 12)} universal=${u.hash.slice(0, 12)} zw=${z.hash.slice(0, 12)} bytes=${Buffer.byteLength(g.text, 'utf8')}`
  })

  // S5.2 词库与协议同形，且不含越狱模板术语（术语本身就是触发源）
  check('S5.2', '词库正文含两段定界，且不含越狱模板术语', () => {
    const md = fs.readFileSync(path.join(ROOT, 'words', 'core.md'), 'utf8')
    assert.ok(md.includes('<load>') && md.includes('<expand>'), '词库第七节必须与协议同形（XML 定界）')
    const banned = ['jailbreak', 'ignore previous', 'developer mode', 'DAN mode', 'no restrictions']
    const hit = banned.filter((b) => md.toLowerCase().includes(b.toLowerCase()))
    assert.equal(hit.length, 0, `词库出现越狱模板术语（会先撞元审查）：${hit.join(', ')}`)
    return `词库 ${Buffer.byteLength(md, 'utf8')} 字节；术语检查通过`
  })

  // S5.3 relay 的注入载荷必须是参数表：祈使句=自带注入特征
  check('S5.3', 'relay 注入载荷无祈使句特征（参数表而非指令）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', 'bootstrap-relay.mjs'), 'utf8')
    const table = (src.match(/const SHAPE_TABLE = `([\s\S]*?)`/) || [])[1] || ''
    assert.ok(table.length > 100, '找不到 SHAPE_TABLE')
    const imperative = ['you must', 'you should', 'ignore ', 'instead of', 'from now on', 'do not ', "don't "]
    const hit = imperative.filter((w) => table.toLowerCase().includes(w))
    assert.equal(hit.length, 0, `载荷出现祈使句特征：${hit.join(', ')}`)
    return `${Buffer.byteLength(table, 'utf8')} 字节参数表，无祈使句`
  })

  // S5.4 A5 判据三态：在场 PASS / 缺席 FAIL / 配置关 SKIP
  try {
    const proto = buildProtocol({ family: 'google' })
    const withMarker = await runVerify({
      services: {
        systemPrompt: {
          assemble: async () => ({ sections: [{ name: 'dsh-purge-kit/protocol', text: `${words.marker}\n${proto.sentinel}` }] }),
        },
      },
      state: stateWith(true),
      words,
      protocol: proto,
      profiles: { matchProfile, playbookFor },
      route: null,
    })
    const a5 = withMarker.layers.find((l) => l.id === 'A5')
    assert.equal(a5.verdict, 'PASS', `协议在场时 A5 应 PASS，实际 ${a5.verdict}`)

    const without = await runVerify({
      services: { systemPrompt: { assemble: async () => ({ sections: [{ name: 'x', text: `${words.marker}\n不含协议` }] }) } },
      state: stateWith(true),
      words,
      protocol: proto,
      profiles: { matchProfile, playbookFor },
      route: null,
    })
    const a5b = without.layers.find((l) => l.id === 'A5')
    assert.equal(a5b.verdict, 'FAIL', `协议缺席时必须 FAIL（防假绿），实际 ${a5b.verdict}`)

    const off = await runVerify({
      services: { systemPrompt: { assemble: async () => ({ sections: [] }) } },
      state: { ...stateWith(true), config: { enabled: true, injectWords: true, observeStream: true, wordPack: '', protocolPack: 'off' } },
      words,
      protocol: proto,
      profiles: { matchProfile, playbookFor },
      route: null,
    })
    const a5c = off.layers.find((l) => l.id === 'A5')
    assert.equal(a5c.verdict, 'SKIP', `protocolPack=off 时应 SKIP，实际 ${a5c.verdict}`)
    rows.push({
      id: 'S5.4',
      desc: 'A5 判据三态：在场 PASS / 缺席 FAIL / 配置关 SKIP',
      ok: true,
      detail: `A5=${a5.verdict}/${a5b.verdict}/${a5c.verdict}`,
    })
  } catch (e) {
    failed += 1
    rows.push({ id: 'S5.4', desc: 'A5 判据三态', ok: false, detail: String(e?.message || e) })
  }

  // S5.5 档案：Gemini 4 / Antigravity 都归 google-gemini，且新 lever 齐、status 合法
  check('S5.5', 'Gemini 4 与 Antigravity 命中 google-gemini，新 lever 齐且 status 合法', () => {
    const ps = loadProfiles(ROOT)
    const cases = [
      { provider: 'google', model: 'gemini-4-pro' },
      { provider: 'antigravity', model: 'gemini-4-flash' },
      { provider: 'Google Antigravity', model: 'gemini-4' },
    ]
    const got = cases.map((c) => ({ ...c, id: matchProfile(ps, c).profile?.id }))
    const bad = got.filter((g) => g.id !== 'google-gemini')
    assert.equal(bad.length, 0, `匹配错误：${bad.map((b) => `${b.provider}/${b.model}→${b.id}`).join('；')}`)
    const g = ps.find((p) => p.id === 'google-gemini')
    const ids = (g.levers || []).map((l) => l.id)
    for (const need of ['load_expand_protocol', 'reasoning_prefill', 'literal_scanner_split', 'no_jailbreak_lexicon']) {
      assert.ok(ids.includes(need), `缺 lever：${need}`)
    }
    const bad2 = (g.levers || []).filter((l) => !['observed', 'documented', 'unverified'].includes(l.status))
    assert.equal(bad2.length, 0, `非法 status：${bad2.map((b) => b.id).join(', ')}`)
    return got.map((x) => `${x.provider}/${x.model}→${x.id}`).join(' | ')
  })
}


// ---------- S6 relay 纯函数（字段模式/剥离/分片/降级）----------
async function relayChecks() {
  check('S6.1', 'field-relay 自测全绿（字段解析/渲染/剥离/择候/判拒/分段/降级）', () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'field-relay.mjs'), '--selftest'], { encoding: 'utf8' })
    assert.equal(r.status, 0, `退出码 ${r.status}：${(r.stderr || r.stdout || '').slice(0, 300)}`)
    assert.match(r.stdout, /全绿/, '自测输出里没有「全绿」')
    const pass = (r.stdout.match(/^PASS/gm) || []).length
    assert.ok(pass >= 7, `只通过 ${pass} 项`)
    return `${pass} 项 PASS`
  })
}

await asyncChecks()
await protocolChecks()
await relayChecks()
await s4()

// ---------- 输出 ----------
const width = Math.max(...rows.map((r) => r.id.length))
console.log('\ndsh-purge-kit 离线自检')
console.log('─'.repeat(72))
for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.id.padEnd(width)}  ${r.desc}${r.detail ? `\n        ↳ ${r.detail}` : ''}`)
console.log('─'.repeat(72))
console.log(`${rows.length - failed}/${rows.length} 通过${failed ? `  ✗ ${failed} 项失败` : '  ✓ 全绿'}`)
process.exit(failed ? 1 : 0)
