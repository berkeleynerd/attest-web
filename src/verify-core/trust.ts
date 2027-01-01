export const EXPECTED_FINGERPRINT = "A7BC32B2F3CD42A1920C28A5FF6243929AE05FD8";

export const TRUSTED_KEYS: Record<string, string> = {
  // Operator-confirmed Ed25519 signing key.
  [EXPECTED_FINGERPRINT]: "d691dd3b661ba2e75a62456f88f8bb7bf6fbd0f1877e09214b88cc31fd8b897d",
};

export function getTrustedKeyHex(fingerprintHex: string): string | undefined {
  return TRUSTED_KEYS[fingerprintHex.toUpperCase()];
}
