import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { RESPONSE_BYTE_LIMIT } from "../src/extension/limits";
import { checkFile } from "../src/extension/viewer/check";
import { presentation } from "../src/extension/results";
import { verify } from "../src/verify-core/index";
import { fingerprint, knownKeys } from "./fixture-key";

const signed = readFileSync(join(__dirname, "fixtures", "index.html"));
const pinned = { knownKeys, expectedFingerprint: fingerprint };

test("reads the local file once and returns exactly the signed prefix for the pinned key", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network request"));
  const file = new File([signed], "example.AtTeSt.HTML");
  const read = t.mock.method(file, "arrayBuffer");
  const result = await checkFile(file, pinned);
  assert.equal(read.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(result.verdict, "AUTHENTIC");
  assert.equal(result.signerFingerprint, fingerprint);
  const end = signed.indexOf("\n<!--ATTEST EVIDENCE V1\n");
  assert.ok(end > 0);
  assert.deepEqual(result.payload, Uint8Array.from(signed.subarray(0, end)));
});

test("missing WebCrypto leaves an unchanged file unverified without reporting a mismatch", async (t) => {
  const file = new File([signed], "page.html");
  assert.equal((await checkFile(file, pinned)).verdict, "AUTHENTIC");
  const unavailable = t.mock.getter(globalThis, "crypto", () => undefined);
  const result = await verify(signed, pinned);
  assert.equal(result.verdict, "UNKNOWN");
  assert.ok(!("hashMatch" in result));
  assert.ok(!("signerFingerprint" in result));
  const page = presentation({url: "https://example.org/", byteSource: "exact-response", result});
  assert.equal(page.label, "Page unverified");
  assert.match(page.explanation, /WebCrypto/);
  const hidden = await checkFile(file, pinned);
  assert.equal(hidden.verdict, "UNKNOWN");
  assert.match(hidden.reason, /WebCrypto/);
  assert.ok(!("payload" in hidden));
  assert.ok(!("signerFingerprint" in hidden));

  unavailable.mock.restore();
  assert.equal((await checkFile(file, pinned)).verdict, "AUTHENTIC");
  const altered = Uint8Array.from(signed);
  altered[0] = altered[0]! ^ 1;
  const invalid = await verify(altered, pinned);
  assert.equal(invalid.verdict, "INVALID");
  assert.equal(invalid.hashMatch, false);
});

test("an unsupported signature operation does not report a bad signature", async (t) => {
  t.mock.method(crypto.subtle, "importKey", async () => {
    throw new DOMException("Unsupported algorithm", "NotSupportedError");
  });
  const hidden = await checkFile(new File([signed], "page.html"), pinned);
  assert.equal(hidden.verdict, "UNKNOWN");
  assert.match(hidden.reason, /WebCrypto/);
  assert.ok(!("payload" in hidden));
});

test("a verified key without a pin identifies the signer but releases no payload", async () => {
  const result = await checkFile(new File([signed], "page.html"), { knownKeys });
  assert.equal(result.verdict, "CRYPTO-VALID");
  assert.equal(result.signerFingerprint, fingerprint);
  assert.ok(!("payload" in result));
});

test("a verified but unexpected signer is identified without displaying the document", async () => {
  const file = new File([signed], "page.html");
  for (const expectedFingerprint of ["0".repeat(40), fingerprint.slice(-16)]) {
    const result = await checkFile(file, { knownKeys, expectedFingerprint });
    assert.equal(result.verdict, "INVALID");
    assert.equal(result.signerFingerprint, fingerprint);
    assert.equal(result.heading, "Different signer");
    assert.match(result.reason, /signature is valid/i);
    assert.ok(!("payload" in result));
  }
});

test("missing key, altered bytes and trailing bytes expose no signer or payload", async () => {
  const file = new File([signed], "page.html");
  const changed = new File(["!", signed.subarray(1)], "page.html");
  const trailing = new File([signed, "\n"], "page.html");
  const unreadable = "No readable signature";
  for (const [input, options, verdict, heading] of [
    [file, { ...pinned, knownKeys: {} }, "UNKNOWN", "Public key unavailable"],
    [changed, pinned, "INVALID", "Signature check failed"],
    [trailing, pinned, "UNKNOWN", unreadable],
    [new File(["<p>Unsigned</p>"], "page.html"), pinned, "UNKNOWN", unreadable],
  ] as const) {
    const result = await checkFile(input, options);
    assert.equal(result.verdict, verdict);
    assert.equal(result.heading, heading);
    assert.match(result.recovery ?? result.reason, /publisher/);
    if (verdict === "INVALID") assert.match(result.reason, /failed the signature check/);
    assert.ok(!("signerFingerprint" in result));
    assert.ok(!("payload" in result));
  }
});

test("rejects unsupported names, empty and oversized files before reading", async (t) => {
  const arrayBuffer = t.mock.fn(async () => new ArrayBuffer(0));
  for (const [name, size] of [
    ["page.html.txt", 10], ["page.html", 0], ["page.html", RESPONSE_BYTE_LIMIT + 1],
  ] as const) {
    const result = await checkFile({ name, size, arrayBuffer }, pinned);
    assert.equal(result.verdict, "UNKNOWN");
    assert.ok(result.reason);
  }
  assert.equal(arrayBuffer.mock.callCount(), 0);
});

test("read failures and size changes fail closed, including at the allowed limit", async (t) => {
  const name = "page.html";
  const unreadable = t.mock.fn(async () => { throw new Error("read failed"); });
  const failed = await checkFile({ name, size: RESPONSE_BYTE_LIMIT, arrayBuffer: unreadable }, pinned);
  assert.equal(unreadable.mock.callCount(), 1);
  assert.equal(failed.verdict, "UNKNOWN");
  assert.ok(failed.reason);
  for (const size of [signed.length - 1, signed.length + 1]) {
    const arrayBuffer = async () => Uint8Array.from(signed).buffer;
    const result = await checkFile({ name, size, arrayBuffer }, pinned);
    assert.equal(result.verdict, "UNKNOWN");
    assert.ok(!("payload" in result));
  }
});
