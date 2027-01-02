import { test } from "node:test";
import assert from "node:assert/strict";
import type { PageVerification } from "../src/extension/results";

class Event {
  listeners: ((...args: any[]) => any)[] = [];
  addListener(listener: (...args: any[]) => any): void { this.listeners.push(listener); }
  fire(...args: any[]): void { for (const listener of this.listeners) listener(...args); }
}

test("Chrome cancels obsolete reads and cannot attribute errors or partial bytes to a later page", async (t) => {
  const onUpdated = new Event(), onRemoved = new Event(), onMessage = new Event();
  const previous = ["chrome", "browser", "fetch"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  t.after(() => {
    for (const tabId of [1, 2]) onRemoved.fire(tabId);
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const requests: {signal: AbortSignal; cancelled: boolean}[] = [];
  const fetcher: typeof fetch = async (input, options) => {
    const row = {signal: options!.signal!, cancelled: false};
    requests.push(row);
    return new Response(new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode("partial unsigned body")); },
      cancel() { row.cancelled = true; },
    }), {headers: String(input).endsWith("oversized") ? {"Content-Length": "134217728"} : {}});
  };
  Reflect.deleteProperty(globalThis, "browser");
  Object.assign(globalThis, {
    chrome: {action: {async setBadgeBackgroundColor() {}, async setBadgeText() {}, async setTitle() {}}, tabs: {onUpdated, onRemoved}, runtime: {onMessage}},
    fetch: fetcher,
  });
  await import("../src/extension/background");
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const query = (tabId: number, url: string) => {
    let page: PageVerification | undefined;
    onMessage.fire({type: "get-verification", tabId, url}, {}, (value: PageVerification) => { page = value; });
    return page!;
  };
  const url = "https://example.org/page";
  onUpdated.fire(1, {status: "complete"}, {url: "chrome-extension://test/viewer/viewer.html"});
  await settle();
  assert.equal(requests.length, 0, "the offline reader must not trigger a re-fetch");
  onUpdated.fire(1, {status: "loading"}, {url});
  const initial = query(1, url);
  assert.ok(initial.pending && initial.checkId);
  onUpdated.fire(1, {status: "complete"}, {url});
  assert.equal(query(1, url).checkId, initial.checkId);
  for (const change of [{status: "loading"}, {url}, {status: "complete"}]) {
    onUpdated.fire(1, {status: "complete"}, {url});
    await settle();
    const pending = requests.at(-1)!;
    const current = query(1, url);
    assert.ok(current.pending && current.checkId);
    onUpdated.fire(1, change, {url});
    await settle();
    assert.equal(pending.signal.aborted, true);
    assert.equal(pending.cancelled, true);
    assert.notEqual(query(1, url).checkId, current.checkId);
    assert.equal(query(1, url).byteSource, "unavailable");
    assert.equal(query(1, url).result.verdict, "UNKNOWN");
    assert.equal(query(1, url).error, undefined, "an old rejection must not overwrite the new navigation");
  }
  onUpdated.fire(1, {status: "loading"}, {url: "about:blank"});
  await settle();
  assert.ok(requests.every(row => row.signal.aborted));
  onUpdated.fire(2, {status: "complete"}, {url});
  await settle();
  const closed = requests.at(-1)!;
  onRemoved.fire(2);
  await settle();
  assert.equal(closed.signal.aborted, true);
  assert.equal(closed.cancelled, true);
  assert.equal(query(2, url).byteSource, "unavailable");
  onUpdated.fire(1, {status: "complete"}, {url: url + "/oversized"});
  await settle();
  const oversized = query(1, url + "/oversized");
  assert.ok(!oversized.pending);
  assert.equal(oversized.result.verdict, "UNKNOWN");
  assert.equal(oversized.byteSource, "unavailable");
  assert.match(oversized.error!, /could not be verified/);
});
