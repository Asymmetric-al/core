import { describe, expect, it } from "vitest";

import { unkeptPassword } from "../../../packages/api/src/auth/unkept-password";

const SYMBOLS = /[!@#$%^&*()_+\-=[\]{};':"|<>?,./`~]/;

describe("AL-2671 N4 2c item 32: a password nobody keeps meets any rule set the provider may be given", () => {
  it("is 64 characters, within the provider's 72-byte limit, and always holds a lower-case letter, an upper-case letter, a digit and one of the provider's symbols", () => {
    const seen = new Set<string>();

    for (let i = 0; i < 2000; i += 1) {
      const value = unkeptPassword();
      seen.add(value);
      expect(value).toHaveLength(64);
      expect(Buffer.byteLength(value)).toBeLessThanOrEqual(72);
      expect(value).toMatch(/[a-z]/);
      expect(value).toMatch(/[A-Z]/);
      expect(value).toMatch(/[0-9]/);
      expect(value).toMatch(SYMBOLS);
      expect(value).toMatch(/^[\u0021-\u007E]+$/);
    }

    expect(seen.size).toBe(2000);
  });
});
