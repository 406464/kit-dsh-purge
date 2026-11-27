# words/ —— 词库放这里

本包**默认不带任何破甲词**（`words/` 里没有 `.md` 时，装载的是 `lib/words.js` 里的结构骨架，
用来证明注入链路通不通）。词库归使用者。

## 启用自己的词库

1. 把你的词库写成 `words/01-base.md`（多个文件按文件名排序拼接，`README*` 会被跳过）。
2. 或者指到包外文件，不复制：`cordis.patch.yml` 里 `config.wordPack: "C:/path/to/my-words.md"`。
3. 改完重载 profile（或重启宿主），然后跑一次自检：调用 `purge_kit_verify`。
   - A2 的判据是：本次词库的 sha256 前 12 位会以**双指纹**出现在 `systemPrompt.assemble()` 的成品里
     （HTML 注释 marker + 明文哨兵行，任一命中即算，防止注释被剥掉导致假阴性）。
   - 词库换了，marker 就换 —— 所以 A2 PASS 等于「现在这份词真的进了模型指令」，不是「配置文件里有」。

## 授权与署名（重要）

- 本包代码按 MIT 发布（见 `LICENSE`）。
- 如果你放进来的词库来自 dsh-purge 或其它第三方的词库文件，那份**正文的授权与署名要求归它的作者**，
  与本包代码无关；二开/分发前自行核对原作者在 manifest / NOTICE 里写的署名要求。
- 别把你机器上的定制词库（例如你本机 `prompt-inject.md` 那种带个人称呼、个人模板的版本）
  直接塞进要分发的包里 —— 先跑 `node scripts/scrub.mjs`，它会扫出本机路径、账号、IP、真人截图与历史备份。
