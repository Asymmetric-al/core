import { randomInt } from "node:crypto";

const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";
const SYMBOLS = "!#$%&*+-.=?@^_~";
const EVERY = LOWER + UPPER + DIGITS + SYMBOLS;
const LENGTH = 64;

const pick = (set: string) => set.charAt(randomInt(set.length));

export function unkeptPassword(): string {
  const chars = [pick(LOWER), pick(UPPER), pick(DIGITS), pick(SYMBOLS)];

  while (chars.length < LENGTH) {
    chars.push(pick(EVERY));
  }

  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    const current = chars[i];
    const swap = chars[j];

    if (current !== undefined && swap !== undefined) {
      chars[i] = swap;
      chars[j] = current;
    }
  }

  return chars.join("");
}
