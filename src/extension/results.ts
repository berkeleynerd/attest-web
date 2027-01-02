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

export function presentation(page: PageVerification) {
  const {verdict, signerMismatch} = page.result;
  const copy = page.byteSource === "refetch";
  if (page.pending) return {
    color: "#c9e5ff", badge: "…", title: "Checking signature",
    label: "Checking signature…", explanation: "The result will appear here.",
  };
  if (verdict === "INVALID") {
    const subject = copy ? "Separate copy" : "Page";
    const reason = signerMismatch ? "different signer" : "signature check failed";
    return {
      color: "#f44336", badge: "!", title: subject + " · " + reason,
      label: signerMismatch ? "Different signer" : "Signature check failed",
      explanation: (copy ? "This tab is unverified. " : "") + (signerMismatch
        ? (copy ? "The separate copy" : "This page") + " has a valid signature from a different key than expected."
        : (copy ? "The separate copy" : "The page") + " failed the signature check. Ask the publisher for the original signed file."),
    };
  }
  if (verdict === "AUTHENTIC" && page.byteSource === "exact-response") {
    if (page.responsePolicy?.allowed !== true) return {
      color: "#ffeb3b", badge: "i", title: "Signed body · Display unconfirmed",
      label: "Display unconfirmed",
      explanation: "The expected key signed the page content. We couldn’t confirm how the browser displayed it.",
    };
    return {
      color: "#4caf50", badge: "✓", title: "Page verified · Expected signer",
      label: "Page signature verified",
      explanation: "The page Firefox received was signed by the expected key. It also passed the display checks.",
    };
  }
  if (copy && (verdict === "AUTHENTIC" || verdict === "CRYPTO-VALID")) {
    const matched = verdict === "AUTHENTIC";
    return {
      color: "#ffeb3b", badge: "•", label: "This tab isn’t verified",
      title: matched ? "Separate copy verified · This tab is unverified" : "Separate copy · Signer and tab unconfirmed",
      explanation: matched
        ? "Chrome verified a separate copy signed by the expected key. The page in this tab may differ."
        : "A separate copy has a valid signature. No expected key was selected. The page in this tab may differ.",
    };
  }
  if (verdict === "CRYPTO-VALID" && page.byteSource === "exact-response") return {
    color: "#ffeb3b", badge: "?", title: "Signature valid · Signer unconfirmed",
    label: "Signer unconfirmed", explanation: "The signature is valid. No expected key was selected.",
  };
  const explanation = page.result.cryptoUnavailable ? WEBCRYPTO_UNAVAILABLE
    : page.error ?? "We couldn’t verify this page. If you have the original signed file, you can check it offline.";
  return {color: "#9e9e9e", badge: "", title: "Page unverified · Open offline reader", label: "Page unverified", explanation};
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
