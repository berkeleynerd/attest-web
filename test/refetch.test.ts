import { test } from "node:test";
import assert from "node:assert/strict";
import { Refetches } from "../src/extension/refetch";

const url = "https://example.org/page";

test("the default re-fetch invokes native fetch with the worker as receiver", async t => {
  t.mock.method(globalThis, "fetch", async function (this: unknown) {
    assert.equal(this, globalThis);
    return new Response("page");
  });
  assert.deepEqual(await new Refetches().read(1, url), new TextEncoder().encode("page"));
});

test("re-fetch preserves chunked bytes exactly, including at the size limit", async (t) => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  let signal: AbortSignal | undefined;
  const fetcher: typeof fetch = async (_url, options) => {
    assert.equal(options?.cache, "no-store");
    assert.equal(options?.redirect, "error");
    signal = options!.signal!;
    return new Response(new ReadableStream({start(c) {
      c.enqueue(new Uint8Array([0, 255])); c.enqueue(new Uint8Array([13, 10])); c.close();
    }}));
  };
  const refetches = new Refetches(fetcher, 4);
  assert.deepEqual(await refetches.read(1, url), new Uint8Array([0, 255, 13, 10]));
  t.mock.timers.tick(30_000);
  refetches.cancel(1);
  assert.equal(signal?.aborted, false, "completed reads must release their timer and tab entry");
});

test("actual streamed size is enforced with absent, invalid, or understated Content-Length", async () => {
  for (const declared of [undefined, "2", "invalid", "-1"]) {
    let cancelled = false;
    let signal: AbortSignal | undefined;
    const fetcher: typeof fetch = async (_url, options) => {
      signal = options!.signal!;
      return new Response(new ReadableStream({
        start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.enqueue(new Uint8Array([4, 5])); },
        cancel() { cancelled = true; },
      }), {headers: declared === undefined ? {} : {"Content-Length": declared}});
    };
    await assert.rejects(new Refetches(fetcher, 4).read(1, url), /byte limit/);
    assert.equal(cancelled, true, String(declared));
    assert.equal(signal?.aborted, true, String(declared));
  }
});

test("oversized declared responses are cancelled without reading their body", async () => {
  let pulls = 0, cancelled = false;
  const fetcher: typeof fetch = async () => new Response(new ReadableStream({
    pull() { pulls++; }, cancel() { cancelled = true; },
  }, {highWaterMark: 0}), {headers: {"Content-Length": "134217728"}});
  await assert.rejects(new Refetches(fetcher).read(1, url), /byte limit/);
  assert.equal(pulls, 0);
  assert.equal(cancelled, true);
});

test("interrupted bodies and unsuccessful HTTP responses fail without partial bytes", async () => {
  for (const interrupted of [false, true]) {
    let signal: AbortSignal | undefined;
    const fetcher: typeof fetch = async (_url, options) => {
      signal = options!.signal!;
      return new Response(new ReadableStream({start(c) {
        c.enqueue(new Uint8Array([1]));
        if (interrupted) c.error(new Error("interrupted"));
        else c.close();
      }}), {status: interrupted ? 200 : 503});
    };
    await assert.rejects(new Refetches(fetcher).read(1, url), interrupted ? /interrupted/ : /successful response/);
    assert.equal(signal?.aborted, true);
  }
});

test("timeouts abort both pending headers and a stalled response body", async (t) => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  for (const stalledBody of [false, true]) {
    let signal: AbortSignal | undefined;
    let cancelled = false;
    const fetcher: typeof fetch = async (_url, options) => {
      signal = options!.signal!;
      if (stalledBody) return new Response(new ReadableStream({cancel() { cancelled = true; }}));
      return new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), {once: true}));
    };
    const read = new Refetches(fetcher).read(1, url);
    const failed = assert.rejects(read, {name: "TimeoutError"});
    await Promise.resolve(); // Attach the body reader before advancing the clock.
    t.mock.timers.tick(30_000);
    await failed;
    assert.equal(signal?.aborted, true);
    if (stalledBody) assert.equal(cancelled, true);
  }
});

test("replacing a tab request aborts only that tab and old cleanup retains the new request", async () => {
  const signals: AbortSignal[] = [];
  const fetcher: typeof fetch = async (_url, options) => {
    const signal = options!.signal!;
    signals.push(signal);
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), {once: true}));
  };
  const refetches = new Refetches(fetcher);
  const first = assert.rejects(refetches.read(1, url), {name: "AbortError"});
  const other = assert.rejects(refetches.read(2, url), {name: "AbortError"});
  const replacement = assert.rejects(refetches.read(1, url), {name: "AbortError"});
  await first;
  assert.deepEqual(signals.map(s => s.aborted), [true, false, false]);
  refetches.cancel(1);
  await replacement;
  assert.deepEqual(signals.map(s => s.aborted), [true, false, true]);
  refetches.cancel(2);
  await other;
});
