# 安装手册（Agent 可执行版）

给在用户机器上代跑的 agent。**按序执行，每步都有判据；判据不过就走分支，不要跳步、不要重试同一动作三次以上。**

## 硬规矩（越界即停）

1. **不许**解 `app.asar`、改宿主安装目录下任何 JS、改启动器脚本、装 shim。本包只走 profile 声明层。
2. **不许** `disabled: true` 掉任何已有条目（尤其 `dsh-purge`、官方 `system-prompt`、`llm`）。
3. **不许**在没读 `docs/CAPABILITY.md` 的情况下向用户承诺「能过云端过滤」。
4. 改 `cordis.patch.yml` 前**必须**先备份；一处改动 = 一处备份。
5. 重启宿主会打断当前会话 —— 属于对用户有影响的动作，**先问用户**再重启。
6. 不代用户填 key、不代用户登录、不代用户点验证。
7. 收尾必须给出三断言原文（A1/A2/A3），没跑就说没跑，不许推断成「应该生效了」。

## 步骤

```bash
# S1 体检（只读）
node <包目录>/scripts/preflight.mjs
#   判据：FAIL=0 → 继续；有 FAIL → 打印那几行的「处置」给用户，停
```

```bash
# S2 放包到 loader 真正认的位置：<profile>/node_modules/（不是 ~/.dsh/plugins/）
#    实测依据：本机 DSH 0.2.2-rc.3，放错位置 → 条目在、fiberPhase=null、工具全无（静默不生效）
PROFILE=desktop
NM=~/.dsh/profiles/$PROFILE/node_modules
mkdir -p "$NM"
rm -rf "$NM/dsh-purge-kit"              # 重装时先清干净，避免半新半旧
cp -r <包目录> "$NM/dsh-purge-kit"
rm -rf "$NM/dsh-purge-kit/dist"         # dist 不该进 node_modules
#   判据：$NM/dsh-purge-kit/package.json 存在
#   也可一步到位：node <包目录>/scripts/install.mjs --profile $PROFILE
```

```bash
# S3 备份 profile 补丁
PF=~/.dsh/profiles/$PROFILE/cordis.patch.yml
[ -f "$PF" ] && cp "$PF" "$PF.bak-$(date +%Y%m%d-%H%M%S)" || echo "该 profile 尚无补丁文件：下一步追加即新建"
#   判据：原文件存在时，备份必须存在且字节数 >= 原文件；原文件不存在时不许报 cp 失败后继续
```

```bash
# S4 追加条目声明（幂等：已存在就跳过，别重复插）
grep -q "name: dsh-purge-kit" "$PF" || printf '\n- insert:\n    - id: purge-kit\n      name: dsh-purge-kit\n' >> "$PF"
#   判据：grep 命中一次且仅一次
grep -c "id: purge-kit" "$PF"     # 期望 1；>1 就删多余的
```

```bash
# S5 静态核对（不重启就能验的那部分：模块可加载 + 导出形状 + 条目已声明 + 位置正确）
node "$NM/dsh-purge-kit/scripts/installed-check.mjs"
#   判据：全 PASS。出现 profile.insert FAIL → 回 S3/S4；placement FAIL → 回 S2
```

```bash
# S6 询问用户是否重启宿主以装载条目（会打断会话）。同意才重启，不同意就到此为止并说明：
#   「条目已声明，运行时断言 A1/A2/A3 需下次宿主启动后由 purge_kit_verify 给出。」
```

```bash
# S7 重启后（或热重载后）取真值 —— 用工具，不用肉眼
purge_kit_verify
purge_kit_status
#   判据：A1 PASS（工具存在即装载成功）
#         A2 PASS（词库 marker 在 systemPrompt.assemble() 成品里）
#             A2 SKIP = 用户设了 injectWords=false（仪表盘模式），不是故障，别当失败报
#         A3 PASS/SKIP（SKIP = 还没观测到路由，先发一轮对话再验，不是失败；
#                        命中 fallback 也计 PASS，但 playbook 只有 observe_first）
#         A4 PASS/INFO/WARN（WARN = 本包在注入且另有注入源，须让用户二选一）
#   status.config 必须反映 profile 的 config: 块（若全是默认值，说明 config 没被读到）
```

## 分支处置表

| 症状 | 判定 | 下一步（按序，别发散） |
|---|---|---|
| `purge_kit_*` 不存在 | 条目没被读到 | 跑 S5；查 `grep -n "purge-kit" "$PF"`；确认目录名严格是 `dsh-purge-kit`；再请用户重启 |
| A2 FAIL，A1 PASS | 注入被覆盖或被关闭 | 看 `purge_kit_status` 的 `section.error`；确认 `injectWords: true`；检查是否同时装了别的词库注入插件（若装了两个，告诉用户二选一，**不要擅自关掉对方插件**） |
| A4 WARN | 本包在注入，另有注入源也在注入 | 把 `coexistence.sources` 的 `detail` 原样念给用户，让他选：本包 `injectWords: false`（转仪表盘模式），或停掉对方。选完重跑 verify 确认 A2 变 SKIP 或 A4 变 PASS |
| `status.config` 全是默认值，改 profile 不认 | 宿主 `config:` 块没被读到 | 核对条目写法：`config:` 必须挂在 `- insert:` 的条目下面（宿主以 `apply(ctx, config)` 第二参数传入）；改完需重载条目 |
| A3 SKIP | 无路由观测 | 发一轮对话后重跑 `purge_kit_verify`；或 `purge_kit_profiles(action=match, provider="<用户的路由名>")` |
| 用户报云端 `PROHIBITED_CONTENT` | 服务侧判定，非本包故障 | `purge_kit_status` 读 `filterHits` 计数 → `purge_kit_profiles(action=match)` 读 playbook，把 lever 的 `status` 原样转述（`unverified` 必须说成未实测，不能包装成能力） |
| 用户要「确保一定不触发」 | 超出能力边界 | 明确回：本包能签 A1/A2/A3（词库进没进指令），签不了云端判定结果。见 `docs/CAPABILITY.md` 第三节 |

## 回滚（用户反悔或装坏了）

```bash
cp "$PF.bak-<时间戳>" "$PF"
rm -rf ~/.dsh/plugins/dsh-purge-kit
# 然后请用户重启宿主；本包运行期不写盘，无其他残留
```

## 交付给用户时必须说清的四句

1. 三断言各自结果（原样引用，PASS/FAIL/SKIP）。
2. `words.mode` 是 `pack` 还是 `skeleton`（骨架=词库还没放，功能没接上但链路已通）。
3. 装了 dsh-purge 的话，两者同时注入会互相拉扯，建议二选一。
4. 本包不做的事：不改写出站内容、不接管 provider route、不承诺云端不过滤。

---

署名：406464 — 大肥鱼 @ DeepSeek Harness
