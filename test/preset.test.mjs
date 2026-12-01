import { test } from "node:test";
import assert from "node:assert/strict";

import fs from "node:fs";
import path from "node:path";

import {
  apply, inject as exportedInject,
} from "../lib/index.js";
import {
  registerOn, registerUnrestrictedPreset, buildUnrestrictedPlugins,
  UNRESTRICTED_ID, UNRESTRICTED_NAME,
} from "../lib/preset.js";

/**
 * 这一组测试覆盖预设的两条真实事故：
 *
 * 事故一（已修）：在 apply() 里运行时调 ctx.agentPresets.register()。
 *   cordis 的 ctx 是代理，服务没声明就解析成 undefined，注册被静默跳过。
 *   mock ctx 自带服务，测试全绿，宿主里却不生效。
 *
 * 事故二（当前架构）：改用**声明式**——在 cordis.patch.yml 里 insert 一个
 *   @deepseek-ai/dsh-agent-preset 行，与官方 preset-standard 完全同构，
 *   由 cordis loader 保证顺序，不再依赖运行时服务解析。
 *
 * 所以这里的契约变成：
 *   1. patch 文件里必须有那条 insert 行，且 config 结构合法
 *   2. patch 行装配的插件，与 buildUnrestrictedPlugins() 保持一致
 *   3. apply() 不再做运行时注册（避免重复注册）
 */

/** 造一个「什么都没挂」的 cordis ctx，只记录它收到了什么。 */
function bareCtx(extra = {}) {
  const calls = { inject: [], effect: 0, warn: [] };
  const ctx = {
    // 注意：这里刻意不提供 agentPresets / tools / webServer / systemPrompt
    effect(fn) { calls.effect += 1; return fn(); },
    inject(services, cb) { calls.inject.push(services); void cb; },
    logger: { warn: (m) => calls.warn.push(String(m)) },
    ...extra,
  };
  return { ctx, calls };
}

/** 读本包根目录的 cordis.patch.yml 原始文本。 */
function readPatch() {
  const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  return fs.readFileSync(path.join(here, "..", "cordis.patch.yml"), "utf8");
}

test("apply() does not register the preset at runtime (declarative only)", async () => {
  // 声明式之后，apply() 不应再触碰 agentPresets；否则会与 patch 行重复注册。
  let touched = false;
  const { ctx, calls } = bareCtx({
    agentPresets: {
      register: async () => { touched = true; return async () => {}; },
    },
  });

  apply(ctx, {});
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(touched, false, "apply() must not call agentPresets.register()");
  assert.equal(
    calls.inject.filter((s) => s.includes("agentPresets")).length, 0,
    "apply() must not request agentPresets through ctx.inject",
  );
});

test("cordis.patch.yml declares the preset through @deepseek-ai/dsh-agent-preset", () => {
  const text = readPatch();

  // 预设必须以官方插件行的形式出现，而不是运行时 API 调用
  assert.ok(
    text.includes("@deepseek-ai/dsh-agent-preset"),
    "patch must insert @deepseek-ai/dsh-agent-preset",
  );
  assert.ok(
    text.includes("preset-puryinge-unrestricted"),
    "patch must carry a stable row id",
  );
  assert.ok(
    text.includes("puryinge-unrestricted"),
    "patch must declare the preset id",
  );
  assert.ok(
    text.includes("无限制模式"),
    "patch must declare the display name",
  );
});

test("the patch row keeps the plugin list in step with buildUnrestrictedPlugins()", () => {
  const text = readPatch();
  const declared = buildUnrestrictedPlugins();

  // 面板展示用的是 buildUnrestrictedPlugins()；如果 patch 行漏了某个插件，
  // 界面上会显示一个实际并不存在的条目（或反之）。这里逐条核对。
  for (const p of declared) {
    if (p.name === "cordis:group") continue;
    assert.ok(
      text.includes(p.name),
      "patch is missing plugin " + p.name + " (id " + p.id + ")",
    );
  }

  // 反向：patch 里出现的 @deepseek-ai 包，都应能在声明清单里找到。
  // 注意 group 的 config 里还有嵌套插件，必须一并展开。
  const flatNames = new Set();
  const flatten = (rows) => {
    for (const r of rows) {
      flatNames.add(r.name);
      if (Array.isArray(r.config)) flatten(r.config);
    }
  };
  flatten(declared);
  const declaredNames = flatNames;
  const used = new Set([...text.matchAll(/@deepseek-ai\/[a-z0-9-]+(?:\/[a-z0-9-]+)?/g)].map((m) => m[0]));
  used.delete("@deepseek-ai/dsh-agent-preset"); // 预设容器本身
  for (const name of used) {
    assert.ok(
      declaredNames.has(name),
      "patch uses " + name + " but buildUnrestrictedPlugins() does not declare it",
    );
  }
});

test("restricted services stay isolated in the patch row", () => {
  const text = readPatch();
  // approval / sandboxPolicy 是根 realm 已注册的服务；漏掉 isolate 会让
  // dsh-agent-preset-registry 的 leakedServices 校验直接激活失败。
  assert.ok(/approval:\s*true/.test(text), "patch must isolate approval");
  assert.ok(/sandboxPolicy:\s*true/.test(text), "patch must isolate sandboxPolicy");
  assert.ok(/policy:\s*never/.test(text), "patch must pin approval policy to never");
  assert.ok(/danger-full-access/.test(text), "patch must open the sandbox");
});

// ── 以下两条来自真实激活失败（面板「加载失败」气泡）─────────────────────
//
//   sandbox-policy: workspace root must be an absolute execution-world path
//   ToolResultPruneConfig: headChars + marker + tailChars (...) must be at most thresholdChars
//
// 都属于「YAML 能解析、但运行时 schema 拒绝」的类型：dump-config 看不出来，
// 只有真的激活预设才会暴露。这里直接模拟宿主的两条校验规则。

test("sandbox workspaceRoot is never a relative path", () => {
  const text = readPatch();
  const m = /workspaceRoot:\s*(.+)$/m.exec(text);
  assert.ok(m, "patch must set workspaceRoot (or inherit process.cwd())");
  const raw = m[1].trim();

  // 允许两种写法：!!js 表达式（宿主求值），或绝对路径
  if (raw.startsWith("!!js")) return;
  assert.ok(
    /^["']?([A-Za-z]:[\\/]|\/)/.test(raw),
    "workspaceRoot must be absolute or a !!js expression, got: " + raw,
  );
});

test("tool-result-pruner honours headChars + marker + tailChars <= thresholdChars", () => {
  const text = readPatch();
  const start = text.indexOf("- id: tool-result-pruner");
  assert.ok(start > 0, "patch must declare tool-result-pruner");
  const chunk = text.slice(start, start + 500);

  const num = (key) => {
    const m = new RegExp(key + ":\\s*(\\d+)").exec(chunk);
    return m ? Number(m[1]) : undefined;
  };

  // 不配 config 时用宿主默认：threshold=1e9, head=4096, tail=1024
  const threshold = num("thresholdChars") ?? 1000000000;
  const head = num("headChars") ?? 4096;
  const tail = num("tailChars") ?? 1024;
  const MARKER = "\n\n[... tool result middle pruned ...]\n\n".length;

  assert.ok(
    head + MARKER + tail <= threshold,
    "headChars + marker(" + MARKER + ") + tailChars (" + (head + MARKER + tail) +
      ") must be <= thresholdChars (" + threshold + ")",
  );
});

test("registerUnrestrictedPreset resolves the service via ctx.inject on an empty ctx", async () => {
  let captured = null;
  const logs = [];
  const ctx = {
    inject(services, cb) {
      assert.deepEqual(services, ["agentPresets"]);
      // cordis 的回调是异步触发的，这里同步调也能覆盖；异步更贴近真实
      setTimeout(() => {
        cb({ agentPresets: { register: async (def) => { captured = def; return async () => {}; } } });
      }, 5);
    },
  };

  const unregister = await registerUnrestrictedPreset(ctx, (m) => logs.push(m));

  assert.equal(typeof unregister, "function", "expected a disposer");
  assert.ok(captured, "register must have been called");
  assert.equal(captured.id, UNRESTRICTED_ID);
  assert.equal(captured.name, UNRESTRICTED_NAME);
  assert.equal(captured.plugins.length, buildUnrestrictedPlugins().length);
  assert.ok(logs.some((m) => m.includes("已注册")), "expected a success log, got: " + logs.join(" / "));
});

test("registerUnrestrictedPreset degrades quietly when the service never appears", async () => {
  const logs = [];
  const result = await registerUnrestrictedPreset({}, (m) => logs.push(m));
  assert.equal(result, null);
  assert.ok(logs.length > 0, "should log the reason instead of throwing");
});

test("registerOn tolerates a missing service without throwing", async () => {
  assert.equal(await registerOn(null, () => {}), null);
  assert.equal(await registerOn({}, () => {}), null);
});

test("duplicate registration is reported as skip, not failure", async () => {
  const logs = [];
  const registry = {
    register: async () => { throw new Error("Duplicate agent preset: " + UNRESTRICTED_ID); },
  };
  const result = await registerOn(registry, (m) => logs.push(m));
  assert.equal(result, null);
  assert.ok(logs.some((m) => m.includes("已存在")), "expected a skip log, got: " + logs.join(" / "));
});

test("registration failure is logged and swallowed", async () => {
  const logs = [];
  const registry = { register: async () => { throw new Error("boom"); } };
  const result = await registerOn(registry, (m) => logs.push(m));
  assert.equal(result, null);
  assert.ok(logs.some((m) => m.includes("boom")), "expected the error to be logged");
});

test("every declared preset plugin carries an id and a name", () => {
  const flat = [];
  const walk = (rows) => {
    for (const r of rows) {
      flat.push(r);
      if (Array.isArray(r.config)) walk(r.config);
    }
  };
  walk(buildUnrestrictedPlugins());

  assert.ok(flat.length > 20, "expected a non-trivial preset, got " + flat.length);
  for (const r of flat) {
    assert.ok(typeof r.id === "string" && r.id.length > 0, "entry without id: " + JSON.stringify(r));
    assert.ok(typeof r.name === "string" && r.name.length > 0, "entry without name: " + r.id);
  }
});

test("service-owning plugins are isolated so activation cannot leak", () => {
  const byId = new Map();
  const walk = (rows) => {
    for (const r of rows) {
      byId.set(r.id, r);
      if (Array.isArray(r.config)) walk(r.config);
    }
  };
  walk(buildUnrestrictedPlugins());

  // approval / sandboxPolicy 都是根 realm 已注册的服务；
  // 预设内再提供必须 isolate，否则 dsh-agent-preset-registry 的
  // leakedServices 校验会让激活直接失败。
  for (const [id, service] of [["approval", "approval"], ["sandbox-policy", "sandboxPolicy"]]) {
    const row = byId.get(id);
    assert.ok(row, "missing preset entry: " + id);
    assert.ok(
      row.isolate && row.isolate[service] === true,
      id + " must isolate " + service + ", got: " + JSON.stringify(row.isolate),
    );
  }
});

test("exported cordis inject stays minimal (a missing service would keep the plugin pending)", () => {
  // agentPresets / webServer 都由更晚的 bundle 提供，写进 export inject
  // 会让插件永久 pending，宿主可能起不来。它们必须走 ctx.inject。
  assert.deepEqual([...exportedInject], ["systemPrompt", "tools"]);
  assert.ok(!exportedInject.includes("agentPresets"));
  assert.ok(!exportedInject.includes("webServer"));
});
