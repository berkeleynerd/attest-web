import { verify, type VerifyOptions } from "../../verify-core/index";
import type { Verdict } from "../../verify-core/types";
import { RESPONSE_BYTE_LIMIT } from "../limits";
import { WEBCRYPTO_UNAVAILABLE } from "../results";

export type FileCheck =
  | { verdict: "AUTHENTIC"; signerFingerprint: string; payload: Uint8Array }
  | { verdict: Exclude<Verdict, "AUTHENTIC">; reason: string; heading?: string; recovery?: string; signerFingerprint?: string };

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
    return { verdict: "UNKNOWN", reason: "Could not read this file. Check that it is still available and select it again." };
  }
  if (bytes.byteLength !== size) {
    return { verdict: "UNKNOWN", reason: "The file size changed while reading. Select it again." };
  }

  const { verdict, signerFingerprint, signerMismatch, payloadLength, cryptoUnavailable, keyUnavailable } = await verify(bytes, options);
  if (cryptoUnavailable) return { verdict: "UNKNOWN", heading: "Verification unavailable", reason: WEBCRYPTO_UNAVAILABLE + " Try an up-to-date browser." };
  if (verdict === "AUTHENTIC") {
    const expected = options.expectedFingerprint?.replace(/\s/g, "").toUpperCase();
    if (!signerFingerprint || signerFingerprint !== expected ||
        payloadLength === undefined || !Number.isSafeInteger(payloadLength) ||
        payloadLength < 0 || payloadLength >= size) {
      return { verdict: "UNKNOWN", reason: "Could not confirm the signer or signed bytes. Ask for the original signed file." };
    }
    // Keep the exact verified prefix from this read. Display policy runs separately.
    return { verdict, signerFingerprint, payload: bytes.subarray(0, payloadLength) };
  }
  if ((verdict === "CRYPTO-VALID" || signerMismatch) && signerFingerprint) {
    return { verdict, signerFingerprint, heading: signerMismatch ? "Different signer" : "Signer unconfirmed", reason: signerMismatch
      ? "The signature is valid, but the signing key differs from the one you expected. Confirm the key independently with the publisher."
      : "The signature is valid, but no expected signer was selected. Check the expected fingerprint before opening this file." };
  }
  // Other results may include an unverified fingerprint from the signature packet.
  if (verdict === "INVALID") return {
    verdict, heading: "Signature check failed",
    reason: "The file failed the signature check.",
    recovery: "This file may have changed or been damaged. Ask the publisher for an original signed copy.",
  };
  if (keyUnavailable) return {
    verdict, heading: "Public key unavailable",
    reason: "This reader lacks the public key for this signature. Confirm the expected key with the publisher.",
  };
  return { verdict, heading: "No readable signature", reason: "No readable signature was found in this file.",
    recovery: "Ask the publisher for the original signed HTML file." };
}
