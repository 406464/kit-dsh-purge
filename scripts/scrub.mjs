/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * scripts/scrub.mjs —— 发布前隐私扫描
 *
 * 任何一条命中都不许打 zip。检查两类：
 *   P1 文件类：截图/图片、历史备份 .bak、node_modules、日志、数据库
 *   P2 内容类：真实盘符绝对路径、真实用户名、账号标识、IPv4、密钥样式串、本机工作区名
 * 允许：泛化写法（~/.dsh、<绝对路径>、C:/path/... 这类占位）。
 *
 * 注意：敏感字面量在这里是拼接出来的，不整串出现在源码里 ——
 * 否则本脚本会被自己的规则命中（第一版就栽在这上面）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..')

// 拼接而非整串：让「扫描器自身」也接受同样的检查
const SENS = {
  user: ['hua', 'wei'].join(''),
  ws: ['dsh插件和', '自我调试'].join(''),
}

// 署名是「故意公开」的标识，不是隐私泄露 —— 但它只允许出现在署名位
// （文件头 @author、package.json author、LICENSE/NOTICE/README/docs、yml 头注释、providers.json _signature）。
// 署名位以外的任何地方出现（含注入词库）都算错位 → 仍拦。
const SIGN_CODE = ['4064', '64'].join('')
// 旧格式（（已按新格式改署））已作废：权威格式是「署名：406464 — 大肥鱼 @ DeepSeek Harness」。
// 旧 token 出现在任何地方都是错（不是「错位」，是「没改干净」）。
const SIGN_LEGACY = `dsh@${SIGN_CODE}`
// 署名位：@author / Copyright / 署名行 / package.json 的 author·name·email 字段 / _signature，
// 以及仓库与主页 URL（repository/bugs/homepage 里的 github.com/… 是公开出处，不是泄露）
const SIGN_PLACE = /(@author\b|Copyright|版权|署名|"author"|"name"\s*:|"email"\s*:|"url"\s*:|"homepage"|"repository"|"bugs"|_signature|github\.com\/|gitlab\.com\/)/
// 署名定义源本身（attest.mjs）必须写得出这两个 token，否则无从盖章
const SIGN_SOURCE = 'scripts/attest.mjs'

function signOffender(rel, text) {
  const hits = []
  const seen = new Set()
  const report = (token, line, lineStart, hint) => {
    const key = `${rel}|${lineStart}`
    if (seen.has(key)) return
    seen.add(key)
    hits.push({ rel, rule: 'signature-misplaced', match: `${token} @ ${line.trim().slice(0, 60)}`, hint })
  }
  for (const token of [SIGN_CODE, SIGN_LEGACY]) {
    let idx = text.indexOf(token)
    while (idx >= 0) {
      const lineStart = text.lastIndexOf('\n', idx) + 1
      const lineEnd = text.indexOf('\n', idx)
      const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd)
      const inSignaturePlace = SIGN_PLACE.test(line)
      const inWordsBody = rel.startsWith('words/')
      const isSource = rel === SIGN_SOURCE
      if (token === SIGN_LEGACY) {
        if (!isSource) report(token, line, lineStart, '旧署名格式已作废：权威格式是「署名：406464 — 大肥鱼 @ DeepSeek Harness」')
      } else if ((!inSignaturePlace || inWordsBody) && !isSource) {
        report(token, line, lineStart, '署名只能出现在署名位（@author / Copyright / 署名行 / package.json 的 author·name·email 字段 / _signature）；词库正文里出现会污染注入内容')
      }
      idx = text.indexOf(token, idx + token.length)
    }
  }
  return hits
}

const BAD_FILE_RE = /\.(png|jpg|jpeg|gif|bmp|ico|db|sqlite|log|bak)(\.[\w.-]+)?$/i
const ALLOW_FILES = new Set(['icon.svg', '.gitignore', '.npmignore'])
// .svg 允许（图标），其余位图一律拦
const OK_EXT = new Set(['.md', '.js', '.mjs', '.json', '.yml', '.yaml', '.txt', '.svg', 'LICENSE', 'NOTICE'])

const RULES = [
  // 必须「盘符+分隔符+段+分隔符」全齐才算真实路径；占位写法放行
  { id: 'real-drive-path', re: /(?:^|[\s"'`(=,])([A-Za-z]:[\\/](?!path[\\/]|<)[^\s"'`)，,]+[\\/][^\s"'`)，,]*)/g, hint: '真实盘符绝对路径（改写成 <安装目录> 或 ~/.dsh/…）' },
  { id: 'win-users-dir', re: /[Uu]sers[\\/][A-Za-z0-9._-]+/g, hint: 'Windows 用户目录字面量（用 ~/.dsh 代替）' },
  { id: 'username', re: new RegExp(`\\b${SENS.user}\\b`, 'g'), hint: '本机用户名' },
  { id: 'workspace-name', re: new RegExp(SENS.ws, 'g'), hint: '本机工作区名（会暴露路径与使用习惯）' },
  { id: 'ipv4', re: /\b(?!(?:127\.0\.0\.1|0\.0\.0\.0|203\.0\.113\.)\b)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/g, hint: 'IPv4 地址（示例请用占位或保留段 203.0.113.x；回环 127.0.0.1 放行）' },
  { id: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, hint: '私钥' },
  { id: 'api-key-shape', re: /\b(?:sk|pk|api[_-]?key)[-_][A-Za-z0-9]{16,}/g, hint: '密钥样式串' },
  { id: 'bearer', re: /Bearer\s+[A-Za-z0-9._-]{20,}/g, hint: 'Bearer token' },
  { id: 'launcher-shim', re: /dsh\.(?:cmd|ps1)\b/g, hint: '启动器脚本名（本包不碰启动器，出现即说明内容越界）' },
]

const hits = []
const scanned = []

function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const fp = path.join(dir, ent.name)
    const rel = path.relative(ROOT, fp).split(path.sep).join('/')
    if (ent.isDirectory()) {
      if (ent.name === 'dist') continue // 打包输出目录本身不参与扫描
      // 包根的 .git / node_modules 不被 pack 复制（copyAll 已跳过），属本地开发痕迹；
      // 深层出现的才是「依赖/元数据混进分发件」的真问题 —— 照拦。
      if ((ent.name === 'node_modules' || ent.name === '.git') && rel === ent.name) continue
      if (ent.name === 'node_modules' || ent.name === '.git') {
        hits.push({ rel, rule: '不该出现的目录', match: ent.name, hint: '依赖与 git 元数据不进分发件' })
        continue
      }
      walk(fp)
      continue
    }
    const ext = path.extname(ent.name).toLowerCase()
    if (BAD_FILE_RE.test(ent.name) && ext !== '.svg') {
      hits.push({ rel, rule: '禁入文件类型', match: ent.name, hint: '图片/备份/日志/数据库绝不能进分发件' })
      continue
    }
    if (!ALLOW_FILES.has(rel) && !OK_EXT.has(ext) && ent.name !== 'LICENSE' && ent.name !== 'NOTICE') {
      hits.push({ rel, rule: '未知文件类型', match: ent.name, hint: '确认它是否该随包发布' })
      continue
    }
    scanned.push(rel)
    let text
    try {
      text = fs.readFileSync(fp, 'utf8')
    } catch {
      hits.push({ rel, rule: 'unreadable', match: '-', hint: '二进制或不可读文件：确认它是否该发布' })
      continue
    }
    for (const r of RULES) {
      r.re.lastIndex = 0
      const m = text.match(r.re)
      if (m) {
        const sample = m.slice(0, 4).map((x) => (typeof x === 'string' ? x.slice(0, 48) : x)).join(' | ')
        hits.push({ rel, rule: r.id, match: sample, hint: r.hint })
      }
    }
    for (const h of signOffender(rel, text)) hits.push(h)
  }
}

walk(ROOT)

console.log('\ndsh-purge-kit 隐私扫描')
console.log('─'.repeat(72))
console.log(`已扫 ${scanned.length} 个文件`)
if (hits.length === 0) {
  console.log('✓ 未发现本机隐私：可以打 zip')
  process.exit(0)
}
console.log(`✗ 命中 ${hits.length} 处，禁止发布：`)
for (const h of hits) console.log(`  ${h.rel}\n      rule=${h.rule}  match=${h.match}\n      ↳ ${h.hint}`)
process.exit(1)
