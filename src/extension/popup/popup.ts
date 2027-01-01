import { documentURL, presentation } from "../results";
import type { PageVerification } from "../results";

const app = document.getElementById("app")!;

function show(page: PageVerification): void {
  const view = presentation(page);
  const heading = document.createElement("div");
  heading.className = "verdict";
  heading.style.backgroundColor = view.color;
  heading.textContent = view.label;
  const explanation = document.createElement("p");
  explanation.textContent = view.explanation;
  const details = document.createElement("div");
  details.textContent = page.pending ? page.url : `Checked: ${page.byteSource} of ${page.url}`;
  app.replaceChildren(heading, explanation, details);
  if (!page.pending && page.result.signerFingerprint && ["AUTHENTIC", "CRYPTO-VALID"].includes(page.result.verdict)) {
    const signer = document.createElement("p");
    signer.textContent = `Verified signing key: ${page.result.signerFingerprint}`;
    app.append(signer);
  }
}

async function run(): Promise<void> {
  // Firefox MV2 exposes promise-based calls through the browser namespace.
  const api = typeof browser === "undefined" ? chrome : browser;
  const activeTab = async () => (await api.tabs.query({active: true, currentWindow: true}))[0];
  const tab = await activeTab();
  if (tab?.id === undefined || !tab.url) { app.textContent = "No page to verify."; return; }
  const {id: tabId, url} = tab;
  let changed = false;
  function invalidate(): void {
    changed = true;
    app.textContent = "The page changed. Reopen the popup to check it.";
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

void run().catch(() => { app.textContent = "No verified response is available. Reload the page to capture it."; });
