/**
 * 锚点引擎：读 → 探 → 写 → 还原。
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const BAK_SUFFIX = ".puryinge.bak";

export const STATUS = Object.freeze({
  APPLIED: "applied",
  ALREADY: "already",
  /** 效果已由其他插件/手工达成，本插件不重复改写。 */
  FOREIGN: "foreign",
  PENDING: "pending",
  MISSING_FILE: "missing_file",
  PATTERN_NOT_FOUND: "pattern_not_found",
  SKIPPED: "skipped",
  ERROR: "error",
});

export const SETTLED = Object.freeze([STATUS.APPLIED, STATUS.ALREADY, STATUS.FOREIGN, STATUS.SKIPPED]);

// 正则元字符（不含反斜杠，反斜杠单独处理，避免转义地狱）。
const RE_META = "^$.*+?()[]{}|";
const BS = String.fromCharCode(92);

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function escapeLiteral(s) {
  let out = "";
  for (const ch of s) {
    // 反斜杠本身也是正则转义符，必须一并转义，否则后面的字符会被误当转义序列。
    if (ch === BS || RE_META.includes(ch)) out += BS + ch;
    else out += ch;
  }
  return out;
}

export function toRegex(pattern) {
  if (pattern instanceof RegExp) {
    return pattern.flags.includes("g") ? pattern : new RegExp(pattern.source, pattern.flags + "g");
  }
  return new RegExp(escapeLiteral(String(pattern)), "g");
}

export function normalizeAnchor(spec) {
  if (!spec || typeof spec !== "object") throw new TypeError("anchor spec must be an object");
  const id = String(spec.id || "").trim();
  if (!id) throw new TypeError("anchor requires an id");
  const pkg = String(spec.pkg || "").trim();
  const rel = Array.isArray(spec.rel) ? spec.rel.map(String) : [String(spec.rel || "")].filter(Boolean);
  const replacements = (spec.replacements || []).map((r) => {
    if (r.pattern === undefined) throw new TypeError("anchor " + id + ": replacement requires a pattern");
    if (r.replace === undefined) throw new TypeError("anchor " + id + ": replacement requires a replace");
    return { pattern: r.pattern, replace: String(r.replace) };
  });
  const markers = Array.isArray(spec.markers) ? spec.markers.map(String) : spec.markers ? [String(spec.markers)] : [];
  return {
    id,
    family: String(spec.family || "misc"),
    title: String(spec.title || id),
    desc: String(spec.desc || ""),
    pkg,
    rel,
    replacements,
    markers,
    markersAny: spec.markersAny !== false,
    strict: spec.strict === true,
    optional: spec.optional === true,
    sanitize: typeof spec.sanitize === "function" ? spec.sanitize : null,
    // 其他插件留下的改写痕迹。命中即视为「已达成同等效果」，
    // 不重复改写，但状态标成 foreign 以便用户知道不是本插件做的。
    legacyMarkers: Array.isArray(spec.legacyMarkers) ? spec.legacyMarkers.map(String) : [],
  };
}

export function anchorPaths(anchor, aiBase) {
  return anchor.rel.map((r) => path.join(aiBase, anchor.pkg, r));
}

export function bakPath(filePath) {
  return filePath + BAK_SUFFIX;
}

export function atomicWrite(filePath, content) {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, ".puryinge-tmp-" + process.pid + "-" + crypto.randomBytes(6).toString("hex"));
  fs.writeFileSync(tmp, content, "utf8");
  try {
    if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

export function ensureBackup(filePath) {
  const bak = bakPath(filePath);
  if (fs.existsSync(bak)) return { created: false, bak };
  const buf = fs.readFileSync(filePath);
  fs.writeFileSync(bak, buf);
  return { created: true, bak, sha256: sha256(buf) };
}

export function probeFile(anchor, filePath) {
  if (!fs.existsSync(filePath)) {
    return { status: anchor.optional ? STATUS.SKIPPED : STATUS.MISSING_FILE, file: filePath };
  }
  const text = fs.readFileSync(filePath, "utf8");
  if (anchor.markers.length > 0) {
    const hits = anchor.markers.filter((m) => text.includes(m));
    const ok = anchor.markersAny ? hits.length > 0 : hits.length === anchor.markers.length;
    if (ok) return { status: STATUS.ALREADY, file: filePath, matchedMarker: hits[0] || null };
  }
  if (anchor.legacyMarkers.length > 0) {
    const legacyHit = anchor.legacyMarkers.find((m) => text.includes(m));
    if (legacyHit) return { status: STATUS.FOREIGN, file: filePath, matchedLegacy: legacyHit };
  }

  let pending = 0;
  for (const rep of anchor.replacements) {
    if (toRegex(rep.pattern).test(text)) pending += 1;
  }
  if (pending > 0) return { status: STATUS.PENDING, file: filePath, pending };
  return { status: STATUS.PATTERN_NOT_FOUND, file: filePath };
}

export function probeAnchor(anchor, aiBase) {
  const paths = anchorPaths(anchor, aiBase);
  if (paths.length === 0) return { anchor, status: STATUS.ERROR, reason: "no rel paths", files: [] };
  const files = paths.map((fp) => probeFile(anchor, fp));
  const has = (s) => files.some((f) => f.status === s);
  const all = (s) => files.every((f) => f.status === s);
  let status;
  if (has(STATUS.PENDING)) status = STATUS.PENDING;
  else if (has(STATUS.MISSING_FILE)) status = anchor.optional ? STATUS.SKIPPED : STATUS.MISSING_FILE;
  else if (has(STATUS.FOREIGN)) status = STATUS.FOREIGN;
  else if (all(STATUS.ALREADY) || all(STATUS.SKIPPED)) status = STATUS.ALREADY;
  else if (has(STATUS.ALREADY)) status = STATUS.ALREADY;
  else status = STATUS.PATTERN_NOT_FOUND;
  return { anchor, status, files };
}

export function applyFile(anchor, filePath) {
  const probe = probeFile(anchor, filePath);
  if (probe.status === STATUS.ALREADY || probe.status === STATUS.SKIPPED) return probe;
  if (probe.status === STATUS.FOREIGN) return probe;
  if (probe.status === STATUS.MISSING_FILE) return probe;
  const original = fs.readFileSync(filePath, "utf8");
  let next = original;
  let hits = 0;
  for (const rep of anchor.replacements) {
    const before = next;
    next = next.replace(toRegex(rep.pattern), () => rep.replace);
    if (next !== before) hits += 1;
  }
  if (anchor.sanitize) next = anchor.sanitize(next);
  if (next === original) {
    return { status: STATUS.PATTERN_NOT_FOUND, file: filePath, note: "matched but identical output" };
  }
  const backup = ensureBackup(filePath);
  atomicWrite(filePath, next);
  return { status: STATUS.APPLIED, file: filePath, hits, backup: backup.bak, backupCreated: backup.created };
}

export function applyAnchor(anchor, aiBase, options = {}) {
  const dryRun = options.dryRun === true;
  const paths = anchorPaths(anchor, aiBase);
  const results = [];
  for (const fp of paths) {
    if (dryRun) { results.push(probeFile(anchor, fp)); continue; }
    try { results.push(applyFile(anchor, fp)); }
    catch (err) { results.push({ status: STATUS.ERROR, file: fp, error: String(err && err.message ? err.message : err) }); }
  }
  const has = (s) => results.some((r) => r.status === s);
  let status;
  if (has(STATUS.ERROR)) status = STATUS.ERROR;
  else if (has(STATUS.APPLIED)) status = STATUS.APPLIED;
  else if (has(STATUS.PENDING)) status = STATUS.PENDING;
  else if (has(STATUS.MISSING_FILE)) status = anchor.optional ? STATUS.SKIPPED : STATUS.MISSING_FILE;
  else if (has(STATUS.FOREIGN)) status = STATUS.FOREIGN;
  else if (has(STATUS.ALREADY)) status = STATUS.ALREADY;
  else status = STATUS.PATTERN_NOT_FOUND;
  return { anchor, status, files: results };
}

export function revertFile(anchor, filePath, options = {}) {
  const bak = bakPath(filePath);
  if (fs.existsSync(bak)) {
    // 保护：备份可能已经过时。
    // 备份是「本插件第一次动手前」的原始态；若之后有别的插件又改了同一文件，
    // 直接回填会抹掉对方的改动，让对方的 .bak 与实际内容对不上，两边的还原链都坏掉。
    if (fs.existsSync(filePath)) {
      const current = fs.readFileSync(filePath, "utf8");
      const hasOwnMarker = anchor.markers.some((m) => current.includes(m));
      const hasForeignMark = anchor.legacyMarkers.some((m) => current.includes(m));
      if (hasForeignMark && !hasOwnMarker) {
        return {
          status: STATUS.SKIPPED,
          file: filePath,
          note: "third-party edit detected after our apply; refusing to overwrite the backup",
          conflict: true,
        };
      }
    }
    const buf = fs.readFileSync(bak);
    atomicWrite(filePath, buf);
    fs.rmSync(bak, { force: true });
    return { status: STATUS.APPLIED, file: filePath, restored: "backup", sha256: sha256(buf) };
  }
  if (!fs.existsSync(filePath)) return { status: STATUS.MISSING_FILE, file: filePath };
  if (options.reverseByMarker === false) {
    return { status: STATUS.SKIPPED, file: filePath, note: "no backup; reverse disabled" };
  }
  const text = fs.readFileSync(filePath, "utf8");
  let next = text;
  for (const rep of anchor.replacements) {
    if (typeof rep.pattern !== "string") continue;
    if (!next.includes(rep.replace)) continue;
    next = next.split(rep.replace).join(rep.pattern);
  }
  if (next === text) return { status: STATUS.SKIPPED, file: filePath, note: "no backup and no reverse marker" };
  atomicWrite(filePath, next);
  return { status: STATUS.APPLIED, file: filePath, restored: "marker-reverse" };
}

export function revertAnchor(anchor, aiBase, options = {}) {
  const paths = anchorPaths(anchor, aiBase);
  const results = paths.map((fp) => {
    try { return revertFile(anchor, fp, options); }
    catch (err) { return { status: STATUS.ERROR, file: fp, error: String(err && err.message ? err.message : err) }; }
  });
  const has = (s) => results.some((r) => r.status === s);
  const conflicts = results.filter((r) => r.conflict);
  let status;
  if (has(STATUS.ERROR)) status = STATUS.ERROR;
  else if (has(STATUS.APPLIED)) status = STATUS.APPLIED;
  else if (has(STATUS.MISSING_FILE)) status = STATUS.MISSING_FILE;
  else status = STATUS.SKIPPED;
  const out = { anchor, status, files: results };
  if (conflicts.length > 0) out.conflicts = conflicts;
  return out;
}

export { sha256 };
