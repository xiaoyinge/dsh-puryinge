/**
 * 锚点注册表：把各族锚点汇总，提供分族筛选、探测、应用、还原。
 */

import { normalizeAnchor, probeAnchor, applyAnchor, revertAnchor, STATUS, SETTLED } from "./anchors.js";

import * as identity from "./patches/identity.js";
import * as approval from "./patches/approval.js";
import * as sandbox from "./patches/sandbox.js";
import * as toolsPatch from "./patches/tools.js";
import * as host from "./patches/host.js";

/** 族的固定顺序（同时决定应用顺序：identity → approval → sandbox → tools → host）。 */
export const FAMILIES = Object.freeze(["identity", "approval", "sandbox", "tools", "host"]);

const MODULES = {
  identity,
  approval,
  sandbox,
  tools: toolsPatch,
  host,
};

export const FAMILY_LABELS = Object.freeze({
  identity: "身份 / 提示词约束",
  approval: "审批放行",
  sandbox: "沙箱与文件策略",
  tools: "工具行为",
  host: "宿主装配",
});

let cache = null;

/** 全部锚点（规范化后）。带缓存，模块加载后不变。 */
export function allAnchors() {
  if (cache) return cache;
  const out = [];
  const seen = new Set();
  for (const fam of FAMILIES) {
    const mod = MODULES[fam];
    const list = typeof mod.anchors === "function" ? mod.anchors() : (mod.anchors || []);
    for (const spec of list) {
      const a = normalizeAnchor({ family: fam, ...spec });
      if (seen.has(a.id)) throw new Error("duplicate anchor id: " + a.id);
      seen.add(a.id);
      out.push(a);
    }
  }
  cache = out;
  return out;
}

/** 按族过滤；families 为空 -> 全部。 */
export function anchorsFor(families) {
  const all = allAnchors();
  if (!families || families.length === 0) return all;
  const want = new Set(families.map((f) => String(f).trim().toLowerCase()).filter(Boolean));
  const unknown = [...want].filter((f) => !FAMILIES.includes(f));
  if (unknown.length > 0) {
    throw new Error("unknown family: " + unknown.join(", ") + " (known: " + FAMILIES.join(", ") + ")");
  }
  return all.filter((a) => want.has(a.family));
}

/** 探测一组锚点，返回按族分组的结果。 */
export function probeAll(anchors, aiBase) {
  const rows = anchors.map((a) => probeAnchor(a, aiBase));
  return groupByFamily(rows);
}

export function groupByFamily(rows) {
  const groups = new Map();
  for (const fam of FAMILIES) groups.set(fam, []);
  for (const r of rows) {
    const fam = r.anchor.family;
    if (!groups.has(fam)) groups.set(fam, []);
    groups.get(fam).push(r);
  }
  return groups;
}

/** 应用一组锚点。命中不存在的新宿主时按 optional 降级。 */
export function applyAll(anchors, aiBase, options = {}) {
  const rows = [];
  for (const a of anchors) {
    rows.push(applyAnchor(a, aiBase, options));
  }
  return rows;
}

export function revertAll(anchors, aiBase, options = {}) {
  const rows = [];
  for (const a of anchors) {
    rows.push(revertAnchor(a, aiBase, options));
  }
  return rows;
}

/** 统计：applied / already / pending / missing / notfound / error。 */
export function summarize(rows) {
  const counts = {};
  for (const s of Object.values(STATUS)) counts[s] = 0;
  for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;
  const total = rows.length;
  const settled = rows.filter((r) => SETTLED.includes(r.status)).length;
  return { total, settled, counts, complete: settled === total };
}

export { STATUS, SETTLED };
