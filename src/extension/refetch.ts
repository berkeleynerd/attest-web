import { RESPONSE_BYTE_LIMIT, REFETCH_TIMEOUT_MS } from "./limits";

async function readResponse(response: Response, signal: AbortSignal, limit: number): Promise<Uint8Array> {
  signal.throwIfAborted();
  if (!response.ok) throw new Error("Re-fetch did not return a successful response.");
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, {once: true});
  let finished = false;
  try {
    // A header can reject a response early, but cannot establish its size:
    // it may be absent, inaccurate, or describe compressed transfer bytes.
    const declared = response.headers.get("Content-Length");
    if (declared && /^\d+$/.test(declared.trim()) && Number(declared) > limit) {
      throw new Error("Re-fetch exceeded the response byte limit.");
    }
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
      signal.throwIfAborted();
      const {done, value} = await reader.read();
      signal.throwIfAborted();
      if (done) { finished = true; break; }
      length += value.byteLength;
      if (length > limit) throw new Error("Re-fetch exceeded the response byte limit.");
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!finished) cancel();
    reader.releaseLock();
  }
}

// One read per tab. Navigation tokens still control verdict attribution after
// reading finishes; aborting here releases network/stream work while it is live.
export class Refetches {
  private pending = new Map<number, AbortController>();
  // The native Chrome worker fetch requires its WorkerGlobalScope receiver.
  constructor(private fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
              private limit = RESPONSE_BYTE_LIMIT,
              private timeoutMs = REFETCH_TIMEOUT_MS) {}

  cancel(tabId: number): void {
    this.pending.get(tabId)?.abort();
    this.pending.delete(tabId);
  }

  async read(tabId: number, url: string): Promise<Uint8Array> {
    this.cancel(tabId);
    const controller = new AbortController();
    this.pending.set(tabId, controller);
    const timer = setTimeout(() => controller.abort(new DOMException("Re-fetch timed out.", "TimeoutError")), this.timeoutMs);
    try {
      const response = await this.fetcher(url, {cache: "no-store", redirect: "error", signal: controller.signal});
      return await readResponse(response, controller.signal, this.limit);
    } catch (error) {
      controller.abort(error);
      throw error;
    } finally {
      clearTimeout(timer);
      if (this.pending.get(tabId) === controller) this.pending.delete(tabId);
    }
  }
}
