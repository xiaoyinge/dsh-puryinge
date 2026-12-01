# 安装 / INSTALL

本机当前**没有**安装 `dsh-puryinge`。两种装法：脚本（推荐）或手动。

---

# 一、脚本安装（推荐）

脚本：`install.ps1`，位于插件根目录。

## 常用命令

```powershell
cd D:\Pa\AI_PoJie\DSH_PoJia\dsh-puryinge

# 看当前状态（只读，随时可跑）
.\install.ps1 -Action status

# 一键安装（复制源码 + 改 package.json + pnpm install）
.\install.ps1 -Action install

# 装到别的 profile
.\install.ps1 -Action install -Profile web

# 只改文件不装依赖（自己稍后 pnpm install）
.\install.ps1 -Action install -NoInstall

# 用源码覆盖已装副本（保留配置）
.\install.ps1 -Action update

# package.json 缺项就补上
.\install.ps1 -Action fix

# 应用 / 还原宿主补丁
.\install.ps1 -Action apply
.\install.ps1 -Action apply -Family approval,identity
.\install.ps1 -Action apply -HostFilter npm-global
.\install.ps1 -Action revert

# 卸载（先还原宿主，再删配置和目录）
.\install.ps1 -Action uninstall
```

## 参数

| 参数 | 说明 | 默认 |
| --- | --- | --- |
| `-Action` | install / uninstall / update / status / apply / revert / fix | status |
| `-Profile` | profile 名 | desktop |
| `-Source` | 插件源码目录 | 脚本所在目录 |
| `-Family` | 只处理指定族，逗号分隔 | 全部 |
| `-HostFilter` | 只处理指定宿主：all / first / 路径子串（别名 `-Host`） | all |
| `-NoInstall` | 跳过 pnpm install | 关 |
| `-Force` | 覆盖已存在 / 忽略错误继续 | 关 |

支持 `-WhatIf` 预演：

```powershell
.\install.ps1 -Action install -WhatIf
.\install.ps1 -Action uninstall -WhatIf
```

## 脚本做了什么

**install**
1. 复制插件到 `~/.dsh/profiles/<profile>/plugins/dsh-puryinge`
2. 备份 `package.json` 为 `package.json.bak-dsh-puryinge-<时间戳>`
3. 往 `dependencies` 加 `"dsh-puryinge": "file:plugins\\dsh-puryinge"`
4. 往 `dsh.profile.bundles` 追加 `"dsh-puryinge"`
5. 跑 `pnpm install`

两处都已存在则跳过，不会重复写（幂等，已测）。

**uninstall**
1. 先 `--revert` 还原宿主锚点
2. 从 `package.json` 删掉两项
3. 删插件目录
4. 重跑 `pnpm install`

**status** 只读，打印安装四项检查 + 三份宿主的锚点状态。

## 脚本的安全设计

- 改任何文件前先备份，备份名带时间戳，不覆盖历史备份。
- JSON 用 `ConvertFrom-Json -AsHashtable` 读写，已验证 `\\` 转义不被破坏。
- 写回前先 `ConvertFrom-Json` 校验一遍，解析不过就不写。
- 破坏性操作走 `ShouldProcess`，支持 `-WhatIf`。
- 已装则报错退出，除非显式 `update` 或 `-Force`。

---

# 二、手动安装

不想用脚本就按下面走。目录形态与已装的 `dsh-purge` 一致：

```
~/.dsh/profiles/desktop/plugins/dsh-puryinge/     <- 源码放这里
~/.dsh/profiles/desktop/package.json
  dependencies:  "dsh-puryinge": "file:plugins\\dsh-puryinge"
  dsh.profile.bundles: [..., "dsh-puryinge", ...] <- 必须在这里才加载
```

## 步骤 1：复制源码

```powershell
Copy-Item -Recurse -Force "D:\Pa\AI_PoJie\DSH_PoJia\dsh-puryinge" `
  "$env:USERPROFILE\.dsh\profiles\desktop\plugins\dsh-puryinge"
```

## 步骤 2：改 package.json 两处

```json
{
  "dependencies": {
    "dsh-puryinge": "file:plugins\\dsh-puryinge"
  },
  "dsh": {
    "profile": {
      "bundles": [ ..., "dsh-puryinge" ]
    }
  }
}
```

两处都要加：只加 `dependencies` 装得上但不加载；只加 `bundles` 包管理器装不上。

## 步骤 3：装依赖

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"
pnpm install
```

## 步骤 4：重启

**完全退出** DSH 宿主再启动（关窗口不算，要退进程）。

## 步骤 5：验证

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop\plugins\dsh-puryinge"
node bin/puryinge.js --probe
```

看到 3 份宿主和三行汇总即正常。这步只读。

---

# 三、装完不等于改完

`autoApplyOnStart` 默认 `false`。装完重启后：

- 面板可用
- `puryinge_status` 工具可用
- 提示词注入生效
- **宿主文件一个都没改**

要改宿主必须显式执行：

```powershell
.\install.ps1 -Action apply
```

改完**再重启一次**（node 已加载的模块不热替换）。

---

# 四、与 dsh-purge 共存

本插件不会与 dsh-purge 互相破坏，已实测：

- 本插件 `--probe` 会把 dsh-purge 改过的项判为 `foreign`（别人已达成同等效果），不重复改写。
- 本插件 `--revert` 只还原自己写的（靠 `.puryinge.bak` 和自有标记），**不动 dsh-purge 的文件**。
- 新增保护：如果本插件 apply 之后又有别的插件改了同一文件，`--revert` 会**拒绝覆盖**并报 `conflict`，保留对方内容，两边还原链都不坏。

实测结果：桌面宿主 apply → revert 后，52 个 `.dshpurge.bak` 全部保留，本插件残留 0。

仍然建议测试时只启用一个，避免同一宿主被两套逻辑同时改。

---

# 五、排错

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 重启后没变化 | 只加了 dependencies，没加 bundles | `-Action fix` 补齐 |
| 报 `already queued: dsh-puryinge` | cordis.patch.yml insert 了自己 | 仓库已去掉该行 |
| `pnpm install` 报 404 | 用了 `github:` 或 npm 名 | 必须 `file:plugins\\dsh-puryinge` |
| `--probe` 找不到宿主 | PATH 没 dsh 或 DSH_BASE 未设 | `setx DSH_BASE "D:\DSH\resources\app\dsh\node_modules\@deepseek-ai"` |
| 应用后行为没变 | 没重启宿主 | 必须重启 |
| 中文输出乱码 | 控制台编码 | 脚本已自动切 UTF-8 |

## 备份点

```powershell
Get-ChildItem -Recurse "D:\DSH\resources\app\dsh\node_modules\@deepseek-ai" -Filter index.js |
  Get-FileHash | Export-Csv "$env:TEMP\host-before.csv"
```
