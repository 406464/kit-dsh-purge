/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * scripts/preflight.mjs —— 装前体检（只读，不落任何改动）
 *
 * 目的：把「别人机器上装完才发现的问题」提前挡在装之前。
 * 每项给 PASS / WARN / FAIL + 一条可执行处置。FAIL 时退出码非 0。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const profilesRoot = path.join(dshHome, 'profiles')
const pluginsRoot = path.join(dshHome, 'plugins')

const rows = []
const add = (level, id, msg, next = '') => rows.push({ level, id, msg, next })

// 1. Node 版本
const major = Number(process.versions.node.split('.')[0])
if (major >= 18) add('PASS', 'node', `Node ${process.version}（>=18 要求）`)
else add('FAIL', 'node', `Node ${process.version} 太老`, '升级到 Node 18+；宿主自带运行时不影响这条要求（脚本要新 Node）')

// 2. DSH_HOME
if (fs.existsSync(dshHome)) add('PASS', 'dshHome', dshHome.replace(os.homedir(), '~'))
else add('FAIL', 'dshHome', `找不到 DSH_HOME：${dshHome}`, '确认已装 DeepSeek Harness 且至少启动过一次；若装在非常规位置，导出 DSH_HOME 环境变量后再跑')

// 3. profile 清单
let profiles = []
try {
  profiles = fs.readdirSync(profilesRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
} catch { /* 记 FAIL */ }
if (profiles.length) add('PASS', 'profiles', `可用 profile：${profiles.join(', ')}`)
else add('FAIL', 'profiles', 'profiles 目录为空或不可读', '宿主从没启动过？先启动一次让它生成 profile')

// 4. 本包是否已放对位置
//    实测：Loader 认的是 <profile>/node_modules/，~/.dsh/plugins/ 只是放得下、加载不了。
const here = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const target = path.join(pluginsRoot, 'dsh-purge-kit')
const inProfileModules = profiles.some(
  (p) => fs.existsSync(path.join(profilesRoot, p, 'node_modules', 'dsh-purge-kit', 'package.json')),
)
const inPlugins = path.resolve(here) === path.resolve(target) || fs.existsSync(target)
if (inProfileModules) {
  add('PASS', 'placement', `已在 profile node_modules 内就位（Loader 能解析）`)
} else if (inPlugins) {
  add('WARN', 'placement', `只在 ~/.dsh/plugins/ 下 —— Loader 认不到这里，会静默不生效（当前 ${here.replace(os.homedir(), '~')}）`, '按 docs/INSTALL.md 第 2 节放到 <profile>/node_modules/dsh-purge-kit，或直接跑 node scripts/install.mjs')
} else {
  add('WARN', 'placement', `本包不在任何已知安装位置（当前 ${here.replace(os.homedir(), '~')}）`, '跑 node scripts/install.mjs（会自动备份 profile 补丁、复制到 node_modules、幂等追加条目）')
}

// 5. 同 id / 同名条目冲突
for (const pf of profiles) {
  const fp = path.join(profilesRoot, pf, 'cordis.patch.yml')
  if (!fs.existsSync(fp)) continue
  const txt = fs.readFileSync(fp, 'utf8')
  if (/id:\s*purge-kit/.test(txt)) add('WARN', `patch:${pf}`, 'profile 里已有 id: purge-kit 行', '重复 insert 会 already queued：只保留一行')
  if (/name:\s*dsh-purge-kit/.test(txt)) add('PASS', `insert:${pf}`, '已声明 dsh-purge-kit 条目')
}

// 6. 与其它词库注入源共存检查（重复注入风险）
//    判据交给 lib/coexist.js：它同时认「注入文件」和「profile 里声明的注入条目」，
//    避免只盯着 ~/.dsh/dsh-purge/ 目录而漏掉真正在注入的那一份。
{
  const { detectCoexistence } = await import('../lib/coexist.js')
  const co = detectCoexistence(dshHome)
  if (co.sources.length) {
    add(
      'WARN',
      'coexist',
      `发现 ${co.sources.length} 个其它词库注入源：${co.sources.map((s) => s.label).join('、')}`,
      '二选一：只留一方的词库注入（本包 config.injectWords=false，或让对方停止注入），否则两套词库同时进指令、token 翻倍、模型行为不可归因；细节看各来源的 detail',
    )
  } else {
    add('PASS', 'coexist', '未发现其它词库注入源')
  }
}

// 7. 宿主是否解开 asar —— 本包不依赖，纯告知
const appDir = process.env.DSH_APP_DIR || ''
if (appDir) {
  const unpackedApp = path.join(appDir, 'resources', 'app')
  add(fs.existsSync(unpackedApp) ? 'PASS' : 'INFO', 'asar', fs.existsSync(unpackedApp) ? 'resources/app 已解开' : 'resources/app 未解开（本包不需要解 asar）')
} else {
  add('INFO', 'asar', '未设 DSH_APP_DIR：跳过宿主形态检查（本包不 patch 宿主文件，无需解 asar）')
}

// 8. 可写性（安装需要写 plugins + profile patch）
try {
  fs.accessSync(pluginsRoot, fs.constants.W_OK)
  add('PASS', 'writable', 'plugins 目录可写')
} catch {
  add('FAIL', 'writable', 'plugins 目录不可写', '换到当前用户可写的位置，或以太保/权限修复后再装；不要用管理员权限硬写宿主目录')
}

const fails = rows.filter((r) => r.level === 'FAIL').length
const warns = rows.filter((r) => r.level === 'WARN').length
console.log('\ndsh-purge-kit 装前体检')
console.log('─'.repeat(72))
for (const r of rows) {
  console.log(`${r.level.padEnd(4)} ${r.id.padEnd(14)} ${r.msg}`)
  if (r.next) console.log(`     ↳ 处置: ${r.next}`)
}
console.log('─'.repeat(72))
console.log(`FAIL=${fails} WARN=${warns} —— ${fails ? '先处理 FAIL 再装' : '可以继续安装'}`)
process.exit(fails ? 1 : 0)
