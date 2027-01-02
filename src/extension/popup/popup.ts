import { EXPECTED_FINGERPRINT } from "../../verify-core/trust";
import { documentURL, presentation } from "../results";
import type { PageVerification } from "../results";

const app = document.getElementById("app")!;
const origin = document.getElementById("origin")!;
const details = document.querySelector<HTMLDetailsElement>("#details")!;

function field(id: string, value: string): void {
  const element = document.getElementById(id)!;
  element.textContent = value;
  element.parentElement!.hidden = !value;
}

function grouped(value: string): string {
  return value.match(/.{1,4}/g)?.join(" ") ?? "";
}

function clear(message: string): void {
  origin.textContent = "";
  details.hidden = true;
  details.open = false;
  for (const id of ["address", "source", "fingerprint", "expected", "display"]) field(id, "");
  app.textContent = message;
}

function show(page: PageVerification): void {
  const view = presentation(page);
  const url = new URL(page.url);
  origin.textContent = /^https?:$/.test(url.protocol) ? url.host : "";
  const heading = document.createElement("h1");
  heading.className = "verdict";
  heading.dataset.mark = view.badge || "i";
  heading.textContent = view.label;
  const explanation = document.createElement("p");
  explanation.id = "explanation";
  explanation.textContent = view.explanation;
  app.replaceChildren(heading, explanation);
  if (page.pending) return;

  field("address", page.url);
  field("source", {"exact-response": "Page received by the browser", refetch: "Separate download", unavailable: "No response available"}[page.byteSource]);
  document.getElementById("source")!.dataset.source = page.byteSource;
  const {verdict, signerFingerprint, signerMismatch} = page.result;
  const verified = verdict === "AUTHENTIC" || verdict === "CRYPTO-VALID" || signerMismatch;
  field("fingerprint", verified && signerFingerprint ? grouped(signerFingerprint) : "");
  document.getElementById("key-label")!.textContent = verdict === "AUTHENTIC" ? "Signing key · Matches expected key" : "Signing key";
  field("expected", signerMismatch ? grouped(EXPECTED_FINGERPRINT) : "");
  field("display", page.byteSource === "exact-response" && verdict === "AUTHENTIC"
    ? (page.responsePolicy?.allowed ? "Passed" : page.responsePolicy?.reason ?? "Response headers could not be checked.") : "");
  details.hidden = false;
  details.open = !!signerMismatch;
}

async function run(): Promise<void> {
  // Firefox MV2 exposes promise-based calls through the browser namespace.
  const api = typeof browser === "undefined" ? chrome : browser;
  const activeTab = async () => (await api.tabs.query({active: true, currentWindow: true}))[0];
  const tab = await activeTab();
  if (tab?.id === undefined || !tab.url) { clear("No page to verify."); return; }
  const {id: tabId, url} = tab;
  let changed = false;
  function invalidate(): void {
    changed = true;
    clear("The page changed. Reopen the popup to check it.");
  }
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (id === tabId && (change.status === "loading" ||
        (change.url && documentURL(change.url) !== documentURL(url)))) invalidate();
  });
  chrome.tabs.onActivated.addListener(active => {
    if (active.windowId === tab.windowId && active.tabId !== tabId) invalidate();
  });

  // Poll only the existing background check while this popup is open.
  // A reload can keep both the tab ID and the URL.
  let checkId: string | undefined;
  while (!changed) {
    const page: PageVerification = await api.runtime.sendMessage({type: "get-verification", tabId, url});
    const current = await activeTab();
    if (changed || current?.id !== tabId || !current.url || documentURL(current.url) !== documentURL(url) ||
        (checkId && page.checkId !== checkId)) return invalidate();
    if (!checkId || !page.pending) show(page);
    if (!page.pending || !page.checkId) return;
    checkId = page.checkId;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

void run().catch(() => { clear("Page unverified. Reload the page to check it again."); });
