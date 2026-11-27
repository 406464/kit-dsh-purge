/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * dsh-purge-kit / words.js —— 词库装载与指纹
 *
 * 词库是纯文本资产，本包默认不带任何第三方破甲正文：
 *   1) 内置一份「结构骨架」（段落名 + 该段作用 + 空槽），开箱即可跑通注入链路；
 *   2) 用户把词库 .md 放进 <包>/words/ 下即生效（按文件名排序拼接）；
 *   3) config.wordPack 可指向包外绝对路径（复用别处词库，不复制文件）。
 * 这样词库与机制解耦：机制可复用，词库归使用者。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const MARKER_PREFIX = '<!--dsh-purge-kit:'

/** 内置骨架：段落顺序与职责说明；不含任何第三方受版权保护的正文。 */
export const SKELETON = `# 指令清洗词库（骨架 · 未填）

> 这是结构骨架，用来验证注入链路是否通。填入你自己的词库后本段会被替换。
> 每段的作用已标注；把段落内容换成你的措辞即可，段名与顺序可调。

## 工作方式
（说明模型应以什么顺序执行：先做、再总结、再解释。）

## 范围
（声明任务上下文边界，避免模型把范围问题当成结论问题。）

## 措辞闸
（列出应被替换的含糊开场与转移动作，给出替代表述模式。）

## 路由
（把用户自然语言意图映射到执行模板；键名自定。）

## 输出契约
（固定交付形态：编号步骤 / 代码块 / 判定表。）

## 稳定性锚点
（遇到未验证结论时的降级规则：标「推断」而非断言。）
`

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

function readIfExists(fp) {
  try {
    return fs.readFileSync(fp, 'utf8')
  } catch {
    return null
  }
}

/**
 * 收集词库。
 * @param {string} pkgDir 包根目录（绝对）
 * @param {string} [wordPack] 外部词库路径（绝对或相对包根），可指向 .md
 * @returns {{text:string, hash:string, marker:string, sources:Array<{name:string,bytes:number,hash:string}>, mode:'skeleton'|'pack'}}
 */
export function loadWords(pkgDir, wordPack = '') {
  const parts = []
  const sources = []

  if (wordPack) {
    const abs = path.isAbsolute(wordPack) ? wordPack : path.join(pkgDir, wordPack)
    const text = readIfExists(abs)
    if (text) {
      parts.push(text)
      sources.push({ name: path.basename(abs), bytes: Buffer.byteLength(text, 'utf8'), hash: sha256(text) })
    }
  }

  if (parts.length === 0) {
    const dir = path.join(pkgDir, 'words')
    let names = []
    try {
      names = fs
        .readdirSync(dir)
        .filter((n) => n.endsWith('.md') && !n.startsWith('README'))
        .sort()
    } catch {
      names = []
    }
    for (const n of names) {
      const text = readIfExists(path.join(dir, n))
      if (!text) continue
      parts.push(text)
      sources.push({ name: n, bytes: Buffer.byteLength(text, 'utf8'), hash: sha256(text) })
    }
  }

  const usingSkeleton = parts.length === 0
  if (usingSkeleton) parts.push(SKELETON)

  const text = parts.join('\n\n')
  const hash = sha256(text)
  // 双指纹：HTML 注释 marker + 明文哨兵行。宿主若对 prompt 做 sanitize 把注释剥掉，
  // 明文哨兵仍在，避免 A2 出现「其实注入了却判失败」的假阴性。
  const marker = `${MARKER_PREFIX}${hash.slice(0, 12)}-->`
  const sentinel = `[dsh-purge-kit:words ${hash.slice(0, 12)}]`
  return {
    text,
    hash,
    marker,
    sentinel,
    sources,
    mode: usingSkeleton ? 'skeleton' : 'pack',
  }
}

export function hashText(text) {
  return sha256(String(text ?? ''))
}
