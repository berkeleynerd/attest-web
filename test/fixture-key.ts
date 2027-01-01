import { readFileSync } from "node:fs";
import { join } from "node:path";

// Only the six ordinary test pages are regenerated with this key.
const key: {fingerprint: string; publicKey: string} = JSON.parse(
  readFileSync(join(__dirname, "fixtures", "public-key.json"), "utf8"),
);
export const fingerprint = key.fingerprint;
export const knownKeys = { [fingerprint]: key.publicKey };
