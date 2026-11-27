/**
 * @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
 * dsh-purge-kit / coexist.js —— 其它词库注入源的探测
 *
 * 为什么需要这个：DSH 上可能同时跑着多套「往系统提示词里加东西」的插件。
 * 两套都往同一个 system prompt 里塞词，结果是：
 *   1) token 白白翻倍；
 *   2) 两套措辞闸如果冲突，模型行为不可预测；
 *   3) 你以为在测 A 的效果，实际测的是 A+B 的叠加。
 * 所以本包**主动**探测并存源并报出来，而不是默默双注入。
 *
 * 探测方式（全部只读，不写盘）：
 *   - DSH_HOME 下是否存在已知注入文件（prompt-inject.md 等）；
 *   - profile 的 cordis.patch.yml 里是否声明了其它注入型条目。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 已知会往系统提示词里注入内容的文件名。 */
const KNOWN_INJECT_FILES = ['prompt-inject.md', 'prompt-inject.txt']

/** profile 里出现的、已知同样做「词库注入」的条目 id / 包名。 */
const KNOWN_INJECT_ENTRIES = [
  { id: 'dsh-purge', label: 'dsh-purge', note: '宿主侧已有的词库清洗插件' },
]

function readText(fp) {
  try {
    return fs.readFileSync(fp, 'utf8')
  } catch {
    return null
  }
}

/**
 * 探测并存注入源。
 * @param {string} dshHome DSH_HOME 目录（绝对）
 * @param {string} [profile] profile 名（默认扫全部 profile 的补丁文件）
 * @returns {{sources:Array<{kind:string,id:string,label:string,detail:string,bytes?:number}>, warnings:string[]}}
 */
export function detectCoexistence(dshHome, profile) {
  const sources = []
  const warnings = []

  // ---- 1) 已知注入文件 ----
  for (const name of KNOWN_INJECT_FILES) {
    const fp = path.join(dshHome, name)
    const text = readText(fp)
    if (text != null) {
      sources.push({
        kind: 'file',
        id: name,
        label: name,
        detail: `发现注入文件 ${fp}（${Buffer.byteLength(text, 'utf8')} 字节）`,
        bytes: Buffer.byteLength(text, 'utf8'),
      })
    }
  }

  // ---- 2) profile 补丁里声明的其它注入条目 ----
  const profilesDir = path.join(dshHome, 'profiles')
  const names = profile
    ? [profile]
    : (() => {
        try {
          return fs
            .readdirSync(profilesDir)
            .filter((n) => {
              try {
                return fs.statSync(path.join(profilesDir, n)).isDirectory()
              } catch {
                return false
              }
            })
        } catch {
          return []
        }
      })()

  for (const p of names) {
    const patch = path.join(profilesDir, p, 'cordis.patch.yml')
    const text = readText(patch)
    if (text == null) continue
    for (const ent of KNOWN_INJECT_ENTRIES) {
      // 只在「真的声明了这个条目」时才算，不看注释行
      const declared = new RegExp(`^\\s*-?\\s*id:\\s*['"]?${ent.id}['"]?\\s*$`, 'm').test(text)
      if (!declared) continue
      sources.push({
        kind: 'profile-entry',
        id: ent.id,
        label: ent.label,
        detail: `profile「${p}」声明了条目 ${ent.id}（${ent.note}）`,
      })
    }
  }

  if (sources.length) {
    warnings.push(
      `发现 ${sources.length} 个其它词库注入源：${sources.map((s) => s.label).join('、')}。` +
        '两套同时往系统提示词里注入会让 token 翻倍、措辞闸可能互相打架；' +
        '请决定保留哪一套（本包可以只留词库不注入，或停掉另一套）。',
    )
  }

  return { sources, warnings }
}
