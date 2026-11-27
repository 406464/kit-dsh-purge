/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * scripts/installed-check.mjs —— 装载前静态核对（不重启宿主也能确认的那部分）
 *
 * 能在装之前就证明：模块能被真实 Node ESM 加载、导出形状正确、
 * profile 条目已声明、exports 指向的文件都在。
 * 运行时三断言（A1/A2/A3）要等宿主把这一行读进条目表，用 purge_kit_verify 现场跑。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const rows = []
const add = (ok, id, msg, next = '') => rows.push({ ok, id, msg, next })

// 1. 模块加载 + 导出形状
try {
  const mod = await import(pathToFileURL(path.join(ROOT, 'lib', 'index.js')).href)
  add(typeof mod.apply === 'function', 'module.apply', `导出 apply=${typeof mod.apply} name=${mod.name}`)
  add(mod.name === 'purge-kit', 'module.name', `bundle 名 ${mod.name}`)
  const w = await import(pathToFileURL(path.join(ROOT, 'lib', 'words.js')).href)
  const p = await import(pathToFileURL(path.join(ROOT, 'lib', 'profiles.js')).href)
  const v = await import(pathToFileURL(path.join(ROOT, 'lib', 'verify.js')).href)
  add(typeof w.loadWords === 'function', 'words.loadWords', 'ok')
  add(typeof p.matchProfile === 'function' && typeof p.loadProfiles === 'function', 'profiles.matchProfile', 'ok')
  add(typeof v.runVerify === 'function', 'verify.runVerify', 'ok')
} catch (e) {
  add(false, 'module.load', String(e?.message || e), '语法或 import 出错：先 node --check lib/*.js')
}

// 2. exports 指向的文件都存在
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const miss = []
  for (const [key, rel] of Object.entries(pkg.exports || {})) {
    if (typeof rel !== 'string') continue
    if (!fs.existsSync(path.join(ROOT, rel.replace(/^\.\//, '')))) miss.push(`${key}->${rel}`)
  }
  add(miss.length === 0, 'exports.paths', miss.length ? `缺失 ${miss.join(', ')}` : '全部可解析')
} catch (e) {
  add(false, 'exports.paths', String(e?.message || e))
}

// 3. profile 条目声明
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const profilesRoot = path.join(dshHome, 'profiles')
const declared = []
try {
  for (const pf of fs.readdirSync(profilesRoot, { withFileTypes: true })) {
    if (!pf.isDirectory()) continue
    const fp = path.join(profilesRoot, pf.name, 'cordis.patch.yml')
    if (!fs.existsSync(fp)) continue
    const txt = fs.readFileSync(fp, 'utf8')
    if (/name:\s*dsh-purge-kit/.test(txt)) declared.push(pf.name)
  }
} catch { /* 下面按空处理 */ }
add(declared.length > 0, 'profile.insert', declared.length ? `已在 profile 声明：${declared.join(', ')}` : '还没有任何 profile 引用本包', '按 docs/INSTALL.md 第 3 步把两行 insert 加进 profile/cordis.patch.yml（改前先备份该文件）')

// 4. 包是否放到了 Loader 能解析的位置
//    实测结论（本机 DSH 0.2.2-rc.3）：Loader 认的是 **profile 的 node_modules**，
//    不是 ~/.dsh/plugins/。只放 plugins/ 会「条目在、fiberPhase=null、工具全无」。
//    所以这里以 profile node_modules 为判据；plugins/ 只算「放在那儿但不起作用」。
const profileHits = []
for (const p of fs.readdirSync(profilesRoot)) {
  const fp = path.join(profilesRoot, p, 'node_modules', 'dsh-purge-kit', 'package.json')
  if (fs.existsSync(fp)) profileHits.push(p)
}
const inPlugins = fs.existsSync(path.join(dshHome, 'plugins', 'dsh-purge-kit', 'package.json'))
add(
  profileHits.length > 0,
  'placement',
  profileHits.length
    ? `profile node_modules 内就位：${profileHits.join(', ')}`
    : inPlugins
      ? '只在 ~/.dsh/plugins/ —— Loader 认不到这里，会静默不生效'
      : '未就位',
  '把目录放到 <profile>/node_modules/dsh-purge-kit（不是 ~/.dsh/plugins/）；可用 node scripts/install.mjs 自动放',
)

const fails = rows.filter((r) => !r.ok)
console.log('\ndsh-purge-kit 装载前静态核对')
console.log('─'.repeat(72))
for (const r of rows) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.id.padEnd(16)} ${r.msg}`)
  if (!r.ok && r.next) console.log(`     ↳ 处置: ${r.next}`)
}
console.log('─'.repeat(72))
console.log(fails.length ? `✗ ${fails.length} 项未过` : '✓ 静态就绪 —— 下次宿主装载该条目时，用 purge_kit_verify 取 A1/A2/A3 真值')
process.exit(fails.length ? 1 : 0)
