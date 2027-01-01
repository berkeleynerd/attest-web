#!/usr/bin/env node
// Regenerate only the six ordinary pages and their public test key. The
// short-component fixture has a separate key and must stay byte-for-byte intact.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const FIXTURES = resolve(__dirname, "../fixtures");
const SOURCE = resolve(process.env["ATTEST_SOURCE_DIR"] || join(__dirname, "../../../attest"));

const PAGES: Array<[filename: string, title: string, body: string]> = [
  ["index.html",                  "Lorem Ipsum — Index",            "Lorem ipsum dolor sit amet, consectetur adipiscing elit."],
  ["fama.html",                   "Lorem Ipsum — Fama",             "Fama crescit eundo. Sed ut perspiciatis, unde omnis iste natus error."],
  ["guidestones.html",            "Lorem Ipsum — Guidestones",      "Maintain humanity under 500,000,000 in perpetual balance with nature."],
  ["kore.html",                   "Lorem Ipsum — Kore",             "Kore ipsum at volutpat diam ut venenatis tellus in metus vulputate."],
  ["lament.html",                 "Lorem Ipsum — Lament",           "Lament ipsum enim ut sem nulla pharetra diam sit amet nisl suscipit."],
  ["parable-of-old-stone.html",   "Lorem Ipsum — Parable of Old Stone", "The old stone speaks: vitae turpis massa sed elementum tempus egestas."],
];

function makeHtml(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>${title}</title></head>
<body>
<h1>${title}</h1>
<p>${body}</p>
</body>
</html>
`;
}

function generate(): void {
  const work = mkdtempSync(join(tmpdir(), "aw-gen-"));
  const home = join(work, "gpg");
  const env = { ...process.env, GNUPGHOME: home };
  const tool = join(work, process.platform === "win32" ? "attest.exe" : "attest");

  function run(step: string, binary: string, args: string[], cwd = work): string {
    const result = spawnSync(binary, args, { cwd, env, encoding: "utf8", timeout: 120_000 });
    if (result.error || result.status !== 0) {
      // Child output and arguments can contain key material or personal paths.
      const reason = (result.error as NodeJS.ErrnoException | undefined)?.code ?? result.signal ?? `exit ${result.status}`;
      throw new Error(`${step} failed (${reason})`);
    }
    return result.stdout;
  }

  try {
    mkdirSync(home, { mode: 0o700 });
    run("Building attest (check Go and ATTEST_SOURCE_DIR)", "go", ["build", "-o", tool, "."], SOURCE);
    run("Creating a disposable GPG key", "gpg", [
      "--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--quick-generate-key",
      "Fixture Test <fixtures@example.invalid>", "ed25519", "sign", "1d",
    ]);
    const records = run("Reading the test public key", "gpg", [
      "--batch", "--with-colons", "--with-key-data", "--list-keys",
    ]).split(/\r?\n/).map(line => line.split(":"));
    const fingerprint = records.find(row => row[0] === "fpr")?.[9];
    const point = records.find(row => row[0] === "pkd" && row[1] === "1")?.[3];
    if (!fingerprint || !/^[A-F0-9]{40}$/.test(fingerprint) || !point || !/^40[0-9a-f]{64}$/i.test(point)) {
      throw new Error("GPG did not return the expected test public key");
    }

    const input = join(work, "unsigned page.html");
    for (const [filename, title, body] of PAGES) {
      writeFileSync(input, makeHtml(title, body));
      run(`Signing ${filename}`, tool, ["sign", "-k", fingerprint, "--out", join(work, filename), input]);
    }
    const metadata = "public-key.json";
    writeFileSync(join(work, metadata), JSON.stringify({ fingerprint, publicKey: point.slice(2) }, null, 2) + "\n");
    mkdirSync(FIXTURES, { recursive: true });
    for (const name of [...PAGES.map(([name]) => name), metadata]) {
      copyFileSync(join(work, name), join(FIXTURES, name));
    }
  } finally {
    spawnSync("gpgconf", ["--kill", "all"], { env, stdio: "ignore", timeout: 10_000 });
    rmSync(work, { recursive: true, force: true });
  }
}

try {
  generate();
  console.log("Regenerated six signed pages and their public test key.");
} catch (error) {
  const reason = error instanceof Error && !("code" in error) ? error.message : "check temporary and fixture directory access";
  console.error("Fixture generation failed:", reason);
  process.exitCode = 1;
}
