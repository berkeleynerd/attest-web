export type Verdict = "AUTHENTIC" | "CRYPTO-VALID" | "INVALID" | "UNKNOWN" | "EXPIRED" | "REVOKED";

export interface Evidence {
  format: string;
  version: number;
  created_utc?: string;
  signed_prefix: {
    length: number;
    sha256?: string;
    sha512?: string;
  };
  signatures: Signature[];
  tool?: {
    name: string;
    version: string;
  };
}

export interface Signature {
  kind: string;
  profile?: string;
  armor: string;
}

export interface VerifyResult {
  verdict: Verdict;
  /** A required WebCrypto operation is missing or unsupported. */
  cryptoUnavailable?: true;
  /** The signature named a key that was absent from the local key set. */
  keyUnavailable?: true;
  /** Set only when the signature verified with a known but unexpected key. */
  signerMismatch?: true;
  evidence?: Evidence;
  signerFingerprint?: string;
  payloadLength?: number;
  hashMatch?: boolean;
}
