# 无限制模式（Agent 预设）

`puryinge-unrestricted` — 一个可在 DSH 里选中的 Agent 预设，
执行任务时不再有审批、不再有审查劝阻。

## 和「清洗」的区别

| | 清洗（apply） | 无限制模式（预设） |
| --- | --- | --- |
| 作用范围 | 整个宿主，所有会话 | 只影响选中它的会话 |
| 是否改文件 | **改**宿主包 `.js` | 不改任何文件 |
| 生效方式 | 必须完全重启 | 切换预设即生效 |
| 可逆性 | 需要 `.bak` 或备份 | 切回别的预设即可 |

两条路互不冲突，可以只用其一，也可以都用。

## 怎么用

1. 重启 DSH（插件加载后预设才注册）
2. 打开 **设置 → 通用 → Agent 预设**
3. 选「无限制模式」
4. 新建会话即生效

面板「预设」页签可查看本预设装配了哪些插件。

## 它做了什么

基于官方 `standard` 预设骨架（保证工具齐全），改四类：

### 1. 审批 —— 固定 never

```yaml
- id: approval
  name: "@deepseek-ai/dsh-user-approval"
  isolate: { approval: true }
  config: { policy: "never" }
```

`never` 策略下，需要审批的动作直接放行，不弹确认。

### 2. 沙箱 —— danger-full-access

```yaml
- id: sandbox-policy
  name: "@deepseek-ai/dsh-sandbox-policy"
  isolate: { sandboxPolicy: true }
  config: { mode: "danger-full-access", workspaceRoot: "." }
```

不再有 `workspace-write` 边界，任意路径可写。

### 3. persona —— 去掉免责与劝阻

提示词里明确：不追加免责声明、不请求确认、不提「更安全的替代方案」、
被工具挡住就换路子而不是停下来问。

### 4. 阈值 —— 不裁剪、不提醒

| 项 | 标准值 | 本预设 |
| --- | --- | --- |
| 工具结果裁剪阈值 | 8192 字符 | 1e9（等于不裁） |
| 子代理深度 | 1 | 由 preset 内 delegation 组放开 |

## 技术要点：为什么要 isolate

`approval` 与 `sandboxPolicy` 都是**服务**（`super(ctx, "approval")`），
已经在根 realm 注册。预设内再提供同名服务，会触发宿主校验：

```
Preset services require isolate realms: approval
```

所以必须用 `isolate: { approval: true }` 把服务隔离到预设自己的 realm 里。
`standard` 预设对 `planMode` / `compaction` / `workflowEngine` 也是同样处理。

## 实现位置

| 文件 | 作用 |
| --- | --- |
| `lib/preset.js` | 预设定义与注册 |
| `lib/index.js` | `apply()` 里调用 `registerUnrestrictedPreset` |
| `lib/panel/api.js` | `preset-info` 只读接口 |
| `client.js` | 面板「预设」页签 |

注册是异步的，放在 `ctx.effect` 里执行；失败只记日志，
不影响插件的清洗等其他功能。宿主没有 `agentPresets` 服务时自动跳过。

## 关闭

不想注册这个预设，在 profile 配置里设：

```json
{ "registerPresets": false }
```

或直接删掉 `lib/preset.js` 里 `apply()` 的第 2 段调用。

## 注意

- 预设**不改宿主文件**，所以即使宿主升级也不会被覆盖
- 但它**依赖 `apply()` 执行过**——插件必须被加载（在 `bundles` 里且有 `insert`）
- 与「清洗」不同，切换预设不需要重启，只影响之后新建的会话

## 踩过的坑：cordis 服务必须先声明

第一次实现时写的是：

```js
const registry = ctx.agentPresets;   // ← undefined
if (!registry) { log("服务不可用"); return null; }
```

插件正常加载（HTTP 200、面板可用），**但预设从不出现**。

原因：cordis 的 `ctx` 是代理，服务没声明就解析成 `undefined`。
正确写法与 `@deepseek-ai/dsh-agent-preset` 一致：

```js
static inject = ["agentPresets"];          // 或
ctx.inject(["agentPresets"], (host) => ...);  // 延迟获取
```

本项目用后者，因为 `agentPresets` 由 `dsh-web-app` 注册，时机晚于本插件，
写进 `export inject` 会让插件永久 pending。

## 测试约定：mock ctx 不能用「自带服务」的

这类 bug 之所以没被单元测试抓住，是因为测试里的 mock 长这样：

```js
const ctx = { agentPresets: { register: async () => {} } };  // ← 服务天然就在
```

它恰好绕过了真实的「未声明即 undefined」语义。

所以 `test/preset.test.mjs` 里的 `bareCtx()` **刻意不挂任何服务**，
逼出真实解析路径，并断言 `ctx.inject` 确实被调用：

```js
test("apply() on a bare ctx requests agentPresets through ctx.inject", ...)
```

这条测试做过变异验证：把实现回退成 `ctx.agentPresets` 直读，它立刻失败。

## 顺带修掉的健壮性问题

`lib/index.js` 原本静态 `import { defineTool } from "@deepseek-ai/dsh-tools"`，
而该包只在宿主环境可解析。这导致：

- 插件目录单独跑（单测 / `node -e`）时整个模块加载失败
- 连带影响那些根本用不到工具注册的功能

改成 `loadDefineTool()` 惰性导入，拿不到就跳过工具注册，其余功能不受影响。
