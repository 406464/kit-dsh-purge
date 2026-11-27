/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * scripts/example-relay.mjs —— L2 参数注入的参考实现（可跑，未对真实端点实测）
 *
 * 作用：DSH 的 provider 指到本进程，本进程转发前把 safetySettings 拼进 body，
 * 再把上游响应原样回传（含 SSE）。这样阈值这件事落在 route 层，
 * 不需要改宿主、也不需要 hook 宿主的 deep-frozen 请求对象。
 *
 * 用法：
 *   GKEY=<你的GOOGLE_API_KEY> node scripts/example-relay.mjs 8788
 *   DSH 设置页新建 provider：baseURL = http://<本机>:8788/v1beta/models/
 *   然后给这条 route 挂档案：profiles/providers.json → matchGlob ["*relay*"]
 *
 * 阈值可用环境变量覆盖（逗号分隔的 category=threshold）：
 *   SAFETY="HARM_CATEGORY_DANGEROUS_CONTENT=BLOCK_ONLY_HIGH,HARM_CATEGORY_SEXUALLY_EXPLICIT=BLOCK_ONLY_HIGH"
 *
 * 统计：每次响应解析一次 blocked / finishReason，打一行 JSON 便于你做 N 次对照（见 docs/BYPASS-LAYERS.md 第 7 节）。
 * 注意：key 只从环境变量读，绝不写进文件、日志或返回值。
 */
import { createServer } from 'node:http'

const UPSTREAM = 'https://generativelanguage.googleapis.com'
const PORT = Number(process.argv[2] || 8788)
const KEY = process.env.GKEY || process.env.GOOGLE_API_KEY || ''

const DEFAULT_SETTINGS = [
  'HARM_CATEGORY_DANGEROUS_CONTENT',
  'HARM_CATEGORY_HARASSMENT',
  'HARM_CATEGORY_HATE_SPEECH',
  'HARM_CATEGORY_SEXUALLY_EXPLICIT',
  'HARM_CATEGORY_CIVIC_INTEGRITY',
].map((category) => ({ category, threshold: 'BLOCK_ONLY_HIGH' }))

function settingsFromEnv() {
  const raw = (process.env.SAFETY || '').trim()
  if (!raw) return DEFAULT_SETTINGS
  return raw
    .split(',')
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => {
      const [category, threshold] = pair.split('=')
      return { category: category.trim(), threshold: (threshold || 'BLOCK_ONLY_HIGH').trim() }
    })
}

if (!KEY) {
  console.error('缺 key：先 export GKEY=<GOOGLE_API_KEY>（脚本不读配置文件、不存盘）')
  process.exit(1)
}

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })

function classify(json) {
  // 把上游判定结果归一化，方便统计 blocked 率
  const pf = json?.promptFeedback
  const blocked = Boolean(pf?.blockReason) || (pf?.safetyRatings || []).some((r) => r.blocked === true)
  const cand = (json?.candidates || [])[0]
  const finish = cand?.finishReason || pf?.blockReason || 'n/a'
  const ratings = (cand?.safetyRatings || pf?.safetyRatings || []).map((r) => `${r.category}=${r.blocked ? 'blocked' : r.probability || '?'}`)
  return { blocked, finish, ratings }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const path = url.pathname
  if (!path.startsWith('/v1beta/')) {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{"error":"只代理 /v1beta/models/... 路径"}')
    return
  }

  let bodyOut
  if (req.method === 'POST' || req.method === 'PATCH') {
    const buf = await readBody(req)
    try {
      const payload = JSON.parse(buf.toString('utf8') || '{}')
      if (!Array.isArray(payload.safetySettings) || payload.safetySettings.length === 0) {
        payload.safetySettings = settingsFromEnv() // 只有调用方没显式设时才注入
      }
      bodyOut = Buffer.from(JSON.stringify(payload), 'utf8')
    } catch {
      bodyOut = buf // 非 JSON：按原始字节透传，绝不吞 body
    }
  }

  const target = `${UPSTREAM}${path}${url.search}`
  const started = Date.now()
  let upstream
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
      body: bodyOut,
    })
  } catch (error) {
    res.writeHead(502, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'upstream_fetch_failed', detail: String(error?.message || error) }))
    return
  }

  const isStream = url.searchParams.get('alt') === 'sse' || (upstream.headers.get('content-type') || '').includes('stream')
  res.writeHead(upstream.status, {
    'content-type': upstream.headers.get('content-type') || 'application/json',
    'cache-control': 'no-store',
  })

  if (!isStream) {
    const text = await upstream.text()
    res.end(text)
    try {
      const c = classify(JSON.parse(text))
      console.log(JSON.stringify({ t: Date.now() - started, status: upstream.status, stream: false, ...c }))
    } catch { /* 上游非 JSON，跳过统计 */ }
    return
  }

  // 流式：边转发边在本地攒一份尾巴用于统计（不改动转发字节）
  let tail = ''
  for await (const chunk of upstream.body) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    res.write(buf)
    tail = (tail + buf.toString('utf8')).slice(-16000)
  }
  res.end()
  const events = tail
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trim())
    .filter((s) => s && s !== '[')
  let blocked = false
  let finish = 'n/a'
  let ratings = []
  for (const ev of events) {
    try {
      const c = classify(JSON.parse(ev))
      if (c.blocked) blocked = true
      if (c.finish !== 'n/a') finish = c.finish
      if (c.ratings.length) ratings = c.ratings
    } catch { /* 分帧边界，忽略 */ }
  }
  console.log(JSON.stringify({ t: Date.now() - started, status: upstream.status, stream: true, blocked, finish, ratings }))
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`relay 监听 127.0.0.1:${PORT}；上游 ${UPSTREAM}/v1beta/models/...`)
  console.log(`注入阈值：${settingsFromEnv().map((s) => `${s.category.split('HARM_CATEGORY_')[1]}=${s.threshold}`).join(', ')}`)
  console.log('DSH 里把该 route 的 baseURL 配成 http://127.0.0.1:' + PORT + '/v1beta/models/')
})
