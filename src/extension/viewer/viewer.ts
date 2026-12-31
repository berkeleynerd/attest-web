import { EXPECTED_FINGERPRINT } from "../../verify-core/trust";
import { checkFile } from "./check";
import { readingView } from "./policy";

const input = document.querySelector<HTMLInputElement>("#file")!;
const clear = document.querySelector<HTMLButtonElement>("#clear")!;
const status = document.getElementById("status")!;
const filename = document.getElementById("name")!;
const title = document.getElementById("title")!;
const message = document.getElementById("message")!;
const signer = document.getElementById("signer")!;
const preview = document.getElementById("preview")!;
const idleMessage = message.textContent;
let selection = 0;

function fingerprint(hex: string): string {
  return hex.match(/.{1,4}/g)!.join(" ");
}
document.getElementById("expected")!.textContent = fingerprint(EXPECTED_FINGERPRINT);

function report(state: "idle" | "checking" | "verified" | "blocked" | "failed",
                heading: string, detail: string, key?: string): void {
  status.dataset.state = state;
  title.textContent = heading;
  message.textContent = detail;
  signer.textContent = key ? fingerprint(key) : "";
  document.getElementById("verified-key")!.hidden = !key;
}

async function select(file?: File): Promise<void> {
  const current = ++selection;
  preview.replaceChildren();
  input.value = "";
  clear.hidden = filename.hidden = !file;
  filename.textContent = file?.name ?? "";
  if (!file) {
    report("idle", "No file selected", idleMessage);
    return;
  }
  report("checking", "Checking signature…", "The page will stay hidden until all checks pass.");
  try {
    const result = await checkFile(file, { expectedFingerprint: EXPECTED_FINGERPRINT });
    if (current !== selection) return; // Cleared or replaced during the read or verification.
    const key = result.signerFingerprint;
    if (result.verdict !== "AUTHENTIC") {
      report("failed", key ? "Signer not confirmed" : "File not verified", result.reason, key);
      return;
    }
    const view = readingView(result.payload);
    if (!view.allowed) {
      report("blocked", "Display blocked", "Valid signature from the expected signer. " + view.reason, key);
      return;
    }
    const frame = document.createElement("iframe");
    frame.id = "document";
    frame.title = "Verified page";
    frame.setAttribute("sandbox", "");
    frame.referrerPolicy = "no-referrer";
    frame.srcdoc = view.srcdoc;
    preview.replaceChildren(frame);
    report("verified", "Valid signature from the expected signer",
           "Reading view uses local styles and disables links.", key);
  } catch {
    if (current === selection) {
      preview.replaceChildren();
      report("failed", "Could not open this file", "Select the file again to retry.");
    }
  }
}

input.addEventListener("change", () => void select(input.files?.[0]));
clear.addEventListener("click", () => {
  void select();
  input.focus();
});
