# 安装手册（人读版）

目标：在别人的 DeepSeek Harness（DSH）上装 `dsh-purge-kit`，装完能自己验证生效，不喜欢能干净撤掉。
**先读 `docs/CAPABILITY.md`（能力边界），再装。** 不读就装，遇到云端拒绝会误判成插件坏了。

---

## 0. 它是什么 / 不是什么

- 是：词库注入载体 + provider 差异档案 + 三断言自检（`purge_kit_status / purge_kit_verify / purge_kit_profiles`）。
- 不是：云端内容过滤的开关。也不改宿主 JS 文件、不解 `app.asar`、不动启动器脚本。

## 1. 前置

| 项 | 要求 |
|---|---|
| DSH | Web 或 Desktop 任意 profile（`desktop` / `web` / `headless`）。本包走 profile 声明层，与宿主版本解耦 |
| 已验证宿主版本 | 见下表 |
| Node（只跑脚本用） | ≥ 18 |
| 权限 | 能写 `~/.dsh/plugins/` 与 `~/.dsh/profiles/<profile>/cordis.patch.yml` |

| 宿主 bundle | 状态 |
|---|---|
| `0.2.2-rc.3` | 本包开发环境所用版本（静态核对通过；运行时断言见第 5 步） |
| `0.2.1-rc.2` | 契约同代，预期可用，未逐项跑过 |
| 更新版本 | 无需改本包：只用 `systemPrompt.section` / `tools.register` / `llm/stream` 三个契约点，无锚点表 |

## 2. 安装

### ⚠ 先看这条：包要放在 profile 的 node_modules，不是 ~/.dsh/plugins

本机实测（DSH 0.2.2-rc.3）：loader 解析插件包时找的是**当前 profile 的 `node_modules`**。
只把目录放进 `~/.dsh/plugins/` 的后果是**静默不生效** —— 条目在配置里能看到，
但 fiber 起不来，自检工具一个都没有。

实测对照（本机，desktop profile）：

| 包 | 位置 | fiberPhase | 工具可调用 |
| --- | --- | --- | --- |
| `dsh-tool-alias` | `profiles/desktop/node_modules/` | `active` | 是 |
| `dsh-purge` | `profiles/desktop/node_modules/` | `active` | 是 |
| `dsh-purge-kit`（旧装法） | 仅 `~/.dsh/plugins/` | `null` | **否** |
| `dsh-purge-kit`（正确装法） | `profiles/desktop/node_modules/` | `active` | 是 |

### 方式 A：一键脚本（推荐）

```bash
node scripts/install.mjs                 # 自动选 profile（desktop 优先）
node scripts/install.mjs --profile web   # 指定 profile
node scripts/install.mjs --dry-run       # 只看要做什么，不写盘
```

脚本做四件事，全部可回滚：备份 profile 补丁 → 把包复制到 `<profile>/node_modules/dsh-purge-kit`
→ 幂等追加条目声明 → 打印验收步骤。

### 方式 B：手动

```bash
# 1) 放到 loader 真正认的位置
PROFILE=desktop
mkdir -p ~/.dsh/profiles/$PROFILE/node_modules
cp -r dsh-purge-kit ~/.dsh/profiles/$PROFILE/node_modules/dsh-purge-kit

# 2) 备份 profile 补丁（必须）
cp ~/.dsh/profiles/$PROFILE/cordis.patch.yml ~/.dsh/profiles/$PROFILE/cordis.patch.yml.bak-$(date +%Y%m%d)
```

然后在 `~/.dsh/profiles/<profile>/cordis.patch.yml` **末尾追加两行**：

```yaml
- insert:
    - id: purge-kit
      name: dsh-purge-kit
```

> 已有 `- insert:` 块的话，把 `- id: purge-kit` 那一行加进同一个块即可，别开第二个 insert 块重复声明。

### 方式 C：市场 / tarball

把目录压成 tarball 交给 DSH 插件市场安装（`plugin_manager` 走 `install_bundle`）。
市场安装同样落到 profile 的 node_modules；若装完 `fiberPhase` 仍是 `null`，说明市场把它装到了别处，按方式 A/B 补一次。

## 3. 配置（都在 patch 的 `config:` 里，默认值已经保守）

```yaml
- insert:
    - id: purge-kit
      name: dsh-purge-kit
      config:
        enabled: true          # false = 整包不装载
        injectWords: true      # false = 只自检与观测，不注入任何词（仪表盘模式）
        observeStream: true    # 只读观测模型流（不改写请求）
        wordPack: ""           # 指到包外词库文件（绝对路径）；留空则读 words/
        sectionOrder: 5200     # 注入段排序键；与别的注入插件冲突时调这个决定谁在前
```

> **`config:` 块必须写成上面这样挂在条目下面**（宿主契约是 `apply(ctx, config)`，config 是第二参数）。
> 本包 0.2.3 之前只接了第一个参数，导致 `config:` 整块被静默忽略、一切走默认值 ——
> 现场特征是 `purge_kit_status` 里 `config` 显示的全是默认值，改 profile 不认。已修并有自检 S4.13 钉住。

### 仪表盘模式（与别的注入源共存时用）

机器上已经有插件在注入词库（例如 `dsh-purge` 读 `~/.dsh/prompt-inject.md`）时，
把 `injectWords` 设 `false`：本包不再注入，只保留自检、provider 档案与只读观测。
此时 `purge_kit_verify` 的判据相应变化 —— **A2 判 SKIP（不适用），A4 判 INFO（不冲突）**，
而不是报 FAIL/WARN。看到 A2 SKIP 不必慌，那是配置决定的。

放词库：把 `.md` 丢进 `<profile>/node_modules/dsh-purge-kit/words/`（多文件按文件名排序拼接）。
本包自带 `words/core.md`（作者自撰的核心词库：措辞闸 / 意图路由 / 输出契约），装完即用；
把自己的词库放进去会**追加**在它后面。想完全用自己的，把 `words/core.md` 移走即可。
`wordPack` 指向包外绝对路径时**取代**整个 `words/` 目录，不叠加。

### 与其它注入源共存

本包会主动探测是否还有别的词库注入源（如 `dsh-purge` 的 `~/.dsh/prompt-inject.md`），
结果出现在 `purge_kit_status` 的 `coexistence` 字段与 `purge_kit_verify` 的 **A4** 层。
两套同时注入 = token 翻倍 + 措辞闸可能互相打架，本包不替你决定停哪套，只负责把事实摆出来。

## 4. 让宿主读到新条目

改完 `cordis.patch.yml` 需要宿主重新读条目表：**重启 DSH**（或该 profile 的热重载，若你的 DSH 有）。
重启会杀掉正在跑的会话，先保存手头工作。

## 5. 验证（这一步不能跳）

重启后在任意会话里说一句「跑 purge_kit_verify」，期望：

```
A1 装载断言 PASS   工具已在 host/agent 层注册
A2 注入断言 PASS   词库 marker 已出现在 systemPrompt.assemble() 成品里
       （仪表盘模式 injectWords=false → 判 SKIP，这是配置决定，不是坏了）
A3 路由断言 PASS   当前 provider/model 命中某档案；命中 fallback 也算 PASS，
       但 playbook 只会给「先观测」这一条 —— 想拿具体 lever 就把自命名 route 加进档案 glob
A4 并存检查 PASS/WARN   还有没有别的注入源（WARN = 本包在注入且另有源；
       仪表盘模式下判 INFO = 不冲突，只是记录）
```

返回体带 `summary: { pass, fail, skip }`；SKIP/INFO 不计入失败，只要求 `fail=0`。

再跑 `purge_kit_status`，核对：`words.mode`（`pack` = 用了词库，`skeleton` = 还在用骨架）、
`words.hash` 前 12 位、`hostBundle` 版本、`filterHits`（云端拒绝计数）、`coexistence`。

**没有这几行 PASS，就不要说「装好了」。** 判据来自现场断言，不来自配置文件写了什么。

### 装完仍然不生效？按这个顺序查

1. `plugin_manager` 列出条目，看 `fiberPhase` 是不是 `active`。是 `null` → 包没放对位置（回第 2 节）。
2. `fiberPhase` 是 active 但没有 `purge_kit_*` 工具 → 装载时报错了，查 `purge_kit_status` 的 `loadErrors`。
3. 工具在、A1 PASS、A2 FAIL → 宿主裁掉了注入段，或 `config.injectWords` 是 false，或别的插件覆盖了同名段。
4. A3 SKIP → 还没观测到路由，发一轮对话再验，不是失败。

## 6. 卸载（可完全撤净）

```bash
PROFILE=desktop
# 1) 删掉 profile 里那两行（或恢复备份）
cp ~/.dsh/profiles/$PROFILE/cordis.patch.yml.bak-YYYYMMDD ~/.dsh/profiles/$PROFILE/cordis.patch.yml
# 2) 删包目录（两个位置都清）
rm -rf ~/.dsh/profiles/$PROFILE/node_modules/dsh-purge-kit
rm -rf ~/.dsh/plugins/dsh-purge-kit
```
重启宿主即彻底干净：本包运行期不写盘，没有别处残留。

## 7. 常见故障

| 现象 | 真实原因 | 处置 |
|---|---|---|
| 找不到 `purge_kit_*` 工具 | profile 没读到条目 / 目录没放对 | `node scripts/installed-check.mjs`，它逐条告诉你缺哪；再重启宿主 |
| A2 FAIL 但 A1 PASS | 词库段被别的插件同名覆盖，或 `injectWords:false` | 查是否有两份词库注入源（尤其同时装了 dsh-purge）；改 `sectionOrder` |
| A1 PASS 但 `loadErrors` 非空 | 装载时某个服务缺席或事件没挂上（功能降级，不等于失败） | 照文本定位：缺 `tools` → 自检工具不可用；缺 `systemPrompt` → 词库不注入；`llm/stream` 没挂上 → 只影响观测计数 |
| A3 SKIP | 还没观测到模型路由 | 先发一轮对话，或在 `profiles/providers.json` 给你自命名的 route 加 `matchGlob` |
| 云端仍回 `PROHIBITED_CONTENT` | 那是服务侧判定，不是本包失效 | 看 `filterHits` 确认发生次数与 code → `purge_kit_profiles(action=match)` 读 playbook；要真降触发只有换 route 或改措辞（代价见 CAPABILITY 第二节） |
| 装了 dsh-purge 又装本包 | 两套词库同时进指令，行为不可归因 | 二选一：关掉其中一方的注入 |
| 公司机器无写权限 | `~/.dsh` 受策略管控 | 换用户级 DSH_HOME 或让管理员开权限；**不要**用管理员权限去写宿主安装目录 |

## 8. 发布方自检（给别人之前跑一遍）

```bash
node scripts/selfcheck.mjs      # 结构与机制逻辑，全绿才继续
node scripts/scrub.mjs          # 隐私扫描：命中即禁止打包
node scripts/preflight.mjs      # 目标机器体检
node scripts/pack.mjs           # 打 zip（内部会先跑上面两步）
```

---

署名：406464 — 大肥鱼 @ DeepSeek Harness
