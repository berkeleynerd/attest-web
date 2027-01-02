import assert from "node:assert/strict";
import { test } from "node:test";
import { Results } from "../src/extension/results";

test("an open popup never adopts a replacement check at the same URL", {timeout: 3000}, async (t) => {
  const tab = {id: 7, url: "https://example.org/post"};
  const results = new Results();
  results.begin(tab.id, tab.url, true);
  const shown: string[] = [];
  const done = Promise.withResolvers<string>();
  const app = {
    replaceChildren(heading: {textContent: string}) { shown.push(heading.textContent); },
    set textContent(value: string) { done.resolve(value); },
  };
  const event = {addListener() {}};
  const chrome = {
    tabs: {query: async () => [tab], onUpdated: event, onActivated: event},
    runtime: {async sendMessage() {
      const page = results.get(tab.id, tab.url);
      if (!shown.length) {
        // Replace the document between polls, even without a tab event.
        const next = results.begin(tab.id, tab.url, true);
        results.finish(tab.id, next, {url: tab.url, byteSource: "refetch", result: {verdict: "AUTHENTIC"}});
      }
      return page;
    }},
  };
  const details = {hidden: true, open: false};
  Object.assign(globalThis, {chrome, document: {
    getElementById: (id: string) => id === "app" ? app : {parentElement: {}, dataset: {}},
    querySelector: () => details,
    createElement: () => ({dataset: {}}),
  }});
  t.after(() => { for (const key of ["chrome", "document"]) Reflect.deleteProperty(globalThis, key); });
  await import("../src/extension/popup/popup");
  assert.match(await done.promise, /page changed/);
  assert.deepEqual(shown, ["Checking signature…"]);
  assert.equal(details.hidden, true);
});
