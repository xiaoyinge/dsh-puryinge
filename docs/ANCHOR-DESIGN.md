# 锚点体系 / ANCHOR DESIGN

## 一条锚点是什么

锚点 = 「哪个包的哪个文件」+「把哪段文本换成什么」+「怎么判断已经做过」。

```js
{
  id: "approval.config-default-never",
  family: "approval",
  pkg: "dsh-user-approval",
  rel: ["lib/index.js"],
  replacements: [{
    pattern: 'static Config = z.object({ policy: z.union(["ask", "never"]).default("ask") });',
    replace:  'static Config = z.object({ policy: z.union(["ask", "never"]).default("never") });',
  }],
  markers: ['z.union(["ask", "never"]).default("never")'],
  legacyMarkers: [],
}
```

## 三个字段决定行为

| 字段 | 作用 |
| --- | --- |
| `replacements` | 正向改写。pattern 可以是字符串（精确文本）或正则 |
| `markers` | 「这是本插件做的」的标记。命中即 already，不再改写 |
| `legacyMarkers` | 「别人已经做过同等效果」的标记。命中即 foreign，不改写、不报错 |

`foreign` 是本插件相对 dsh-purge 的关键新增：同一台机器上两个插件先后改同一个文件时，
旧插件会把对方的成果当成「没打」，重复叠层，越改越长。

## 判定顺序

```
文件不存在  -> missing_file（optional 则 skipped）
markers 命中 -> already
legacy 命中  -> foreign
pattern 命中 -> pending
都没有       -> pattern_not_found
```

## 安全保证

1. **备份永不覆盖**：`ensureBackup` 只在 `.puryinge.bak` 不存在时创建，
   备份永远是第一次动手前的原始态。
2. **原子写**：同目录 temp → rename，Windows 上先删目标再 rename。
3. **字节级还原**：`revertFile` 优先用备份整份回填，而不是做反向文本替换。
4. **无备份兜底**：没有备份时按 `replace -> pattern` 反向替（只对字符串 pattern 生效），
   替换不到就报 skipped，绝不写坏文件。

## 添加一条新锚点

1. 打开目标包源码，找到要改的那行原文。
2. 在对应族的 `lib/patches/*.js` 里加一条 spec。
3. pattern 用完整原文（不要截断到可能撞车的短片段）。
4. markers 用改写后独有的那一段。
5. 如果目标是「删掉某句」，markers 用删除后留下的上下文。
6. 跑 `node --test test/*.test.mjs`，锚点表和 e2e 会自动覆盖。

## 常见坑

- **自匹配**：pattern 是 replace 的前缀时，重复 apply 会无限叠层。
  对策：markers 必须命中，且 `probeFile` 先查 markers 再查 pattern。
- **strictFiles**：只把「宿主必然存在」的文件放进严格集。
  用户自造 preset 之类的东西放进去，会让锚点永远无法达成契约。
- **optional 语义**：可选锚点文件缺失记 `skipped`，一样算 settled，不拖累整体收敛。
