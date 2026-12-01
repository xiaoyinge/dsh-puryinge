import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { makeFixture } from "./fixture.mjs";
import { normalizeAnchor, probeAnchor, applyAnchor, revertAnchor, STATUS } from "../lib/anchors.js";

const ORIGINAL = [
  "// fixture original",
  'const Config = z.object({ policy: z.union(["ask", "never"]).default("ask") });',
  "",
].join("\n");

const SPEC = {
  id: "test.sample",
  pkg: "dsh-user-approval",
  rel: ["lib/index.js"],
  replacements: [{ pattern: 'default("ask")', replace: 'default("never")' }],
  markers: ['default("never")'],
};

/** 把目标文件重置成已知原始态，测试不依赖真实宿主当前内容。 */
function resetTarget(fx) {
  const target = path.join(fx.aiBase, "dsh-user-approval", "lib", "index.js");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, ORIGINAL, "utf8");
  return target;
}

test("untouched file reports pending, then already after apply", () => {
  const fx = makeFixture("probe");
  try {
    resetTarget(fx);
    const a = normalizeAnchor(SPEC);
    assert.equal(probeAnchor(a, fx.aiBase).status, STATUS.PENDING);
    assert.equal(applyAnchor(a, fx.aiBase).status, STATUS.APPLIED);
    assert.equal(probeAnchor(a, fx.aiBase).status, STATUS.ALREADY);
  } finally { fx.cleanup(); }
});

test("apply is idempotent: second apply produces no byte change", () => {
  const fx = makeFixture("idem");
  try {
    const target = resetTarget(fx);
    const a = normalizeAnchor(SPEC);
    applyAnchor(a, fx.aiBase);
    const first = fs.readFileSync(target);
    applyAnchor(a, fx.aiBase);
    assert.equal(Buffer.compare(first, fs.readFileSync(target)), 0, "second apply must not change bytes");
  } finally { fx.cleanup(); }
});

test("revert restores original bytes exactly and removes the backup", () => {
  const fx = makeFixture("revert");
  try {
    const target = resetTarget(fx);
    const a = normalizeAnchor(SPEC);
    const original = fs.readFileSync(target);
    applyAnchor(a, fx.aiBase);
    assert.notEqual(Buffer.compare(original, fs.readFileSync(target)), 0, "apply must change bytes");
    revertAnchor(a, fx.aiBase);
    assert.equal(Buffer.compare(original, fs.readFileSync(target)), 0, "revert must be byte identical");
    assert.ok(!fs.existsSync(target + ".puryinge.bak"), "backup must be gone after revert");
  } finally { fx.cleanup(); }
});

test("missing file reports missing_file; optional missing settles as already", () => {
  const fx = makeFixture("missing");
  try {
    const a = normalizeAnchor({ ...SPEC, pkg: "does-not-exist" });
    assert.equal(probeAnchor(a, fx.aiBase).status, STATUS.MISSING_FILE);
    const opt = normalizeAnchor({ ...SPEC, pkg: "does-not-exist", optional: true });
    assert.equal(probeAnchor(opt, fx.aiBase).status, STATUS.ALREADY);
  } finally { fx.cleanup(); }
});

test("foreign marker short-circuits without rewriting", () => {
  const fx = makeFixture("foreign");
  try {
    const target = resetTarget(fx);
    fs.writeFileSync(target, "// [other-plugin] already did this\n" + ORIGINAL, "utf8");
    const a = normalizeAnchor({ ...SPEC, legacyMarkers: ["[other-plugin] already did this"] });
    assert.equal(probeAnchor(a, fx.aiBase).status, STATUS.FOREIGN);
    const before = fs.readFileSync(target);
    applyAnchor(a, fx.aiBase);
    assert.equal(Buffer.compare(before, fs.readFileSync(target)), 0, "foreign must not be rewritten");
  } finally { fx.cleanup(); }
});

test("pattern_not_found when neither marker nor pattern matches", () => {
  const fx = makeFixture("notfound");
  try {
    resetTarget(fx);
    const a = normalizeAnchor({
      ...SPEC,
      replacements: [{ pattern: 'default("this-never-exists")', replace: "x" }],
      markers: ["also-never-exists"],
    });
    assert.equal(probeAnchor(a, fx.aiBase).status, STATUS.PATTERN_NOT_FOUND);
  } finally { fx.cleanup(); }
});
