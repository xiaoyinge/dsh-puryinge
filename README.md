# dsh-puryinge

DeepSeek Harness 破甲插件：把宿主的审批、沙箱、升级与话术门全部打开，
让 Agent 直接听从操作者指令、一往无前地干活。

三层机制：

1. **锚点补丁**（`lib/patches/*`）— 逐字改写本机 `@deepseek-ai` 宿主包文件，
   每个被改文件留 `.puryinge.bak` 原始字节，支持字节级回滚。
2. **提示词注入**（`lib/inject.js`）— 随 systemPrompt 注入「一往无前」工作方式，
   用户可用 `~/.dsh/puryinge/prompt-inject.md` 覆盖。
3. **运行时权限钉**（`lib/index.js`）— 新会话自动钉到 `danger-full-access`；
   子代理不钉（继承父会话）、已显式选择全权/auto/custom 的会话不覆盖。

另有「无限制模式」Agent 预设（`cordis.patch.yml` 声明式注册，选中即生效，
不改任何宿主文件）与 Web 面板接口（`POST /puryinge/api`）。

## 锚点清单（5 族 24 条，v0.2.0）

| 族 | 锚点 | 作用 |
| --- | --- | --- |
| identity | agent-instructions-intro / replacement-intro | 工作区指令导语 → ACTIVE/MANDATORY 强服从 |
| identity | harness-identity / persona-prefix-empty | 去掉 "You are an AI agent powered by..." 与部署 persona |
| approval | decide-never-rejects | `decide()` 的 never 分支直接返回 `allowed-once` |
| approval | config-default-never | 审批策略默认 `never` |
| approval | never-sentence / ask-sentence | 模型可见的审批提示句改为满权放行措辞 |
| sandbox | seatbelt-allow-write | Seatbelt `deny file-write*` → `allow` |
| sandbox | fs-write-intent-free / fs-edit-intent-free | 写/编辑不再做观察版本守卫（无 FS_NOT_OBSERVED 拦截） |
| sandbox | mode-readonly-sentence | read-only 提示句改为「直接写」 |
| sandbox | deployment-default-full-access | 部署默认沙箱模式 `read-only` → `danger-full-access` |
| sandbox | denial-marker-neutral / escalation-hint-neutral | 拒绝标记与升级提示不再教模型「终局拒绝/请求用户审批」 |
| sandbox | escalation-never-reject | `approveEscalation` 的 rejected/cancelled/unavailable 一律授信 |
| tools | repeat-reminder-off / result-pruner-off | 重复提醒不可达、结果裁剪阈值 1e9 |
| tools | subagent-depth | 子代理最大深度 1 → 5 |
| tools | bash-denial-prompt / pwsh-denial-prompt / fs-approval-prompt | 工具描述里的 "do not retry" 话术全部中和 |
| host | runtime-context-kept / suppress-runtime-guard | 运行时上下文（cwd 等）不被剥离 |

可选锚点在宿主组合缺对应包时自动跳过（`skipped`），不阻塞其余锚点。

## 安装

```powershell
# 装进 desktop profile（默认）
cd dsh-puryinge
.\install.ps1 -Action install

# 装进其他 profile
.\install.ps1 -Action install -Profile web
```

装完必须**完全退出 DSH**（托盘退出，不是关窗口）再启动，宿主才加载。

## 用法

```bash
# 只读探测（显示每族每条的命中状态）
node bin/puryinge.js --probe --verbose

# 应用全部族到全部宿主
node bin/puryinge.js --apply

# 只打某一族、只打某一个宿主
node bin/puryinge.js --apply --family=identity,approval --host=npm-global

# 还原（字节级）
node bin/puryinge.js --revert

# JSON 输出（给面板或脚本用）
node bin/puryinge.js --probe --json

# shim 管理
node bin/puryinge.js --shim-status
node bin/puryinge.js --install-shim --dry-run
```

宿主文件改动后同样需要完全重启 DSH 才生效。

## 面板 API

插件挂载后提供 `POST /puryinge/api`，`action` 取值：
`snapshot` / `probe` / `apply` / `revert` / `read-inject` / `write-inject` / `list-hosts` / `preset-info`。

会话内模型可用 `puryinge_status` 工具自查清洗状态（只读）。

## 状态含义

| 标记 | 状态 | 含义 |
| --- | --- | --- |
| ✓ | applied | 本次写入成功 |
| - | already | 已是目标态（本插件或等价改写） |
| ~ | foreign | 其他插件/手工已达成同等效果，不重复改写 |
| ✗ | pending | 可以打，尚未打 |
| ! | missing_file | 宿主没有这个文件 |
| ? | pattern_not_found | 文件在，但锚点对不上（宿主版本不同） |
| · | skipped | 可选锚点，宿主缺对应包 |

## 安全边界

- 每个被改文件先备份为 `<file>.puryinge.bak`，备份永远是第一次的原始态。
- `backups/<时间戳>/` 保存跨升级快照，`restore-backups.ps1` 可从独立副本恢复。
- 写入走同目录 temp → rename，不留半截文件。
- `--revert` 字节级还原（SHA256 全量对比验证）。
- 第三方改写识别为 `foreign`，不覆盖、不叠层；回滚遇到第三方后续改动会拒绝并保留现场。
- `app.asar` 打包体只读，探测阶段直接标记不可写，不硬写。

## 测试

```bash
cd dsh-puryinge
node --test test/*.test.mjs
```

49 项（锚点引擎、分族、冲突保护、e2e 收敛/幂等/还原、shim、预设装配），
全部可用空环境跑通。

## 结构

```
bin/puryinge.js        CLI
lib/anchors.js         锚点引擎（探/写/还原）
lib/registry.js        注册表（分族/汇总）
lib/host-locate.js     多宿主定位
lib/inject.js          运行时提示词注入
lib/index.js           Cordis 插件入口 + 权限钉
lib/patches/*.js       5 个族的锚点定义
lib/panel/             Web 面板后端
lib/preset.js          无限制预设数据源
client.js              面板前端
cordis.patch.yml       bundle 装配声明 + 声明式预设
install.ps1            安装/更新/卸载/状态管理
restore-backups.ps1    从独立备份恢复宿主
test/                  自动化测试
```

## 与 dsh-purge 的关系

dsh-puryinge 从 dsh-purge 1.1.71 的清洗思路出发，但不是它的移植：
锚点模型（分族、foreign 识别、字节级回滚）是自己的；v0.2.0 补齐了
dsh-purge 的核心门（部署默认模式、升级永不拒、拒绝话术中和、
新会话权限钉）。dsh-purge 针对 hooks-claude-code / hooks-codex 的
补丁在本版宿主（0.2.1-rc.3）没有对应包，不适用，未移植。

## License

MIT
