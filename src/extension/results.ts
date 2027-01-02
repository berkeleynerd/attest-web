import type { VerifyResult } from "../verify-core/types";
import type { ResponsePolicy } from "./response-policy";

export type ByteSource = "exact-response" | "refetch" | "unavailable";
export interface PageVerification {
  url: string;
  byteSource: ByteSource;
  result: VerifyResult;
  pending?: boolean;
  checkId?: string;
  responsePolicy?: ResponsePolicy;
  error?: string;
}

export const WEBCRYPTO_UNAVAILABLE = "This browser lacks the WebCrypto support needed to verify this document.";

export function presentation(page: PageVerification): { color: string; label: string; explanation: string; badge: string; title: string } {
  if (page.pending) return {color: "#c9e5ff", badge: "…", title: "Checking signature", label: "CHECKING", explanation: "Verification is still in progress."};
  if (page.result.verdict === "INVALID") {
    const subject = page.byteSource === "refetch" ? "Separate copy" : "Page";
    const reason = page.result.signerMismatch ? "different signer" : "signature check failed";
    return {color: "#f44336", badge: "!", title: subject + " · " + reason,
      label: "INVALID", explanation: "The signature or expected signing key did not verify."};
  }
  if (page.result.verdict === "AUTHENTIC" && page.byteSource === "exact-response") {
    if (page.responsePolicy?.allowed !== true) {
      const reason = page.responsePolicy?.reason ?? "The delivered response headers could not be checked.";
      return {color: "#ffeb3b", badge: "i", title: "Signed body · Display unconfirmed", label: "BODY VERIFIED", explanation: `The signed body verifies against the expected key. ${reason} The displayed content has not been authenticated.`};
    }
    return {color: "#4caf50", badge: "✓", title: "Page verified · Expected signer", label: "AUTHENTIC", explanation: "The delivered UTF-8 page body verifies against the expected signing key, and its response passed the display-header checks."};
  }
  if (["AUTHENTIC", "CRYPTO-VALID"].includes(page.result.verdict) && page.byteSource === "refetch") {
    const title = page.result.verdict === "AUTHENTIC"
      ? "Separate copy verified · This tab is unverified"
      : "Separate copy · Signer and tab unconfirmed";
    return {color: "#ffeb3b", badge: "•", title, label: "RE-FETCH VERIFIED", explanation: "A separate response verifies. The displayed page has not been authenticated."};
  }
  if (page.result.verdict === "CRYPTO-VALID" && page.byteSource === "exact-response") {
    return {color: "#ffeb3b", badge: "?", title: "Signature valid · Signer unconfirmed", label: "CRYPTO-VALID", explanation: "The delivered bytes verify, but no expected signing key was selected."};
  }
  const explanation = page.result.cryptoUnavailable ? WEBCRYPTO_UNAVAILABLE
    : page.error ?? "No verified response is available for this page.";
  return {color: "#9e9e9e", badge: "", title: "Page unverified · Open offline reader", label: "UNKNOWN", explanation};
}

// Comparing documents ignores only fragments. Never reuse a result for another URL.
export function documentURL(url: string): string {
  const parsed = new URL(url);
  parsed.hash = "";
  return parsed.href;
}

export class Results {
  private current = new Map<number, {token: object; page: PageVerification}>();
  begin(tabId: number, url: string, pending = false): object {
    const token = {};
    // A popup needs a serializable identity even across same-URL reloads
    // and extension worker restarts. The local token still guards writes.
    const page: PageVerification = {url, byteSource: "unavailable", result: {verdict: "UNKNOWN"}};
    if (pending) {
      page.pending = true;
      page.checkId = crypto.randomUUID();
    }
    this.current.set(tabId, {token, page});
    return token;
  }
  finish(tabId: number, token: object, page: PageVerification): boolean {
    const current = this.current.get(tabId);
    if (current?.token !== token) return false;
    const {checkId} = current.page;
    this.current.set(tabId, {token, page: checkId ? {...page, checkId} : page});
    return true;
  }
  get(tabId: number, url: string): PageVerification | undefined {
    const page = this.current.get(tabId)?.page;
    return page && documentURL(page.url) === documentURL(url) ? page : undefined;
  }
  remove(tabId: number): void { this.current.delete(tabId); }
}
