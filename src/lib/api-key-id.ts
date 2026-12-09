import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

// The add-on can run on a self-hosted HTTP origin without SubtleCrypto.
export function apiKeyId(apiKey: string): string {
  return bytesToHex(sha256(utf8ToBytes(apiKey)));
}
