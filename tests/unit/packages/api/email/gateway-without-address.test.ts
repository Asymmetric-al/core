import { describe, expect, it } from "vitest";

import { withoutAddress } from "../../../../../packages/api/src/email/gateway";

describe("AL-2681 P3 F6: withoutAddress takes every address out of an error text", () => {
  it("removes an address whose local part is quoted", () => {
    expect(
      withoutAddress('Invalid `to` field: "a b"@example.org is not valid'),
    ).toBe("Invalid `to` field: [address] is not valid");
  });

  it("removes a quoted local part that holds an @, a comma or an escaped quote", () => {
    expect(withoutAddress('Refused "x@y, z"@example.org for this send')).toBe(
      "Refused [address] for this send",
    );
    expect(withoutAddress('Refused "a\\"b"@example.org for this send')).toBe(
      "Refused [address] for this send",
    );
  });

  it("still removes a plain address and one inside angle brackets", () => {
    expect(
      withoutAddress(
        "Giver <giver@example.test> bounced; also a.b+c@sub.example.org",
      ),
    ).toBe("Giver <[address]> bounced; also [address]");
  });

  it("removes an address whose domain is a bracketed literal", () => {
    expect(withoutAddress("Refused giver@[192.0.2.10] for this send")).toBe(
      "Refused [address] for this send",
    );
    expect(
      withoutAddress("Refused <giver@[IPv6:2001:db8::1]>; and a@[10.0.0.1]."),
    ).toBe("Refused <[address]>; and [address].");
  });

  it("removes an address whose at-sign is URL-encoded, once or twice", () => {
    for (const text of [
      "GET /emails?to=reader%40example.invalid failed",
      "Refused reader%2540example.invalid for this send",
    ]) {
      const scrubbed = withoutAddress(text);
      expect(scrubbed).toContain("[address]");
      expect(scrubbed).not.toMatch(/reader|example\.invalid/);
    }
  });

  it("leaves a text with no address as it is, and passes no text through", () => {
    expect(withoutAddress("The provider did not answer")).toBe(
      "The provider did not answer",
    );
    expect(withoutAddress(null)).toBeNull();
    expect(withoutAddress(undefined)).toBeNull();
  });
});
