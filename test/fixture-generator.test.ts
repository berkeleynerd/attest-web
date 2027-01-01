import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { verify } from "../src/verify-core/index";

test("regenerate ordinary pages in a clean fixture directory with spaces", async (t) => {
  const source = resolve(process.env["ATTEST_SOURCE_DIR"] || "../attest");
  if (!existsSync(join(source, "gpg.go")) || spawnSync("go", ["version"]).status !== 0 ||
      spawnSync("gpg", ["--version"]).status !== 0) {
    t.skip("requires Go, GPG and attest source");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "fixture test "));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const fixtures = join(dir, "fixtures");
  const script = join(dir, "scripts", "gen-fixtures.ts");
  const home = join(dir, "inherited keyring");
  for (const folder of [fixtures, join(dir, "scripts"), home]) mkdirSync(folder);
  copyFileSync(join(__dirname, "scripts", "gen-fixtures.ts"), script);
  writeFileSync(join(fixtures, "footgun.html"), "preserve");
  const generate = (path: string) => spawnSync(process.execPath, ["--import", "tsx", script], {
    env: {...process.env, GNUPGHOME: home, ATTEST_SOURCE_DIR: path}, encoding: "utf8",
  });
  const failed = generate(join(dir, "missing source"));
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Building attest/);
  assert.ok(!failed.stderr.includes(dir));
  assert.deepEqual(readdirSync(fixtures), ["footgun.html"]);
  const result = generate(source);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(home), []);
  assert.equal(readFileSync(join(fixtures, "footgun.html"), "utf8"), "preserve");
  const {fingerprint, publicKey} = JSON.parse(readFileSync(join(fixtures, "public-key.json"), "utf8"));
  const pages = readdirSync(fixtures).filter(name => name.endsWith(".html") && name !== "footgun.html");
  assert.equal(pages.length, 6);
  for (const name of pages) {
    const bytes = readFileSync(join(fixtures, name));
    const checked = await verify(bytes, {knownKeys: {[fingerprint]: publicKey}, expectedFingerprint: fingerprint});
    assert.equal(checked.verdict, "AUTHENTIC", name);
    assert.equal((await verify(bytes)).verdict, "UNKNOWN", name);
  }
});
