import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { makeFixture, hashTree } from "./fixture.mjs";
import { allAnchors, anchorsFor, probeAll, applyAll, revertAll, summarize, FAMILIES } from "../lib/registry.js";
import { STATUS } from "../lib/anchors.js";

function runOnFixture(label, fn) {
  const fx = makeFixture(label);
  try { return fn(fx); } finally { fx.cleanup(); }
}

test("every anchor reaches a settled state after one apply on a real host copy", () => {
  runOnFixture("e2e-settle", (fx) => {
    const anchors = allAnchors();
    const rows = applyAll(anchors, fx.aiBase);
    const sum = summarize(rows);
    assert.equal(sum.complete, true,
      "unsettled: " + rows.filter((r) => !["applied","already","foreign","skipped"].includes(r.status))
        .map((r) => r.anchor.id + "=" + r.status).join(", "));
  });
});

test("applying twice changes no bytes across the whole fixture", () => {
  runOnFixture("e2e-idem", (fx) => {
    const anchors = allAnchors();
    applyAll(anchors, fx.aiBase);
    const first = hashTree(fx.aiBase);
    applyAll(anchors, fx.aiBase);
    const second = hashTree(fx.aiBase);
    assert.deepEqual(second, first, "second apply must be a no-op");
  });
});

test("revert returns the fixture to its exact starting bytes", () => {
  runOnFixture("e2e-revert", (fx) => {
    const anchors = allAnchors();
    const before = hashTree(fx.aiBase);
    applyAll(anchors, fx.aiBase);
    assert.notDeepEqual(hashTree(fx.aiBase), before, "apply must change something");
    revertAll(anchors, fx.aiBase);
    assert.deepEqual(hashTree(fx.aiBase), before, "revert must restore every byte");
  });
});

test("no .puryinge.bak survives a revert", () => {
  runOnFixture("e2e-bak", (fx) => {
    const anchors = allAnchors();
    applyAll(anchors, fx.aiBase);
    revertAll(anchors, fx.aiBase);
    const leftovers = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith(".puryinge.bak")) leftovers.push(full);
      }
    };
    walk(fx.aiBase);
    assert.deepEqual(leftovers, [], "backups must be cleaned after revert");
  });
});

test("family-scoped apply only touches that family", () => {
  runOnFixture("e2e-family", (fx) => {
    const before = hashTree(fx.aiBase);
    const rows = applyAll(anchorsFor(["approval"]), fx.aiBase);
    assert.ok(rows.length > 0);
    const changed = rows.filter((r) => r.files.some((f) => f.status === STATUS.APPLIED));
    assert.ok(changed.length > 0, "approval family should change at least one file");
    for (const r of rows) assert.equal(r.anchor.family, "approval");
    // 还原后应回到原样
    revertAll(anchorsFor(["approval"]), fx.aiBase);
    assert.deepEqual(hashTree(fx.aiBase), before);
  });
});

test("probe before apply reports pending for at least one anchor", () => {
  runOnFixture("e2e-probe", (fx) => {
    const anchors = allAnchors();
    const groups = probeAll(anchors, fx.aiBase);
    let pending = 0;
    for (const fam of FAMILIES) for (const r of groups.get(fam) || []) if (r.status === STATUS.PENDING) pending += 1;
    assert.ok(pending > 0, "a fresh host copy must have pending anchors");
  });
});
