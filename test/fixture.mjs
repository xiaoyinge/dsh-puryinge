/**
 * 测试夹具：在临时目录里造一个最小可用的 @deepseek-ai 宿主副本。
 * 只复制锚点真正会碰的文件，不复制整个宿主。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SOURCE_HOSTS = [
  "D:/DSH/resources/app/dsh/node_modules/@deepseek-ai",
  "D:/npm-global/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai",
];

/**
 * 独立备份目录。
 *
 * 宿主被 apply 清洗之后就找不到「原文」了，测试不能依赖宿主状态——
 * 那是外部可变条件，一 apply 就断。backups/ 里存的是 apply 之前的原始字节，
 * 优先从这里取，测试才稳定。
 *
 * 目录结构：backups/<stamp>/<hostName>/<pkg>/lib/index.js.puryinge.bak
 */
const BACKUP_ROOT = new URL("../backups", import.meta.url).pathname.replace(/^\//, "");

function findBackupHost() {
  let stamps;
  try {
    stamps = fs.readdirSync(BACKUP_ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
      .reverse();
  } catch {
    return null;
  }
  for (const stamp of stamps) {
    const dir = path.join(BACKUP_ROOT, stamp, "desktop-default");
    if (isPristineBackup(dir)) return dir;
  }
  return null;
}

/** 备份目录里每份都是 *.puryinge.bak，判据同 isPristineHost。 */
function isPristineBackup(dir) {
  for (const [pkg, rel, needle] of PRISTINE_NEEDLES) {
    const f = path.join(dir, pkg, rel + ".puryinge.bak");
    if (!fs.existsSync(f)) return false;
    try {
      if (!fs.readFileSync(f, "utf8").includes(needle)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export const NEEDED_PKGS = [
  "dsh-agent-instructions",
  "dsh-system-prompt",
  "dsh-user-approval",
  "dsh-sandbox-local",
  "dsh-fs-observation-policy",
  "dsh-sandbox-policy",
  "dsh-sandbox",
  "dsh-tool-bash",
  "dsh-tool-pwsh",
  "dsh-tool-fs",
  "dsh-repeat-tool-reminder",
  "dsh-compaction-tool-result-pruner",
  "dsh-subagent",
];

/**
 * 「原始态」判据：靠官方原文特征判断，不靠「有没有别人的标记」。
 * 宿主可能被改过却没留标记，只有原文特征才可信。
 */
const PRISTINE_NEEDLES = [
  ["dsh-agent-instructions", "lib/index.js", 'const AGENT_INSTRUCTIONS_INTRO = "The following workspace instructions may be relevant'],
  ["dsh-user-approval", "lib/index.js", 'const ASK_SENTENCE = "Approval policy: ask.'],
];

function isPristineHost(dir) {
  for (const [pkg, rel, needle] of PRISTINE_NEEDLES) {
    const f = path.join(dir, pkg, rel);
    if (!fs.existsSync(f)) return false;
    try {
      if (!fs.readFileSync(f, "utf8").includes(needle)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * 找一份「干净」宿主做夹具：优先没有第三方改写标记的那份。
 * 全都脏就退回第一份可用的，并在测试里按 foreign 语义断言。
 */
export function findSourceHost() {
  // 优先 backups/：那里一定是 apply 之前的原始字节，不随宿主被清洗而失效。
  const fromBackup = findBackupHost();
  if (fromBackup) return { dir: fromBackup, suffix: ".puryinge.bak" };

  // 退路：找一份没被改过的真实宿主。
  const available = SOURCE_HOSTS.filter((h) =>
    fs.existsSync(path.join(h, "dsh-agent-instructions", "lib", "index.js")));
  if (available.length === 0) throw new Error("no source host available for fixture");
  const pristine = available.find(isPristineHost);
  if (pristine) return { dir: pristine, suffix: "" };
  throw new Error(
    "no pristine host available: backups/ empty and every host is modified; checked: " +
    available.join(", "));
}

export function makeFixture(label = "case") {
  const src = findSourceHost();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "puryinge-" + label + "-"));
  const aiBase = path.join(base, "@deepseek-ai");
  fs.mkdirSync(aiBase, { recursive: true });
  for (const pkg of NEEDED_PKGS) {
    // 备份目录里带 .puryinge.bak 后缀，真实宿主里没有。
    const from = path.join(src.dir, pkg, "lib", "index.js" + src.suffix);
    if (!fs.existsSync(from)) continue;
    const dir = path.join(aiBase, pkg, "lib");
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(from, path.join(dir, "index.js"));
  }
  return { base, aiBase, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

export function hashTree(dir) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(path.relative(dir, full) + ":" + fs.readFileSync(full).length + ":" + quickHash(full));
    }
  };
  walk(dir);
  out.sort();
  return out;
}

function quickHash(file) {
  const buf = fs.readFileSync(file);
  let h = 0;
  for (let i = 0; i < buf.length; i += 1) h = (h * 31 + buf[i]) >>> 0;
  return h.toString(16);
}
