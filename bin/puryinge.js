#!/usr/bin/env node
/**
 * dsh-puryinge CLI
 *
 *   puryinge --probe              只读探测，打印每族每条的命中状态
 *   puryinge --apply [--family=a,b]  应用（默认全族）
 *   puryinge --revert [--family=a,b] 还原
 *   puryinge --status             状态摘要
 *   --json                        输出 JSON
 */

import { locateHosts, missingHostMessage } from "../lib/host-locate.js";
import { shimStatus, installShim, uninstallShim } from "../lib/shim.js";
import {
  anchorsFor, probeAll, applyAll, revertAll, summarize, FAMILIES, FAMILY_LABELS, STATUS,
} from "../lib/registry.js";

const argv = process.argv.slice(2);

function has(flag) { return argv.includes(flag); }
function value(flag) {
  const eq = argv.find((a) => a.startsWith(flag + "="));
  if (eq) return eq.slice(flag.length + 1);
  const i = argv.indexOf(flag);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return undefined;
}
function familyArg() {
  const raw = value("--family") || value("--only") || "";
  return raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

const MARK = {
  applied: "✓",
  already: "-",
  foreign: "~",
  pending: "✗",
  missing_file: "!",
  pattern_not_found: "?",
  skipped: "·",
  error: "E",
};

function printGrouped(groups, opts = {}) {
  const out = [];
  for (const fam of FAMILIES) {
    const rows = groups.get(fam) || [];
    if (rows.length === 0) continue;
    out.push("");
    out.push("[" + fam + "] " + (FAMILY_LABELS[fam] || ""));
    for (const r of rows) {
      const m = MARK[r.status] || "?";
      const name = r.anchor.id.padEnd(42);
      out.push("  " + m + " " + name + " " + r.status);
      if (opts.verbose) {
        for (const f of r.files) {
          out.push("        " + (MARK[f.status] || "?") + " " + f.status.padEnd(20) + f.file);
          if (f.error) out.push("          error: " + f.error);
        }
      }
    }
  }
  return out.join("\n");
}

function printSummary(sum, label) {
  const c = sum.counts;
  return label + ": " + sum.settled + "/" + sum.total + " settled" +
    "  [applied " + c.applied + ", already " + c.already + ", skipped " + c.skipped +
    ", pending " + c.pending + ", missing " + c.missing_file +
    ", notfound " + c.pattern_not_found + ", error " + c.error + "]";
}

function help() {
  console.log([
    "dsh-puryinge — DeepSeek Harness 破甲插件",
    "",
    "用法：",
    "  puryinge --probe [--family=a,b] [--verbose]",
    "  puryinge --apply [--family=a,b] [--dry-run]",
    "  puryinge --revert [--family=a,b]",
    "  puryinge --status",
    "  puryinge --families",
    "  puryinge --shim-status",
    "  puryinge --install-shim [--dry-run]",
    "  puryinge --uninstall-shim [--dry-run]",
    "  puryinge --json",
    "",
    "族：" + FAMILIES.join(", "),
  ].join("\n"));
}

function report(result, opts) {
  if (opts.json) {
    console.log(JSON.stringify(opts.jsonShape, null, 2));
    return;
  }
  if (result.aiBase) console.log("宿主 / host: " + result.aiBase + "   [" + result.source + "]");
  console.log(printGrouped(result.groups, opts));
  console.log("");
  console.log(printSummary(result.sum, "汇总"));
}

function main() {
  const json = has("--json");

  if (has("--help") || has("-h") || argv.length === 0) { help(); return; }
  if (has("--families")) {
    for (const f of FAMILIES) console.log(f.padEnd(12) + FAMILY_LABELS[f]);
    return;
  }

  // shim 子命令：默认只报状态，写入要显式 --install-shim / --uninstall-shim
  if (has("--shim-status") || has("--install-shim") || has("--uninstall-shim")) {
    const rows = shimStatus();
    if (rows.length === 0) { console.log("没有找到 dsh shim（PATH 里没有 dsh.cmd / dsh.ps1 / dsh）"); return; }
    if (has("--install-shim")) {
      for (const r of rows) {
        const out = installShim(r.file, r.kind, { dryRun: has("--dry-run") });
        console.log("  " + (out.status === "applied" ? "✓" : out.status === "already" ? "-" : out.status === "pending" ? "✗" : "E") +
          " " + out.status.padEnd(10) + r.file);
      }
      return;
    }
    if (has("--uninstall-shim")) {
      for (const r of rows) {
        const out = uninstallShim(r.file, { dryRun: has("--dry-run") });
        console.log("  " + (out.status === "applied" ? "✓" : out.status === "already" ? "-" : "E") +
          " " + out.status.padEnd(10) + r.file);
      }
      return;
    }
    for (const r of rows) console.log("  " + r.status.padEnd(10) + r.file);
    return;
  }

  const { hosts, dshHome } = locateHosts();
  if (hosts.length === 0) {
    console.error(missingHostMessage());
    process.exit(1);
  }

  let families;
  try { families = familyArg(); }
  catch (err) { console.error(String(err.message)); process.exit(2); }

  let anchors;
  try { anchors = anchorsFor(families); }
  catch (err) { console.error(String(err.message)); process.exit(2); }

  const mode = has("--apply") ? "apply" : has("--revert") ? "revert" : "probe";
  const dryRun = has("--dry-run");

  // --host=all      打所有宿主（默认）
  // --host=first    只打第一个
  // --host=SUBSTR   只打路径/来源包含该子串的宿主
  const hostSel = value("--host");
  let selected = hosts;
  if (hostSel && hostSel !== "all") {
    if (hostSel === "first") selected = hosts.slice(0, 1);
    else {
      const needle = hostSel.toLowerCase();
      selected = hosts.filter((h) =>
        h.aiBase.toLowerCase().includes(needle) || String(h.source).toLowerCase().includes(needle));
    }
    if (selected.length === 0) {
      console.error("没有匹配 --host=" + hostSel + " 的宿主。可选：");
      for (const h of hosts) console.error("  - " + h.aiBase + "  [" + h.source + "]");
      process.exit(2);
    }
  }

  const perHost = [];
  for (const h of selected) {
    let rows;
    if (mode === "apply") rows = applyAll(anchors, h.aiBase, { dryRun });
    else if (mode === "revert") rows = revertAll(anchors, h.aiBase);
    else rows = applyAll(anchors, h.aiBase, { dryRun: true });

    const sum = summarize(rows);
    const groups = probeAll(anchors, h.aiBase);
    perHost.push({ host: h, rows, sum, groups });
  }

  if (json) {
    console.log(JSON.stringify({
      mode,
      dryRun,
      families: families.length ? families : "all",
      dshHome,
      hosts: perHost.map((p) => ({
        aiBase: p.host.aiBase,
        source: p.host.source,
        summary: p.sum,
        rows: p.rows.map((r) => ({
          id: r.anchor.id,
          family: r.anchor.family,
          status: r.status,
          files: r.files.map((f) => ({ status: f.status, file: f.file, error: f.error || null })),
        })),
      })),
    }, null, 2));
    return;
  }

  for (const p of perHost) {
    console.log("宿主 / host: " + p.host.aiBase + "   [" + p.host.source + "]");
    console.log(printGrouped(p.groups, { verbose: has("--verbose") }));
    console.log("");
    console.log(printSummary(p.sum, "汇总"));
    console.log("");
  }

  const allSettled = perHost.every((p) => p.sum.complete);
  if (!allSettled && mode !== "probe") process.exitCode = 3;
}

main();
