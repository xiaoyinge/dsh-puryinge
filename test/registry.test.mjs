import { test } from "node:test";
import assert from "node:assert/strict";

import { allAnchors, anchorsFor, FAMILIES, FAMILY_LABELS, summarize } from "../lib/registry.js";
import { STATUS } from "../lib/anchors.js";

test("registry exposes five families", () => {
  assert.deepEqual([...FAMILIES], ["identity", "approval", "sandbox", "tools", "host"]);
  for (const f of FAMILIES) assert.ok(FAMILY_LABELS[f], "missing label for " + f);
});

test("every anchor has a unique id, a package, and at least one replacement", () => {
  const all = allAnchors();
  assert.ok(all.length >= 17, "expected at least 17 anchors, got " + all.length);
  const ids = new Set();
  for (const a of all) {
    assert.ok(!ids.has(a.id), "duplicate id " + a.id);
    ids.add(a.id);
    assert.ok(a.pkg.length > 0, a.id + " has no package");
    assert.ok(a.rel.length > 0, a.id + " has no rel path");
    assert.ok(a.replacements.length > 0, a.id + " has no replacement");
    assert.ok(FAMILIES.includes(a.family), a.id + " has unknown family " + a.family);
  }
});

test("anchorsFor filters by family", () => {
  const only = anchorsFor(["approval"]);
  assert.ok(only.length > 0);
  assert.ok(only.every((a) => a.family === "approval"));
  assert.equal(anchorsFor([]).length, allAnchors().length);
});

test("unknown family is rejected loudly", () => {
  assert.throws(() => anchorsFor(["nope"]), /unknown family/);
});

test("summarize counts settled versus pending", () => {
  const rows = [
    { status: STATUS.APPLIED },
    { status: STATUS.ALREADY },
    { status: STATUS.FOREIGN },
    { status: STATUS.PENDING },
    { status: STATUS.PATTERN_NOT_FOUND },
  ];
  const sum = summarize(rows);
  assert.equal(sum.total, 5);
  assert.equal(sum.settled, 3, "applied+already+foreign are settled");
  assert.equal(sum.complete, false);
  assert.equal(sum.counts[STATUS.PENDING], 1);
});
