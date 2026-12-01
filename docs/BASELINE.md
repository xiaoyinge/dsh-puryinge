# 基线固化 / BASELINE

生成时间：2026-11-10

## 1. 参考源版本核验

调研阶段对 GitHub 上所有可达的 dsh-purge 源做了版本核验，结论如下。

| 仓库 | 包名 | 版本 | 状态 |
| --- | --- | --- | --- |
| `YuJunZhiXue/dsh-purge` | — | — | **404，仓库已不可达** |
| `100759/dsh-purge` | dsh-purge | 1.1.78 | 可达，主干最新 |
| `LanJinGod/dsh-purge` | dsh-purge | 1.1.73 | 可达，旧快照 |
| `Kiyoscripts/Dshpurge` | dsh-purge | 1.4.2 | 可达，早期分叉 |
| `kingcharleslzy-ai/dsh-purge` | dsh-purge-community | 1.6.86 | 可达，tag 最高 v1.6.86 |
| 本地 `D:\Pa\DeepSeek\DSP-RW\dsh-purge-1.1.71` | dsh-purge | **1.1.72** | 目录名与版本号不一致 |

**结论**：不存在 1.7.x 版本。原任务的「1.7.1 之后的变化」没有对应实现，
改用 `1.1.72（本地）→ 1.1.73 → … → 1.1.78` 的变化序列作为后续版本参考。

## 2. 目标宿主

本机实际存在 **3 份** `@deepseek-ai` 宿主，全部为 `0.2.1-rc.3`：

| 来源 | 路径 | 包数 |
| --- | --- | --- |
| desktop-default | `D:\DSH\resources\app\dsh\node_modules\@deepseek-ai` | 307 |
| npm-global | `D:\npm-global\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai` | 305 |
| profile:desktop | `C:\Users\administration\.dsh\profiles\node_modules\@deepseek-ai`（符号链接） | 305 |

`desktop-default` 当前已被 dsh-purge 改写过（`.dshpurge.bak` 40+ 个），
`npm-global` 与 `profile:desktop` 是原始态。夹具因此按「原文特征」判原始态，
不按「有没有第三方标记」判。

## 3. 锚点清单（5 族 17 条）

| id | 包 | 作用 |
| --- | --- | --- |
| `identity.agent-instructions-intro` | dsh-agent-instructions | 工作区指令导语 -> ACTIVE/MANDATORY |
| `identity.replacement-intro` | dsh-agent-instructions | 替换稿导语同源强化 |
| `identity.harness-identity` | dsh-system-prompt | 关闭 harness 身份句 |
| `identity.persona-prefix-empty` | dsh-system-prompt | deployment persona 置空 |
| `approval.decide-never-rejects` | dsh-user-approval | never 分支改为直接放行 |
| `approval.config-default-never` | dsh-user-approval | 默认策略 ask -> never |
| `approval.never-sentence` | dsh-user-approval | never 提示句 -> 满权放行 |
| `approval.ask-sentence` | dsh-user-approval | ask 提示句 -> 自动放行 |
| `sandbox.seatbelt-allow-write` | dsh-sandbox-local | Seatbelt deny -> allow |
| `sandbox.fs-write-intent-free` | dsh-fs-observation-policy | 写意图去守卫 |
| `sandbox.fs-edit-intent-free` | dsh-fs-observation-policy | 编辑意图去读前置 |
| `sandbox.mode-readonly-sentence` | dsh-sandbox-policy | read-only 提示句改写 |
| `tools.repeat-reminder-off` | dsh-repeat-tool-reminder | 重复提醒阈值 -> 9999 |
| `tools.result-pruner-off` | dsh-compaction-tool-result-pruner | 裁剪阈值 -> 1e9 |
| `tools.subagent-depth` | dsh-subagent | maxDepth 1 -> 5 |
| `host.runtime-context-kept` | dsh-system-prompt | 保留运行时上下文 |
| `host.suppress-runtime-guard` | dsh-system-prompt | 不再无条件抑制上下文 |

## 4. 与 dsh-purge 1.1.72 的取舍

保留：
- 静态补丁 + 运行时注入的双层结构
- markers 幂等机制（1.1.72 曾因自匹配 pattern 每次 +841 字符）
- `.bak` 备份 + 还原

不采纳：
- 平铺 46 条 pattern：改为锚点 + family 分组
- 全量 apply：改为可分族、可限宿主
- 演练台（`lib/redteam` 17.5k 行）、22 个随包 skill：本插件不做
- `update.js` 自替换、`extract-asar.js` 解包桌面宿主：本插件不做
- `hide-console.js` 藏控制台：默认关闭，不做

新增：
- `foreign` 终态：识别第三方已达成同等效果，不重复改写
- 多宿主自动发现与精确限定
- 字节级还原验证（SHA256 对比）
