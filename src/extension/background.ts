import { verify } from "../verify-core/index";
import { EXPECTED_FINGERPRINT as expectedFingerprint } from "../verify-core/trust";
import { captureResponse } from "./capture";
import { Refetches } from "./refetch";
import { presentation, Results } from "./results";
import type { PageVerification } from "./results";
import { DeliveredPages } from "./navigation";
import { checkResponseDisplay, checkResponseHeaders } from "./response-policy";
import type { ResponsePolicy } from "./response-policy";

const results = new Results();
const refetches = new Refetches();
const exactCapture = typeof browser !== "undefined" && typeof browser.webRequest?.filterResponseData === "function";
const action = chrome.action ?? chrome.browserAction;

function badge(tabId: number, page: PageVerification): void {
  const view = presentation(page);
  void action.setBadgeBackgroundColor({tabId, color: view.color});
  void action.setBadgeText({tabId, text: view.badge});
  void action.setTitle({tabId, title: "Attested Web · " + view.title});
}
const loading = new Map<number, {url: string; token: object}>();
function begin(tabId: number, url: string, pending: boolean): object {
  refetches.cancel(tabId);
  loading.delete(tabId);
  const token = results.begin(tabId, url, pending);
  badge(tabId, results.get(tabId, url)!);
  return token;
}
function finish(tabId: number, token: object, page: PageVerification): void {
  if (results.finish(tabId, token, page)) badge(tabId, page);
}
const delivered = new DeliveredPages(results, badge);
const responses = new Map<string, {tabId: number; url: string; started: number; policy: ResponsePolicy | undefined}>();

if (exactCapture) {
  // Blocking delivery orders this read-only check before the response stream.
  // A nonblocking observer can arrive after EOF, losing metadata for fast pages.
  browser.webRequest.onHeadersReceived.addListener((details) => {
    const response = responses.get(details.requestId);
    if (!response || response.tabId !== details.tabId || response.url !== details.url || details.timeStamp < response.started) return;
    response.policy = checkResponseHeaders(details.statusCode, details.responseHeaders);
  }, {urls: ["http://*/*", "https://*/*"], types: ["main_frame"]}, ["blocking", "responseHeaders"]);
  browser.webRequest.onErrorOccurred.addListener((details) => {
    const response = responses.get(details.requestId);
    if (!response) return;
    response.policy = {allowed: false, reason: "The response did not complete successfully."};
    responses.delete(details.requestId);
  }, {urls: ["http://*/*", "https://*/*"], types: ["main_frame"]});
  browser.webNavigation.onBeforeNavigate.addListener((details) => {
    if (details.frameId === 0) delivered.navigate(details.tabId, details.url, details.timeStamp);
  });
  browser.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId === 0) delivered.commit(details.tabId, details.url, details.timeStamp);
  });
  browser.webNavigation.onErrorOccurred.addListener((details) => {
    if (details.frameId === 0) delivered.navigationError(details.tabId, details.url, details.timeStamp);
  });
  browser.webNavigation.onHistoryStateUpdated.addListener((details) => {
    if (details.frameId === 0) delivered.unavailable(details.tabId, details.url, details.timeStamp);
  });
  browser.webRequest.onBeforeRequest.addListener((details) => {
    if (details.tabId < 0) return;
    const capture = delivered.capture(details.tabId, details.url, details.timeStamp);
    const response = {tabId: details.tabId, url: details.url, started: details.timeStamp, policy: undefined as ResponsePolicy | undefined};
    responses.set(details.requestId, response);
    const forget = () => { if (responses.get(details.requestId) === response) responses.delete(details.requestId); };
    try {
      const filter = browser.webRequest.filterResponseData(details.requestId);
      captureResponse(filter, (bytes) => {
        forget();
        if (!capture) return;
        delivered.end(details.tabId, capture);
        // Do not authenticate an interrupted stream, or an earlier navigation.
        if (!bytes) {
          delivered.complete(details.tabId, capture, {url: details.url, byteSource: "unavailable", result: {verdict: "UNKNOWN"}, error: "Response capture was incomplete or exceeded 16 MiB."});
          return;
        }
        const responsePolicy = checkResponseDisplay(response.policy, bytes);
        void verify(bytes, {expectedFingerprint}).then((result) => {
          delivered.complete(details.tabId, capture, {url: details.url, byteSource: "exact-response", result, responsePolicy});
        }).catch(() => delivered.complete(details.tabId, capture, {url: details.url, byteSource: "unavailable", result: {verdict: "UNKNOWN"}}));
      });
    } catch {
      forget();
      if (capture) delivered.complete(details.tabId, capture, {url: details.url, byteSource: "unavailable", result: {verdict: "UNKNOWN"}, error: "This response could not be captured."});
    }
  }, {urls: ["http://*/*", "https://*/*"], types: ["main_frame"]}, ["blocking"]);
}

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (exactCapture) return; // Firefox attribution follows webNavigation, not stale tab metadata.
  const url = tab.url;
  if (!url || !/^https?:/.test(url)) {
    if (change.url || change.status) { delivered.remove(tabId); begin(tabId, url ?? "about:blank", false); }
    return;
  }
  if (change.status === "loading" || (change.url && tab.status === "loading")) {
    const token = begin(tabId, url, true);
    loading.set(tabId, {url, token});
    return;
  }
  if (change.url && !change.status) begin(tabId, url, false);
  if (change.status !== "complete") return;
  const started = loading.get(tabId);
  loading.delete(tabId);
  const token = started?.url === url ? started.token : begin(tabId, url, true);
  void (async () => {
    try {
      const bytes = await refetches.read(tabId, url);
      const result = await verify(bytes, {expectedFingerprint});
      finish(tabId, token, {url, byteSource: "refetch", result});
    } catch {
      finish(tabId, token, {url, byteSource: "unavailable", result: {verdict: "UNKNOWN"}, error: "The separate copy could not be verified. Try reloading the page."});
    }
  })();
});
chrome.tabs.onRemoved.addListener((tabId) => {
  loading.delete(tabId);
  refetches.cancel(tabId);
  delivered.remove(tabId);
  for (const [id, response] of responses) if (response.tabId === tabId) responses.delete(id);
});
chrome.runtime.onMessage.addListener((message: unknown, _sender, respond) => {
  if (!message || typeof message !== "object" || !("type" in message) || message.type !== "get-verification") return;
  const query = message as {tabId?: unknown; url?: unknown};
  if (typeof query.tabId !== "number" || typeof query.url !== "string") return;
  respond(results.get(query.tabId, query.url) ?? {url: query.url, byteSource: "unavailable", result: {verdict: "UNKNOWN"}});
});
