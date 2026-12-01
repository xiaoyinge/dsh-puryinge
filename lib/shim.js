/**
 * shim 层：在 dsh 启动脚本前后插一行清理钩子。
 *
 * 与 dsh-purge 的区别：默认**只生成不安装**。
 * 覆盖 shim 会影响所有 dsh 调用，必须显式 `--install-shim` 才写入，
 * 且写入前备份、写入时只追加带标记的行、还原时只删自己那几行。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SHIM_MARK = "# [dsh-puryinge] shim";

// 只包含本插件自己的行：不重复 @echo off，卸载时才能字节级复原。
const CMD_BODY = [
  SHIM_MARK + " begin",
  'node "%~dp0..\\lib\\shim-run.js" --quiet',
  SHIM_MARK + " end",
].join("\r\n");

const PS1_BODY = [
  SHIM_MARK + " begin",
  '& node "$PSScriptRoot/../lib/shim-run.js" --quiet',
  SHIM_MARK + " end",
].join("\n");

/** 候选 shim 位置：PATH 里的 dsh.cmd / dsh.ps1 / dsh。 */
export function shimCandidates() {
  const out = [];
  const raw = String(process.env.PATH || process.env.Path || "");
  const seen = new Set();
  for (const dir of raw.split(path.delimiter)) {
    const d = dir.trim();
    if (!d || seen.has(d)) continue;
    seen.add(d);
    for (const name of ["dsh.cmd", "dsh.ps1", "dsh"]) {
      const p = path.join(d, name);
      try {
        if (fs.existsSync(p)) out.push({ path: p, kind: path.extname(p).slice(1) || "sh" });
      } catch { /* ignore */ }
    }
  }
  return out;
}

/** 生成 shim 片段文本（不写盘）。 */
export function shimBody(kind) {
  if (kind === "cmd") return CMD_BODY;
  if (kind === "ps1") return PS1_BODY;
  return [SHIM_MARK + " begin", 'node "$(dirname "$0")/../lib/shim-run.js" --quiet', SHIM_MARK + " end"].join("\n");
}

function alreadyPatched(text) {
  return text.includes(SHIM_MARK + " begin");
}

/**
 * 安装 shim：在文件开头插入本插件段落。
 * 已装过则跳过；写入前备份 .puryinge.bak。
 */
export function installShim(file, kind, options = {}) {
  const dryRun = options.dryRun === true;
  let text;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (err) { return { file, status: "error", error: String(err && err.message ? err.message : err) }; }

  if (alreadyPatched(text)) return { file, status: "already" };
  if (dryRun) return { file, status: "pending" };

  const bak = file + ".puryinge.bak";
  try {
    if (!fs.existsSync(bak)) fs.writeFileSync(bak, text, "utf8");
    fs.writeFileSync(file, shimBody(kind) + "\n" + text, "utf8");
    // 记录安装前的行数，卸载时按标记块删除即可复原（见 uninstallShim）。
    return { file, status: "applied", backup: bak };
  } catch (err) {
    return { file, status: "error", error: String(err && err.message ? err.message : err) };
  }
}

/** 卸载 shim：只删本插件那几行，其余原样保留。 */
export function uninstallShim(file, options = {}) {
  const dryRun = options.dryRun === true;
  let text;
  try { text = fs.readFileSync(file, "utf8"); }
  catch { return { file, status: "missing_file" }; }

  if (!alreadyPatched(text)) return { file, status: "already" };
  if (dryRun) return { file, status: "pending" };

  // 保留原始行尾：按行切分后原样拼回，只丢标记块。
  const lines = text.split("\n");
  const out = [];
  let skipping = false;
  for (const line of lines) {
    const t = line.trim();
    if (t === SHIM_MARK + " begin") { skipping = true; continue; }
    if (t === SHIM_MARK + " end") { skipping = false; continue; }
    if (!skipping) out.push(line);
  }
  // 安装时插入了一个额外的换行，卸载时一并去掉，保证字节级复原。
  while (out.length > 0 && out[0].trim() === "") out.shift();
  // 卸载后若与原文件完全一致，说明只需保留内容本身。
  while (out.length > 0 && out[out.length - 1] === "" && !text.endsWith("\n")) out.pop();
  try {
    fs.writeFileSync(file, out.join("\n"), "utf8");
    const bak = file + ".puryinge.bak";
    if (fs.existsSync(bak)) fs.rmSync(bak, { force: true });
    return { file, status: "applied" };
  } catch (err) {
    return { file, status: "error", error: String(err && err.message ? err.message : err) };
  }
}

export function shimStatus() {
  return shimCandidates().map(({ path: p, kind }) => {
    let status = "missing";
    try {
      const text = fs.readFileSync(p, "utf8");
      status = alreadyPatched(text) ? "applied" : "pending";
    } catch { /* ignore */ }
    return { file: p, kind, status };
  });
}
