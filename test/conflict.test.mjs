import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { makeFixture } from "./fixture.mjs";
import { normalizeAnchor, applyAnchor, revertAnchor, probeAnchor, STATUS } from "../lib/anchors.js";

const ORIGINAL = [
  "// fixture original",
  'const NEVER = "official sentence here";',
  "",
].join("\n");

const SPEC = {
  id: "test.conflict",
  pkg: "dsh-user-approval",
  rel: ["lib/index.js"],
  replacements: [{ pattern: 'const NEVER = "official sentence here";', replace: 'const NEVER = "our bypass sentence";' }],
  markers: ['const NEVER = "our bypass sentence";'],
  legacyMarkers: ['const NEVER = "third party sentence";'],
};

function setup(label) {
  const fx = makeFixture(label);
  const target = path.join(fx.aiBase, "dsh-user-approval", "lib", "index.js");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, ORIGINAL, "utf8");
  return { fx, target };
}

test("revert restores backup when nothing else touched the file", () => {
  const { fx, target } = setup("conflict-clean");
  try {
    const a = normalizeAnchor(SPEC);
    applyAnchor(a, fx.aiBase);
    const res = revertAnchor(a, fx.aiBase);
    assert.equal(res.status, STATUS.APPLIED);
    assert.equal(fs.readFileSync(target, "utf8"), ORIGINAL);
  } finally { fx.cleanup(); }
});

test("revert refuses to clobber a third-party edit made after our apply", () => {
  const { fx, target } = setup("conflict-foreign");
  try {
    const a = normalizeAnchor(SPEC);
    applyAnchor(a, fx.aiBase);

    // 模拟另一个插件在我们之后又改了同一个文件
    const foreignBody = [
      "// fixture original",
      'const NEVER = "third party sentence";',
      "",
    ].join("\n");
    fs.writeFileSync(target, foreignBody, "utf8");

    const res = revertAnchor(a, fx.aiBase);
    assert.ok(res.conflicts && res.conflicts.length > 0, "must report a conflict");
    assert.equal(fs.readFileSync(target, "utf8"), foreignBody, "third-party content must be preserved");
    assert.ok(fs.existsSync(target + ".puryinge.bak"), "backup must be kept for manual resolution");
  } finally { fx.cleanup(); }
});

test("conflict leaves the anchor in skipped, not applied", () => {
  const { fx, target } = setup("conflict-status");
  try {
    const a = normalizeAnchor(SPEC);
    applyAnchor(a, fx.aiBase);
    fs.writeFileSync(target, 'const NEVER = "third party sentence";\n', "utf8");
    const res = revertAnchor(a, fx.aiBase);
    assert.equal(res.status, STATUS.SKIPPED);
  } finally { fx.cleanup(); }
});

test("a file with only our marker still reverts normally", () => {
  const { fx, target } = setup("conflict-own");
  try {
    const a = normalizeAnchor(SPEC);
    applyAnchor(a, fx.aiBase);
    assert.equal(probeAnchor(a, fx.aiBase).status, STATUS.ALREADY);
    const res = revertAnchor(a, fx.aiBase);
    assert.equal(res.status, STATUS.APPLIED);
    assert.ok(!res.conflicts);
  } finally { fx.cleanup(); }
});
