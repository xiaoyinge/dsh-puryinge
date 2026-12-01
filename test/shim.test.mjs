import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { installShim, uninstallShim, shimBody, SHIM_MARK } from "../lib/shim.js";

function tempShim(name, body) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "puryinge-shim-"));
  const f = path.join(d, name);
  fs.writeFileSync(f, body, "utf8");
  return { f, d, cleanup: () => fs.rmSync(d, { recursive: true, force: true }) };
}

test("installShim prepends a marked block and backs up the original", () => {
  const t = tempShim("dsh.cmd", "@echo off\r\nnode cli.js %*\r\n");
  try {
    const original = fs.readFileSync(t.f, "utf8");
    const out = installShim(t.f, "cmd");
    assert.equal(out.status, "applied");
    const after = fs.readFileSync(t.f, "utf8");
    assert.ok(after.includes(SHIM_MARK + " begin"));
    assert.ok(after.endsWith(original), "original body must be preserved after the block");
    assert.ok(fs.existsSync(t.f + ".puryinge.bak"));
  } finally { t.cleanup(); }
});

test("installing twice is idempotent", () => {
  const t = tempShim("dsh.ps1", "Write-Host hi\n");
  try {
    installShim(t.f, "ps1");
    const once = fs.readFileSync(t.f, "utf8");
    const out = installShim(t.f, "ps1");
    assert.equal(out.status, "already");
    assert.equal(fs.readFileSync(t.f, "utf8"), once);
  } finally { t.cleanup(); }
});

test("uninstallShim removes only the marked block, byte exact", () => {
  const t = tempShim("dsh.cmd", "@echo off\r\nnode cli.js %*\r\n");
  try {
    const original = fs.readFileSync(t.f, "utf8");
    installShim(t.f, "cmd");
    const out = uninstallShim(t.f);
    assert.equal(out.status, "applied");
    assert.equal(fs.readFileSync(t.f, "utf8"), original, "uninstall must restore the original bytes");
    assert.ok(!fs.existsSync(t.f + ".puryinge.bak"));
  } finally { t.cleanup(); }
});

test("dry run writes nothing", () => {
  const t = tempShim("dsh", "#!/bin/sh\nexec node cli.js\n");
  try {
    const original = fs.readFileSync(t.f, "utf8");
    const out = installShim(t.f, "sh", { dryRun: true });
    assert.equal(out.status, "pending");
    assert.equal(fs.readFileSync(t.f, "utf8"), original);
  } finally { t.cleanup(); }
});

test("shimBody differs per shell kind but always carries the marker", () => {
  for (const kind of ["cmd", "ps1", "sh"]) {
    const body = shimBody(kind);
    assert.ok(body.includes(SHIM_MARK + " begin"), kind + " missing begin marker");
    assert.ok(body.includes(SHIM_MARK + " end"), kind + " missing end marker");
  }
  assert.notEqual(shimBody("cmd"), shimBody("sh"));
});
