import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("offline input failures identify the phase and position without private data", (t) => {
  if (spawnSync("python3", ["--version"]).status !== 0) {
    t.skip("requires Python 3");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "private pages "));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const first = join(dir, "private-title.html");
  const second = join(dir, "unreadable.html");
  const fingerprint = "A".repeat(40);
  writeFileSync(first, "<p>Private body</p>");
  function check(message: RegExp) {
    const run = spawnSync("python3", [
      "-B", join(__dirname, "scripts", "offline-acceptance.py"), "--browser-only",
      "--fingerprint", fingerprint, first, second,
    ], {encoding: "utf8"});
    assert.equal(run.status, 1);
    const output = run.stdout + run.stderr;
    for (const privateText of [dir, "private-title", "unreadable.html", fingerprint, "Private body", "Traceback"]) {
      assert.ok(!output.includes(privateText), "offline failure disclosed private details");
    }
    assert.match(output, message);
  }
  check(/read page 2:/);
  writeFileSync(second, "<p>Another file</p>");
  check(/prepare altered copy: no signed payload in page 1/);
});
