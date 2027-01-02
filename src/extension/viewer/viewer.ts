import { EXPECTED_FINGERPRINT } from "../../verify-core/trust";
import { checkFile, type FileCheck } from "./check";
import { readingView } from "./policy";
import { ReadingList } from "./reading-list";

const input = document.querySelector<HTMLInputElement>("#file")!;
const clear = document.querySelector<HTMLButtonElement>("#clear")!;
const shelf = document.getElementById("shelf")!;
const list = document.getElementById("list")!;
const status = document.getElementById("status")!;
const filename = document.getElementById("name")!;
const title = document.getElementById("title")!;
const message = document.getElementById("message")!;
const signer = document.getElementById("signer")!;
const preview = document.getElementById("preview")!;
const main = document.querySelector("main")!;
const intro = document.getElementById("intro")!;
const toggle = document.getElementById("toggle")!;
const evidence = document.querySelector<HTMLDetailsElement>("#evidence")!;
const narrow = matchMedia("(max-width: 51rem)");
const readingList = new ReadingList(
  file => checkFile(file, { expectedFingerprint: EXPECTED_FINGERPRINT }),
  beginSelection,
  displayResult,
);

function fingerprint(hex: string): string {
  return hex.match(/.{1,4}/g)!.join(" ");
}
document.getElementById("expected")!.textContent = fingerprint(EXPECTED_FINGERPRINT);

function showList(show: boolean): void {
  const visible = show && readingList.files.length > 0;
  shelf.hidden = !visible;
  toggle.setAttribute("aria-expanded", String(visible));
  if (visible) list.querySelector("[aria-current]")?.scrollIntoView({block: "nearest"});
}

toggle.addEventListener("click", () => {
  showList(!!shelf.hidden);
  if (!shelf.hidden) list.querySelector<HTMLButtonElement>("[aria-current]")?.focus();
});
shelf.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    showList(false);
    toggle.focus();
  }
});
narrow.addEventListener("change", () => showList(!narrow.matches && readingList.files.length > 1));

function row(file: File, index: number): HTMLLIElement {
  const item = document.createElement("li");
  const open = document.createElement("button");
  open.className = "open";
  const number = document.createElement("span");
  number.textContent = String(index + 1);
  const name = document.createElement("bdi");
  name.textContent = file.name;
  open.append(number, name);
  open.addEventListener("click", event => {
    void readingList.open(index);
    if (narrow.matches) showList(false);
    if (narrow.matches || event.detail === 0) input.focus();
  });

  const remove = document.createElement("button");
  remove.className = "remove";
  remove.textContent = "×";
  remove.setAttribute("aria-label", `Remove file ${index + 1}, ${file.name}`);
  remove.title = "Remove from list";
  remove.addEventListener("click", () => {
    const changingPage = readingList.active === index;
    void readingList.remove(index);
    if (!changingPage) updateList(); // Opening a neighbor already updates the list.
    if (changingPage && narrow.matches && readingList.files.length) {
      showList(false);
      input.focus();
      return;
    }
    const neighbor = list.children[Math.min(index, list.childElementCount - 1)];
    (shelf.hidden ? input : neighbor?.querySelector<HTMLButtonElement>(".open") ?? input).focus();
  });
  item.append(open, remove);
  return item;
}

function updateList(): void {
  const { files, active } = readingList;
  const count = files.length;
  const previous = list.childElementCount;
  main.classList.toggle("reading", !!count);
  intro.hidden = !!count;
  toggle.hidden = !count;
  document.getElementById("choose-label")!.textContent = count ? "Add files" : "Choose files";
  document.getElementById("count")!.textContent = String(count);
  document.getElementById("current")!.hidden = !count;
  document.getElementById("position")!.textContent = count > 1 ? `${active + 1} of ${count} · ` : "";
  // Keep the buttons and keyboard focus in place when just switching pages.
  if (list.childElementCount !== count) {
    list.replaceChildren();
    for (const [index, file] of files.entries()) list.append(row(file, index));
  }
  list.querySelector("[aria-current]")?.removeAttribute("aria-current");
  const current = list.children[active]?.querySelector(".open");
  current?.setAttribute("aria-current", "true");
  if (count <= 1 || count > previous) showList(!narrow.matches && count > 1);
  else if (!shelf.hidden) current?.scrollIntoView({block: "nearest"});
}

function report(state: "idle" | "checking" | "verified" | "blocked" | "failed",
                heading: string, detail: string, key?: string): void {
  status.dataset.state = state;
  title.textContent = heading;
  message.textContent = detail;
  document.getElementById("withheld")!.hidden = state !== "failed" && state !== "blocked";
  signer.textContent = key ? fingerprint(key) : "";
  const matched = key === EXPECTED_FINGERPRINT;
  document.getElementById("expected-label")!.textContent = matched ? "Signing key · Matches expected key" : "Expected key";
  document.getElementById("verified-key")!.hidden = !key || matched;
  evidence.open = !!key && !matched;
}

function beginSelection(file?: File): void {
  preview.replaceChildren();
  filename.textContent = file?.name ?? "";
  updateList();
  if (file) report("checking", "Checking signature…", "The page will stay hidden until all checks pass.");
  else report("idle", "", "");
}

function displayResult(result: FileCheck): void {
  const key = result.signerFingerprint;
  if (result.verdict !== "AUTHENTIC") {
    report("failed", result.heading ?? "File not verified", result.recovery ?? result.reason, key);
    return;
  }
  const view = readingView(result.payload);
  if (!view.allowed) {
    report("blocked", "Display blocked", "Valid signature from the expected signer. " + view.reason +
      " Ask the publisher for a self-contained reading copy.", key);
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
         "Offline view · Local styles · Links disabled", key);
}

input.addEventListener("change", () => {
  const files = Array.from(input.files ?? []);
  input.value = "";
  void readingList.add(files);
});
clear.addEventListener("click", () => {
  readingList.clear();
  input.focus();
});
// A tab restored from the browser's page cache must start empty too.
window.addEventListener("pagehide", () => readingList.clear());
