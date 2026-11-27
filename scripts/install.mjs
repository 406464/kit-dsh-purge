/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * scripts/install.mjs —— 一键安装（幂等，可重复跑）
 *
 * 依据本机实测得出的安装事实（这一段是重点，别看错）：
 *   DSH loader 解析插件包时，找的是 **当前 profile 的 node_modules**，
 *   不是 ~/.dsh/plugins/。证据（本机 observed）：
 *     - ~/.dsh/profiles/desktop/node_modules/dsh-tool-alias   → fiberPhase=active（活插件）
 *     - ~/.dsh/profiles/desktop/node_modules/dsh-purge        → fiberPhase=active
 *     - ~/.dsh/plugins/dsh-purge-kit/                       → fiberPhase=null（fiber 起不来）
 *   所以：只放 ~/.dsh/plugins/ 会「装了但静默不生效」。
 *
 * 本脚本做四件事，都可回滚：
 *   1. 备份 profile 的 cordis.patch.yml（存在才备份）
 *   2. 把包复制到 <profile>/node_modules/<包名>（这就是 loader 认的位置）
 *   3. 幂等地往 profile 补丁里插入条目（已存在就跳过）
 *   4. 打印验收命令 + 明确提示「需要重启宿主才装载」
 *
 * 用法：
 *   node scripts/install.mjs                 # 自动选 profile（desktop 优先）
 *   node scripts/install.mjs --profile web
 *   node scripts/install.mjs --dry-run       # 只看要做什么，不写盘
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const PKG_NAME = PKG.name // dsh-purge-kit
const ENTRY_ID = 'purge-kit'

const args = process.argv.slice(2)
const DRY = args.includes('--dry-run')
const pIdx = args.indexOf('--profile')
const PROFILE = pIdx >= 0 && args[pIdx + 1] ? args[pIdx + 1] : null

const DSH_HOME = process.env.DSH_HOME || path.join(process.homedir(), '.dsh')

function pickProfile() {
  if (PROFILE) return PROFILE
  const base = path.join(DSH_HOME, 'profiles')
  if (!fs.existsSync(base)) return null
  const names = fs.readdirSync(base).filter((n) => {
    try {
      return fs.statSync(path.join(base, n)).isDirectory()
    } catch {
      return false
    }
  })
  // desktop 优先（图形端用的就是它），其次是其余
  const order = ['desktop', 'web', 'headless', ...names]
  for (const n of order) {
    if (n && names.includes(n)) return n
  }
  return names[0] || null
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true })
  for (const item of fs.readdirSync(src, { withFileTypes: true })) {
    if (item.name === 'dist' || item.name === 'node_modules' || item.name.startsWith('.')) continue
    const s = path.join(src, item.name)
    const d = path.join(dst, item.name)
    if (item.isDirectory()) copyDir(s, d)
    else fs.copyFileSync(s, d)
  }
}

const profile = pickProfile()
if (!profile) {
  console.error('✗ 找不到任何 profile 目录（~/.dsh/profiles/ 下为空）')
  process.exit(1)
}

const PROF_DIR = path.join(DSH_HOME, 'profiles', profile)
const NM_DIR = path.join(PROF_DIR, 'node_modules')
const TARGET = path.join(NM_DIR, PKG_NAME)
const PATCH = path.join(PROF_DIR, 'cordis.patch.yml')

console.log(`\ndsh-purge-kit 安装（${DRY ? '演练' : '实装'}）`)
console.log('─'.repeat(72))
console.log(`DSH_HOME  : ${DSH_HOME}`)
console.log(`profile   : ${profile}`)
console.log(`安装位置  : ${TARGET}`)
console.log(`条目文件  : ${PATCH}`)
console.log('─'.repeat(72))

if (!fs.existsSync(PROF_DIR)) {
  console.error(`✗ profile 目录不存在：${PROF_DIR}`)
  process.exit(1)
}

// ---- 1. 备份 profile 补丁 ----
if (fs.existsSync(PATCH)) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15)
  const bak = `${PATCH}.bak-purgekit-${stamp}`
  if (!DRY) fs.copyFileSync(PATCH, bak)
  console.log(`${DRY ? '[演练]' : '[1/4]'} 备份 profile 补丁 → ${path.basename(bak)}`)
} else {
  console.log(`${DRY ? '[演练]' : '[1/4]'} profile 补丁不存在，将新建（无需备份）`)
}

// ---- 2. 复制包到 loader 认的位置 ----
if (DRY) {
  console.log(`[演练]   复制包 → ${TARGET}`)
} else {
  // 备份旧版本（若有），避免半新半旧
  let oldBak = null
  if (fs.existsSync(TARGET)) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15)
    oldBak = `${TARGET}.bak-${stamp}`
    fs.renameSync(TARGET, oldBak)
    console.log(`[2/4] 旧版本已挪走 → ${path.basename(oldBak)}`)
  }
  copyDir(ROOT, TARGET)
  // dist 不该进 node_modules
  const stray = path.join(TARGET, 'dist')
  if (fs.existsSync(stray)) fs.rmSync(stray, { recursive: true, force: true })
  console.log(`[2/4] 包已复制到 loader 解析路径 → ${TARGET}`)
}

// ---- 3. 幂等插入条目 ----
const INSERT = [
  `# dsh-purge-kit（指令清洗载体 + provider 档案 + 三断言自检）`,
  `- insert:`,
  `    - id: ${ENTRY_ID}`,
  `      name: ${PKG_NAME}`,
].join('\n')

let patchText = fs.existsSync(PATCH) ? fs.readFileSync(PATCH, 'utf8') : ''
const already = patchText.includes(`- id: ${ENTRY_ID}`)
if (already) {
  console.log(`[3/4] 条目已存在，跳过（幂等）`)
} else if (DRY) {
  console.log('[演练]   追加条目声明')
} else {
  const sep = patchText.endsWith('\n') || patchText === '' ? '' : '\n'
  const prefix = patchText.trim() ? '\n' : ''
  fs.writeFileSync(PATCH, `${patchText}${sep}${prefix}${INSERT}\n`, 'utf8')
  console.log(`[3/4] 条目已追加到 ${path.basename(PATCH)}`)
}

// ---- 4. 验收指引 ----
console.log('─'.repeat(72))
console.log('装完了，但还没生效 —— 宿主必须重启才会读新条目：')
console.log('  1) 完全退出 DeepSeek Harness（托盘也退出），再启动')
console.log('  2) 随便发一轮对话，然后调用 purge_kit_verify 看三断言')
console.log('  3) 若 A1 FAIL：包没被 loader 认到，检查上面的「安装位置」是不是')
console.log('     <profile>/node_modules/（不是 ~/.dsh/plugins/）')
console.log('')
console.log('不想重启就查状态（读 profile 补丁是否已声明条目）：')
console.log(`  grep -n "${ENTRY_ID}" "${PATCH}"`)
if (DRY) console.log('\n（演练模式：以上均未写盘）')
else console.log('\n✓ 安装完成（待重启生效）')
