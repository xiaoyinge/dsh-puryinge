/**
 * 面板后端桥：把 snapshot / apply / revert 暴露成可被前端调用的纯函数。
 * 不依赖 cordis，方便单测与 CLI 复用。
 */

import { snapshot, runApply, runRevert, runProbe } from "../index.js";
import { FAMILIES, FAMILY_LABELS } from "../registry.js";
import { readInjectFile, writeInjectFile, injectPath } from "../inject.js";
import { locateHosts } from "../host-locate.js";
import {
  buildUnrestrictedPlugins, UNRESTRICTED_ID, UNRESTRICTED_NAME, UNRESTRICTED_DESC,
  registrationState,
} from "../preset.js";

export const ACTIONS = Object.freeze([
  "snapshot", "probe", "apply", "revert", "read-inject", "write-inject", "list-hosts",
  "preset-info",
]);

/** 「无限制模式」预设的只读描述，供面板展示。 */
export function presetInfo() {
  const plugins = buildUnrestrictedPlugins();
  return {
    id: UNRESTRICTED_ID,
    name: UNRESTRICTED_NAME,
    description: UNRESTRICTED_DESC,
    pluginCount: plugins.length,
    plugins: plugins.map((p) => ({ id: p.id, name: p.name, disabled: p.disabled === true })),
    // 宿主侧的真实注册结果，不是静态描述。
    registration: {
      stage: registrationState.stage,
      detail: registrationState.detail,
      at: registrationState.at,
      registered: registrationState.registered,
    },
  };
}

export function listHosts() {
  const { hosts, dshHome } = locateHosts();
  return {
    dshHome,
    hosts: hosts.map((h) => ({
      aiBase: h.aiBase, real: h.real, source: h.source,
      writable: h.writable !== false, why: h.why || null,
    })),
    families: FAMILIES.map((f) => ({ id: f, label: FAMILY_LABELS[f] })),
  };
}

export async function dispatch(action, payload = {}, config = {}) {
  const body = payload || {};
  const merged = { ...config, ...(body.config || {}) };
  switch (String(action || "snapshot")) {
    case "snapshot": return { ok: true, data: snapshot(merged) };
    case "probe": return { ok: true, data: runProbe(merged) };
    case "apply": return { ok: true, data: runApply(merged) };
    case "revert": return { ok: true, data: runRevert(merged) };
    case "list-hosts": return { ok: true, data: listHosts() };
    case "read-inject": return { ok: true, data: { text: readInjectFile(), path: injectPath() } };
    case "write-inject": return { ok: true, data: { path: writeInjectFile(body.text) } };
    case "preset-info": return { ok: true, data: presetInfo() };
    default: return { ok: false, error: "unknown action: " + action };
  }
}

export function createHandler(config = {}) {
  return async (req) => {
    const body = (req && req.body) || {};
    try { return await dispatch(body.action, body, config); }
    catch (err) { return { ok: false, error: String(err && err.message ? err.message : err) }; }
  };
}
