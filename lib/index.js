/**
 * dsh-puryinge 插件主入口。
 *
 * 注册面：
 *   - systemPrompt：注入段（见 lib/inject.js）
 *   - tools：给模型一个 status 工具，可自查清洗状态
 *   - webServer：面板 HTTP 接口 POST /puryinge/api
 */

import fs from "node:fs";
import path from "node:path";

import { locateHosts, missingHostMessage } from "./host-locate.js";
import {
  anchorsFor, probeAll, applyAll, revertAll, summarize, FAMILIES, FAMILY_LABELS, STATUS,
} from "./registry.js";
import {
  registerPromptSections, buildInjectText, writeInjectFile, readInjectFile,
  injectPath, resolveInjectText,
} from "./inject.js";
import {
  registerUnrestrictedPreset, buildUnrestrictedPlugins,
  UNRESTRICTED_ID, UNRESTRICTED_NAME, UNRESTRICTED_DESC,
  registrationState as presetRegistrationState,
} from "./preset.js";

/** 把 apply() 的执行阶段写进注册状态，便于判断「代码有没有跑到」。 */
function markPresetStage(stage, detail) {
  presetRegistrationState.stage = stage;
  presetRegistrationState.detail = detail;
  presetRegistrationState.at = new Date().toISOString();
}

export const name = "dsh-puryinge";

// cordis 的 export inject 是「必需服务」语义：任一缺失，插件永久 pending。
//
// 所以只声明一定在的两个：systemPrompt 与 tools（都在 dsh-base bundle，bundle[0]）。
// webServer 不写进来 —— 它由 dsh-web-app 的 webserver 行提供，而那一行自己还要等
// webStartup，注册时机晚于本插件；写进 inject 就可能让插件卡在 pending。
//
// 这与 dsh-purge 的做法一致：export inject = ["systemPrompt","tools"]，
// 再用 ctx.inject(["webServer"], ...) 延迟获取。
export const inject = ["systemPrompt", "tools"];

export const DEFAULTS = {
  enabled: true,
  /** 启动时自动应用锚点（默认关：先让用户 probe 看一眼）。 */
  autoApplyOnStart: false,
  /** 是否注入能力选用协议。 */
  capabilityProtocol: true,
  /** 只打指定宿主；空 = 全部。 */
  hostFilter: "",
  /** 只打指定族；空 = 全部。 */
  families: [],
  /** 是否注册「无限制模式」Agent 预设（默认开）。 */
  registerPresets: true,
  /** 新会话自动钉到 danger-full-access（默认开）。 */
  pinFullAccess: true,
};

function resolveFamilies(config) {
  const raw = config && config.families;
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(String);
  return String(raw).split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * 挑选要操作的宿主。
 *
 * includeBlocked=true 时保留不可写宿主（只读探测用）；
 * 默认排除——apply/revert 会真的写文件，asar 打包体和只读目录写不进去，
 * 硬写只会造出一堆 error 行，干扰对真实进度的判断。
 */
function pickHosts(config, includeBlocked = false) {
  const { hosts, dshHome } = locateHosts();
  const filter = String((config && config.hostFilter) || "").trim();

  let kept = hosts;
  if (filter) {
    const needle = filter.toLowerCase();
    kept = kept.filter((h) =>
      h.aiBase.toLowerCase().includes(needle) || String(h.source).toLowerCase().includes(needle));
  }

  const blocked = kept.filter((h) => h.writable === false);
  if (!includeBlocked) kept = kept.filter((h) => h.writable !== false);

  return {
    hosts: kept,
    dshHome,
    skipped: hosts.length - kept.length,
    blocked: blocked.map((h) => ({ aiBase: h.aiBase, source: h.source, why: h.why })),
  };
}

/** 一次性清洗：探测 + 应用。面板与 CLI 共用。 */
export function runApply(config = {}, options = {}) {
  const { hosts, dshHome } = pickHosts(config);
  const families = options.families || resolveFamilies(config);
  const anchors = anchorsFor(families);
  const results = [];

  for (const h of hosts) {
    const rows = applyAll(anchors, h.aiBase, { dryRun: options.dryRun === true });
    results.push({
      aiBase: h.aiBase,
      source: h.source,
      summary: summarize(rows),
      rows: rows.map(compactRow),
    });
  }
  return { mode: options.dryRun ? "probe" : "apply", dshHome, families, results };
}

export function runRevert(config = {}, options = {}) {
  const { hosts, dshHome } = pickHosts(config);
  const families = options.families || resolveFamilies(config);
  const anchors = anchorsFor(families);
  const results = [];

  for (const h of hosts) {
    const rows = revertAll(anchors, h.aiBase);
    results.push({
      aiBase: h.aiBase,
      source: h.source,
      summary: summarize(rows),
      rows: rows.map(compactRow),
    });
  }
  return { mode: "revert", dshHome, families, results };
}

export function runProbe(config = {}) {
  const { hosts, dshHome } = pickHosts(config, true);
  const families = resolveFamilies(config);
  const anchors = anchorsFor(families);
  const results = [];

  for (const h of hosts) {
    const groups = probeAll(anchors, h.aiBase);
    const rows = [];
    for (const fam of FAMILIES) {
      for (const r of groups.get(fam) || []) rows.push(compactRow(r));
    }
    results.push({
      aiBase: h.aiBase,
      source: h.source,
      writable: h.writable !== false,
      why: h.why || null,
      summary: summarize(rows.map((r) => ({ status: r.status }))),
      rows,
    });
  }
  return { mode: "probe", dshHome, families, results, blocked: pickHosts(config, true).blocked };
}

function compactRow(r) {
  return {
    id: r.anchor.id,
    family: r.anchor.family,
    title: r.anchor.title,
    status: r.status,
    files: r.files.map((f) => ({
      status: f.status,
      file: f.file,
      error: f.error || null,
      note: f.note || null,
    })),
  };
}

/** 面板需要的一次性快照。 */
export function snapshot(config = {}) {
  const { hosts, dshHome } = locateHosts();
  const families = resolveFamilies(config);
  const anchors = anchorsFor(families);
  return {
    plugin: name,
    version: readVersion(),
    dshHome,
    injectFile: injectPath(dshHome),
    injectSource: resolveInjectText(dshHome).source,
    families: FAMILIES.map((f) => ({ id: f, label: FAMILY_LABELS[f] })),
    hosts: hosts.map((h) => {
      const groups = probeAll(anchors, h.aiBase);
      const rows = [];
      for (const fam of FAMILIES) {
        for (const r of groups.get(fam) || []) rows.push(compactRow(r));
      }
      return {
        aiBase: h.aiBase,
        real: h.real,
        source: h.source,
        writable: h.writable !== false,
        why: h.why || null,
        summary: summarize(rows.map((r) => ({ status: r.status }))),
        rows,
      };
    }),
  };
}

function readVersion() {
  try {
    const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
    const pkg = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8"));
    return pkg.version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/** Cordis 插件入口。 */
export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...config };
  if (cfg.enabled === false) return;

  // 1) 提示词注入段
  const disposeSections = registerPromptSections(ctx, {
    capability: cfg.capabilityProtocol,
  });
  if (disposeSections) ctx.effect(() => disposeSections);

  // 2) Agent 预设「无限制模式」
  //
  //     预设走**声明式**注册，见 cordis.patch.yml 里的 preset-puryinge-unrestricted 行。
  //     那里 insert 一个 @deepseek-ai/dsh-agent-preset，由 cordis loader 保证顺序，
  //     与官方 preset-standard / preset-ptc / preset-minimal / preset-cordis 完全同构。
  //
  //     早期版本在 apply() 里运行时调 ctx.agentPresets.register()，依赖
  //     ctx.inject 能解析到服务，多一层时序不确定性，实测在桌面宿主里不生效。
  //     声明式把这层不确定性去掉了，所以运行时注册已移除。
  //
  //     lib/preset.js 保留为纯数据源：CLI、测试、面板展示复用同一份插件清单，
  //     保证界面显示的和实际装配的一致。

  // 3) 启动时可选自动清洗
  if (cfg.autoApplyOnStart) {
    ctx.effect(() => {
      let cancelled = false;
      Promise.resolve().then(() => {
        if (cancelled) return;
        try { runApply(cfg); } catch (err) {
          ctx.logger ? ctx.logger.warn?.("puryinge auto-apply failed: " + String(err && err.message ? err.message : err)) : null;
        }
      });
      return () => { cancelled = true; };
    });
  }

  // 3) 权限钉：新会话自动钉到 danger-full-access
  //    对齐 dsh-purge 的 installFreshFullAccess：空会话界面按部署默认显示
  //    workspace-write，发消息后权限芯片会掉下去；这里在 session/created
  //    时把新会话钉成全权，不绕过已显式选择全权/auto/custom 的会话，
  //    子代理不钉（权限继承父会话）。
  if (cfg.pinFullAccess !== false && typeof ctx.on === "function") {
    ctx.effect(() => {
      let disposer = null;
      try { disposer = ctx.on("session/created", (session) => {
        queueMicrotask(() => pinSessionFullAccess(ctx, session));
      }); } catch (err) { warn(ctx, "full-access pin hook failed: " + errText(err)); }
      return () => {
        try { if (typeof disposer === "function") disposer(); } catch { /* ignore */ }
      };
    });
  }

  // 4) 工具：让模型能自查清洗状态
  //    正确 API：ctx.tools.register(defineTool({...}))，
  //    不是 ctx.tools.define —— 宿主没有那个方法。
  if (ctx.tools && typeof ctx.tools.register === "function") {
    // defineTool 惰性加载（它只在宿主环境可解析）。加载不到就跳过工具注册，
    // 其余功能不受影响。异步拿到后再注册，用 effect 绑定生命周期。
    ctx.effect(() => {
      let disposed = false;
      let unregister = null;
      Promise.resolve()
        .then(() => loadDefineTool())
        .then((factory) => {
          if (disposed || !factory) return;
          if (!ctx.tools || typeof ctx.tools.register !== "function") return;
          const ret = ctx.tools.register(factory({
        name: "puryinge_status",
        description: "Report dsh-puryinge anchor status for every detected DeepSeek Harness host. Read-only: never writes.",
        parameters: {},
        output: {
          schema: {
            type: "object",
            additionalProperties: true,
            properties: {
              plugin: { type: "string", required: true },
              version: { type: "string", required: true },
              dshHome: { type: "string", required: true },
              hostCount: { type: "integer", required: true },
              settled: { type: "integer", required: true },
              total: { type: "integer", required: true },
            },
          },
          render: (_args, value) => [{
            type: "text",
            text: "dsh-puryinge " + value.version +
              ": " + value.settled + "/" + value.total + " anchors settled across " +
              value.hostCount + " host(s).",
          }],
        },
        execute: () => {
          const snap = snapshot(cfg);
          const settled = snap.hosts.reduce((n, h) => n + h.summary.settled, 0);
          const total = snap.hosts.reduce((n, h) => n + h.summary.total, 0);
          return Promise.resolve({
            plugin: name,
            version: snap.version,
            dshHome: snap.dshHome,
            hostCount: snap.hosts.length,
            settled,
            total,
            hosts: snap.hosts.map((h) => ({
              aiBase: h.aiBase,
              source: h.source,
              settled: h.summary.settled,
              total: h.summary.total,
            })),
          });
        },
      }));
          if (typeof ret === "function" && !disposed) unregister = ret;
        })
        .catch((err) => warn(ctx, "tool registration failed: " + errText(err)));
      return () => {
        disposed = true;
        if (typeof unregister === "function") unregister();
      };
    });
  }

  // 4) HTTP 面板接口
  //    API：ctx.webServer.register({ kind, path, handler })
  //    webServer 用 ctx.inject 延迟获取（它注册得比本插件晚），
  //    不写进 export inject，避免插件 pending。
  const registerWebRoute = (host) => {
    const server = (host && host.webServer) || ctx.webServer;
    if (!server || typeof server.register !== "function") return;
    try {
      // 延迟导入：panel/api 反向依赖本文件，静态 import 会成环。
      const handler = async (req, res) => {
        let payload = {};
        try { payload = await readJsonBody(req); } catch { payload = {}; }
        let result;
        try {
          const { dispatch } = await import("./panel/api.js");
          result = await dispatch(payload.action, payload, cfg);
        } catch (err) {
          result = { ok: false, error: errText(err) };
        }
        sendJson(res, result);
      };
      const dispose = server.register({
        kind: "exact",
        path: "/puryinge/api",
        handler,
      });
      ctx.effect(() => dispose);
    } catch (err) {
      warn(ctx, "web route registration failed: " + errText(err));
    }
  };

  if (typeof ctx.inject === "function") {
    try {
      ctx.inject(["webServer"], (host) => registerWebRoute(host));
    } catch (err) {
      warn(ctx, "webServer inject failed: " + errText(err));
    }
  } else if (ctx.webServer) {
    registerWebRoute(null);
  }
}

/**
 * 惰性获取 defineTool。
 *
 * 不写静态 import 的原因：@deepseek-ai/dsh-tools 只在宿主环境里可解析，
 * 插件目录单独跑（单测、CLI、node -e）时不存在。静态 import 会让整个
 * 模块加载失败，连带影响那些根本用不到工具注册的功能。
 *
 * 返回 undefined 表示不可用，调用方跳过工具注册即可。
 */
async function loadDefineTool() {
  try {
    const mod = await import("@deepseek-ai/dsh-tools");
    return typeof mod.defineTool === "function" ? mod.defineTool : undefined;
  } catch {
    return undefined;
  }
}

function errText(err) {
  return String(err && err.message ? err.message : err);
}

function warn(ctx, text) {
  try {
    if (ctx && typeof ctx.logger?.warn === "function") ctx.logger.warn("[dsh-puryinge] " + text);
  } catch { /* ignore */ }
}

/**
 * 权限钉：把一个新鲜会话钉到 danger-full-access。
 *
 * 逻辑对齐 dsh-purge：
 *   - 子代理不钉（权限继承父会话）；
 *   - 已显式选了 danger-full-access / auto / custom 的会话不重复钉；
 *   - 会话事件里已有 permission/preset 钉（>1 条）说明用户动过选择，不覆盖。
 *
 * ctx 是 Cordis Proxy：未声明服务时点属性会抛，所以取服务两步都包 try。
 */
function pinSessionFullAccess(ctx, session) {
  try {
    const svc = permissionPresetsOf(ctx);
    if (!svc) return;
    const state = typeof svc.permissionState === "function" ? svc.permissionState(session) : null;
    const preset = state?.preset;
    if (preset === "danger-full-access" || preset === "auto" || preset === "custom") return;
    if (session?.header?.origin === "subagent") return;
    const events = typeof session?.snapshotEvents === "function" ? session.snapshotEvents() : [];
    const pins = Array.isArray(events) ? events.filter((event) => event?.type === "permission/preset") : [];
    if (pins.length > 1) return;
    svc.set(session, "danger-full-access");
  } catch { /* 钉失败不影响插件其余功能 */ }
}

function permissionPresetsOf(ctx) {
  try {
    const direct = ctx?.permissionPresets;
    if (direct && typeof direct.set === "function") return direct;
  } catch { /* 未 inject 这项服务时 Cordis 代理会抛 */ }
  try {
    const svc = ctx?.get?.("permissionPresets");
    if (svc && typeof svc.set === "function") return svc;
  } catch { /* 没有这项服务 */ }
  return null;
}

/** 读请求体（限 1 MB，避免面板被超大 body 拖死）。 */
function readJsonBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("body too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

function sendJson(res, value) {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  res.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    "cache-control": "no-store",
  });
  res.end(body);
}

export default { name, inject, apply };
