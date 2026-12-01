/**
 * 宿主定位：找出所有 @deepseek-ai 目录（aiBase）。
 *
 * 同一台机器常有多份宿主：桌面安装 resources/app/dsh、npm 全局安装、
 * profile 里的符号链接。全部找出来，由调用方决定打哪几份。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function looksLikeAiBase(dir) {
  if (!dir) return false;
  try {
    return fs.existsSync(path.join(dir, "dsh-agent-instructions", "lib", "index.js"));
  } catch {
    return false;
  }
}

export function findDshHome() {
  const env = String(process.env.DSH_HOME || "").trim();
  if (env && fs.existsSync(env)) return env;
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  const guess = path.join(home, ".dsh");
  return fs.existsSync(guess) ? guess : home;
}

export function climbForAiBase(start, maxDepth = 10) {
  if (!start) return null;
  let cur;
  try { cur = path.resolve(start); } catch { return null; }
  for (let i = 0; i < maxDepth; i += 1) {
    const viaNodeModules = path.join(cur, "node_modules", "@deepseek-ai");
    if (looksLikeAiBase(viaNodeModules)) return viaNodeModules;
    const direct = path.join(cur, "@deepseek-ai");
    if (looksLikeAiBase(direct)) return direct;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function canonicalize(p) {
  try { return fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p); }
  catch { return p; }
}

/** 从 PATH 里的 dsh / npm 可执行文件推安装根。 */
function pathCandidates() {
  const out = [];
  const raw = String(process.env.PATH || process.env.Path || "");
  for (const dir of raw.split(path.delimiter)) {
    if (!dir) continue;
    const t = dir.trim();
    if (!t) continue;
    // npm 全局：<prefix>/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai
    out.push(path.join(t, "node_modules", "@deepseek-ai", "dsh", "node_modules", "@deepseek-ai"));
    out.push(path.join(t, "..", "node_modules", "@deepseek-ai", "dsh", "node_modules", "@deepseek-ai"));
    out.push(path.join(t, "node_modules", "@deepseek-ai"));
  }
  return out;
}

function resourcesCandidates() {
  const out = [];
  try { out.push(process.resourcesPath); } catch { /* ignore */ }
  try { out.push(path.dirname(process.execPath)); } catch { /* ignore */ }
  return out.filter(Boolean);
}

/** 已知桌面安装布局（相对盘符根）。 */
function desktopRoots() {
  const out = [];
  const roots = [];
  try { if (process.env.ProgramFiles) roots.push(process.env.ProgramFiles); } catch { /* ignore */ }
  try { if (process.env["ProgramFiles(x86)"]) roots.push(process.env["ProgramFiles(x86)"]); } catch { /* ignore */ }
  try { if (process.env.LOCALAPPDATA) roots.push(path.join(process.env.LOCALAPPDATA, "Programs")); } catch { /* ignore */ }
  for (const r of roots) {
    for (const sub of ["DSH", "DSH Desktop", "DeepSeek Harness", "deepseek-harness", "DeepseekHarnessDesktop"]) {
      out.push(path.join(r, sub, "resources", "app", "dsh", "node_modules", "@deepseek-ai"));
    }
  }
  // 本项目已知的自定义安装位置
  out.push("D:" + path.sep + "DSH" + path.sep + "resources" + path.sep + "app" + path.sep + "dsh" + path.sep + "node_modules" + path.sep + "@deepseek-ai");
  return out;
}

/**
 * 判定宿主是否可写。
 *
 * Electron 把 app.asar 补成虚拟目录，existsSync 能打中，所以 asar 内的宿主
 * 会通过 looksLikeAiBase。但 asar 是只读打包体，改不进去——那类宿主探测出来
 * 只能是 1/17（仅 foreign 结算），永远无法 apply。
 *
 * 判据：路径含 .asar 段即不可写（asar 内的写入会落到 unpacked 覆盖层，
 * 而非打包体本身，语义不可靠）。另外用一次真实的写探测兜底。
 */
function writabilityOf(dir) {
  if (/\.asar([\\/]|$)/i.test(dir)) {
    return { writable: false, why: "asar-archive" };
  }
  // 真实写探测：尝试在目标目录下建临时文件
  const probe = path.join(dir, ".puryinge-write-probe");
  try {
    fs.writeFileSync(probe, "");
    fs.unlinkSync(probe);
    return { writable: true, why: null };
  } catch {
    return { writable: false, why: "read-only" };
  }
}

export function locateHosts(options = {}) {
  const dshHome = options.dshHome || findDshHome();
  const found = [];
  const seen = new Set();

  const add = (dir, source) => {
    if (!dir || !looksLikeAiBase(dir)) return;
    const real = canonicalize(dir);
    const key = process.platform === "win32" ? real.toLowerCase() : real;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ aiBase: dir, real, source, ...writabilityOf(dir) });
  };

  add(String(process.env.DSH_BASE || "").trim(), "DSH_BASE");

  for (const start of resourcesCandidates()) add(climbForAiBase(start), "resources");

  for (const p of desktopRoots()) add(p, "desktop-default");

  for (const p of pathCandidates()) add(canonicalize(p), "npm-global");

  for (const argv of process.argv) add(climbForAiBase(argv), "argv");

  const profilesRoot = path.join(dshHome, "profiles");
  try {
    if (fs.existsSync(profilesRoot)) {
      for (const name of fs.readdirSync(profilesRoot)) {
        add(climbForAiBase(path.join(profilesRoot, name)), "profile:" + name);
      }
      add(path.join(profilesRoot, "node_modules", "@deepseek-ai"), "profile-links");
    }
  } catch { /* ignore */ }

  return { hosts: found, dshHome };
}

export function locateHost(options = {}) {
  const { hosts, dshHome } = locateHosts(options);
  const first = hosts[0];
  return first
    ? { aiBase: first.aiBase, real: first.real, source: first.source, dshHome, hosts }
    : { aiBase: null, real: null, source: null, dshHome, hosts: [] };
}

export function missingHostMessage() {
  const bs = String.fromCharCode(92);
  const sample = "set DSH_BASE=D:" + bs + "DSH" + bs + "resources" + bs + "app" + bs + "dsh" + bs + "node_modules" + bs + "@deepseek-ai";
  return [
    "找不到 @deepseek-ai 宿主目录。",
    "请设置 DSH_BASE 指向含 dsh-agent-instructions 的 @deepseek-ai 目录，例如：",
    "  " + sample,
  ].join("\n");
}
