/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * 等待 npm 把某个版本的 tarball 真正落盘（registry 处理延迟可达十几分钟）。
 * 用法：node scripts/wait-npm.mjs <version> [超时秒数]
 *
 * 为什么需要它：npm publish 返回「+ pkg@ver」只代表**元数据已提交**，
 * tarball 真正可下载要等 registry 处理完（实测 0.3.0 约 12 分钟）。
 * 期间 GET tarball 会返回 404，容易被误判成发布失败。
 */
const ver = process.argv[2]
const limit = Number(process.argv[3] || 900)
const tgz = `https://registry.npmjs.org/dsh-purge-kit/-/dsh-purge-kit-${ver}.tgz`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function ready() {
  try {
    const r = await fetch(tgz, { headers: { range: 'bytes=0-3', 'cache-control': 'no-cache' } })
    const b = Buffer.from(await r.arrayBuffer())
    return r.status === 206 || r.status === 200 ? b.subarray(0, 2).toString('hex') === '1f8b' : false
  } catch {
    return false
  }
}

const t0 = Date.now()
let tick = 0
while ((Date.now() - t0) / 1000 < limit) {
  if (await ready()) {
    console.log(`${ver} tarball 就绪，用时 ${Math.round((Date.now() - t0) / 1000)}s`)
    process.exit(0)
  }
  tick += 1
  if (tick % 10 === 0) console.log(`  … ${Math.round((Date.now() - t0) / 1000)}s 仍未就绪`)
  await sleep(15000)
}
console.error(`${ver} 超时 ${limit}s 仍未就绪`)
process.exit(1)
