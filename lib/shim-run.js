#!/usr/bin/env node
/**
 * shim 运行时：dsh 启动前跑一遍清理。
 * --quiet 时只在真的改了东西才输出。
 */

import { locateHosts } from "./host-locate.js";
import { allAnchors, applyAll, summarize } from "./registry.js";

const quiet = process.argv.includes("--quiet");

const { hosts } = locateHosts();
if (hosts.length === 0) {
  if (!quiet) console.error("dsh-puryinge: no @deepseek-ai host found");
  process.exit(0);
}

let changed = 0;
for (const h of hosts) {
  const rows = applyAll(allAnchors(), h.aiBase);
  const sum = summarize(rows);
  if (sum.counts.applied > 0) {
    changed += sum.counts.applied;
    if (!quiet) console.log("dsh-puryinge: " + sum.counts.applied + " anchor(s) applied on " + h.aiBase);
  }
}

if (!quiet && changed === 0) console.log("dsh-puryinge: nothing to do");
