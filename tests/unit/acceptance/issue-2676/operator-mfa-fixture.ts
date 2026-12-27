import { createHmac } from "node:crypto";
import { assert } from "vitest";
import { readRow } from "../../../fixtures/pg-results";

function base32(secret: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;

  for (const char of secret.replace(/[=]+$/, "").toUpperCase()) {
    const index = alphabet.indexOf(char);

    if (index === -1) {
      throw new Error("the TOTP secret is not base32");
    }

    value = (value << 5) | index;
    bits += 5;

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }

  return Buffer.from(bytes);
}

export function totp(secret: string, at = Date.now()): string {
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac("sha1", base32(secret)).update(step).digest();
  const offset = mac.readUInt8(mac.length - 1) & 0x0f;
  const code = mac.readUInt32BE(offset) & 0x7f_ff_ff_ff;

  return String(code % 1_000_000).padStart(6, "0");
}

export function claims(token: string) {
  const payload = token.split(".")[1];
  assert(payload !== undefined);

  return readRow(
    JSON.parse(Buffer.from(payload, "base64url").toString("utf-8")),
  );
}
