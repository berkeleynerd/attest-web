import { verify, type VerifyOptions } from "../../verify-core/index";
import type { Verdict } from "../../verify-core/types";
import { RESPONSE_BYTE_LIMIT } from "../limits";
import { WEBCRYPTO_UNAVAILABLE } from "../results";

export type FileCheck =
  | { verdict: "AUTHENTIC"; signerFingerprint: string; payload: Uint8Array }
  | { verdict: Exclude<Verdict, "AUTHENTIC">; reason: string; signerFingerprint?: string };

export async function checkFile(
  file: Pick<File, "name" | "size" | "arrayBuffer">,
  options: VerifyOptions,
): Promise<FileCheck> {
  const { name, size } = file;
  if (!name.toLowerCase().endsWith(".html")) {
    return { verdict: "UNKNOWN", reason: "Choose an .html or .attest.html file." };
  }
  if (!Number.isSafeInteger(size) || size <= 0 || size > RESPONSE_BYTE_LIMIT) {
    return { verdict: "UNKNOWN", reason: "Choose a nonempty file up to 16 MiB." };
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return { verdict: "UNKNOWN", reason: "Could not read the selected file." };
  }
  if (bytes.byteLength !== size) {
    return { verdict: "UNKNOWN", reason: "The file size changed while reading. Select it again." };
  }

  const { verdict, signerFingerprint, signerMismatch, payloadLength, cryptoUnavailable, keyUnavailable } = await verify(bytes, options);
  if (cryptoUnavailable) return { verdict: "UNKNOWN", reason: WEBCRYPTO_UNAVAILABLE };
  if (verdict === "AUTHENTIC") {
    const expected = options.expectedFingerprint?.replace(/\s/g, "").toUpperCase();
    if (!signerFingerprint || signerFingerprint !== expected ||
        payloadLength === undefined || !Number.isSafeInteger(payloadLength) ||
        payloadLength < 0 || payloadLength >= size) {
      return { verdict: "UNKNOWN", reason: "Could not confirm the signer or signed bytes." };
    }
    // Keep the exact verified prefix from this read. Display policy runs separately.
    return { verdict, signerFingerprint, payload: bytes.subarray(0, payloadLength) };
  }
  if ((verdict === "CRYPTO-VALID" || signerMismatch) && signerFingerprint) {
    return { verdict, signerFingerprint, reason: signerMismatch
      ? "The signature is valid, but the signing key differs from the expected key."
      : "The signature is valid, but no expected signer was selected." };
  }
  // Other results may include an unverified fingerprint from the signature packet.
  if (verdict === "INVALID") return { verdict, reason: "The file failed the signature check." };
  if (keyUnavailable) return { verdict, reason: "The public key for this signature is unavailable." };
  return { verdict, reason: "No readable signature was found in this file." };
}
