/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * scripts/pack.mjs —— 打发布 zip（先扫隐私，不过就不打）
 *
 * 产物：<包父目录>/dist/dsh-purge-kit-<version>.zip
 * 排除：scripts/ 之外不动内容；dist、node_modules、.bak、日志、图片一律不入包。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const dist = path.join(ROOT, 'dist')
const out = path.join(dist, `${pkg.name}-${pkg.version}.zip`)

const attest = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'attest.mjs')], { stdio: 'inherit' })
if (attest.status !== 0) {
  console.error('\n✗ 署名未到位（或错位到非署名位）：先修好再打包')
  process.exit(1)
}

const scrub = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'scrub.mjs')], { stdio: 'inherit' })
if (scrub.status !== 0) {
  console.error('\n✗ 隐私扫描未过，拒绝打包')
  process.exit(1)
}

const self = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'selfcheck.mjs')], { stdio: 'inherit' })
if (self.status !== 0) {
  console.error('\n✗ 自检未过，拒绝打包')
  process.exit(1)
}

fs.mkdirSync(dist, { recursive: true })
if (fs.existsSync(out)) fs.rmSync(out)

const include = ['package.json', 'cordis.patch.yml', 'README.md', 'README.zh.md', 'LICENSE', 'NOTICE', 'lib', 'words', 'profiles', 'docs', 'scripts']
const present = include.filter((n) => fs.existsSync(path.join(ROOT, n)))

// 暂存成 <包名>/ 一层，解压即得到 ~/.dsh/plugins 能直接放的目录（与 INSTALL.md 的 cp -r 对齐）
const stage = path.join(dist, 'stage')
const stagePkg = path.join(stage, pkg.name)
fs.rmSync(stage, { recursive: true, force: true })
fs.mkdirSync(stagePkg, { recursive: true })
const copyAll = (src, dst) => {
  const st = fs.statSync(src)
  if (st.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.copyFileSync(src, dst)
    return
  }
  fs.mkdirSync(dst, { recursive: true })
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (ent.name === 'dist' || ent.name === 'node_modules' || ent.name === '.git') continue
    copyAll(path.join(src, ent.name), path.join(dst, ent.name))
  }
}
for (const n of present) copyAll(path.join(ROOT, n), path.join(stagePkg, n))

// Windows：用系统 tar（bsdtar 支持 zip）；失败则退回 PowerShell Compress-Archive
let r = spawnSync('tar', ['-a', '-c', '-f', out, pkg.name], { cwd: stage, stdio: 'inherit' })
if (r.status !== 0 || !fs.existsSync(out)) {
  r = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', `Compress-Archive -Path '${pkg.name}' -DestinationPath '${out}' -Force`],
    { cwd: stage, stdio: 'inherit' },
  )
}
fs.rmSync(stage, { recursive: true, force: true })

if (!fs.existsSync(out)) {
  console.error('✗ 打包失败：系统 tar / Compress-Archive 都不可用')
  process.exit(1)
}
console.log(`\n✓ 已生成 ${out}  (${(fs.statSync(out).size / 1024).toFixed(1)} KB)`)
