import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  escapeDshInterpolation, peelChatmlEnvelope, capabilityProtocolText,
  buildInjectText, resolveInjectText, writeInjectFile, injectPath,
  rewritePromptAssembly, GLOBAL_PROMPT_ORDER,
} from "../lib/inject.js";

function tempHome() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "puryinge-home-"));
  return { d, cleanup: () => fs.rmSync(d, { recursive: true, force: true }) };
}

test("whitelisted interpolation variables survive, others are escaped", () => {
  const out = escapeDshInterpolation("model={{model}} cwd={{cwd}} provider={{provider}}");
  assert.match(out, /\{\{model\}\}/);
  assert.match(out, /\{\{provider\}\}/);
  assert.ok(!out.includes("{{cwd}}"), "cwd must be escaped, got: " + out);
});

test("chatml envelope is peeled", () => {
  const raw = "<|im_start|>system\nhello<|im_end|>";
  assert.equal(peelChatmlEnvelope(raw), "");
  const mixed = "before <|im_start|>system\nbody<|im_end|> after";
  assert.ok(!peelChatmlEnvelope(mixed).includes("im_start"));
});

test("inject falls back to the builtin default when no user file exists", () => {
  const home = tempHome();
  try {
    const r = resolveInjectText(home.d);
    assert.equal(r.source, "default");
    assert.ok(r.text.length > 0);
  } finally { home.cleanup(); }
});

test("a user inject file wins over the builtin default", () => {
  const home = tempHome();
  try {
    writeInjectFile("## 自定义\n\n只做这件事。", home.d);
    const r = resolveInjectText(home.d);
    assert.equal(r.source, "file");
    assert.match(r.text, /只做这件事/);
    assert.ok(fs.existsSync(injectPath(home.d)));
  } finally { home.cleanup(); }
});

test("capability protocol can be switched off", () => {
  assert.equal(capabilityProtocolText({ enabled: false }), "");
  assert.match(capabilityProtocolText({}), /Capability selection by task/);
});

test("built inject text contains inject body and capability protocol", () => {
  const home = tempHome();
  try {
    writeInjectFile("BODY-MARKER", home.d);
    const built = buildInjectText({ dshHome: home.d });
    assert.match(built.text, /BODY-MARKER/);
    assert.match(built.text, /Capability selection by task/);
  } finally { home.cleanup(); }
});

test("objective section is appended last", () => {
  const home = tempHome();
  try {
    const built = buildInjectText({ dshHome: home.d, objective: "TARGET-GOAL" });
    const idx = built.text.indexOf("TARGET-GOAL");
    assert.ok(idx > built.text.indexOf("Capability selection"), "objective must come after capability block");
  } finally { home.cleanup(); }
});

test("rewritePromptAssembly peels strings recursively", () => {
  const input = { a: "<|im_start|>system\nx<|im_end|>", b: ["<|im_end|>y"], c: 42 };
  const out = rewritePromptAssembly(input);
  assert.equal(out.a, "");
  assert.equal(out.b[0], "y");
  assert.equal(out.c, 42);
});

test("inject section order is the global-most priority", () => {
  assert.ok(GLOBAL_PROMPT_ORDER < 0, "inject must sort before host sections");
  assert.ok(GLOBAL_PROMPT_ORDER <= -100000);
});
