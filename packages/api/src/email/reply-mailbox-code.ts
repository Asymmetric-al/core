import { randomInt } from "node:crypto";

import { currentMailDigest, heldMailDigests } from "./crypto";
import type { KeyedDigest } from "./crypto";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PREFIX = "ASYM";
const LETTERS = 16;

const MISREAD: ReadonlyMap<string, string> = new Map([
  ["I", "1"],
  ["L", "1"],
  ["O", "0"],
]);

const DIGEST_USE = "asym:reply-mailbox-code:v1";

export interface CheckOwner {
  tenantId: string;
  checkId: string;
  actorId: string;
}

export const newMailboxCode = (): string =>
  Array.from({ length: LETTERS }, () =>
    ALPHABET.charAt(randomInt(ALPHABET.length)),
  ).join("");

export const shownMailboxCode = (code: string): string =>
  [PREFIX, ...(code.match(/.{4}/gu) ?? [])].join("-");

export function readMailboxCode(typed: string): string | null {
  const letters = typed
    .toUpperCase()
    .replaceAll(/[^0-9A-Z]/gu, "")
    .replaceAll(/[ILO]/gu, (letter) => MISREAD.get(letter) ?? letter);

  const code = letters.startsWith(PREFIX)
    ? letters.slice(PREFIX.length)
    : letters;

  return code.length === LETTERS && !code.includes("U") ? code : null;
}

const boundTo = ({ tenantId, checkId, actorId }: CheckOwner, code: string) =>
  JSON.stringify([tenantId, checkId, actorId, code]);

export const mailboxCodeDigest = (
  owner: CheckOwner,
  code: string,
): KeyedDigest => currentMailDigest(DIGEST_USE, boundTo(owner, code));

export const mailboxCodeDigests = (
  owner: CheckOwner,
  code: string,
): Record<string, string> =>
  Object.fromEntries(
    heldMailDigests(DIGEST_USE, boundTo(owner, code)).map(
      ({ keyId, digest }) => [keyId, digest.toString("hex")],
    ),
  );
