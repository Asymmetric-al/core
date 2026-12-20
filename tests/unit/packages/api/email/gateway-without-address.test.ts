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

describe("AL-2681 P3b-2a fix 3: withoutAddress leaves no address with an apostrophe and no link", () => {
  it("removes an address with an apostrophe in or around its local part, leaving no usable part of it", () => {
    const scrubbed = withoutAddress(
      "Refused x'@example.com, 'x@example.com' and o'brien@example.com for this send",
    );

    expect(scrubbed).toBe(
      "Refused [address], [address]' and [address] for this send",
    );
    expect(scrubbed).not.toMatch(/@|example\.com|brien|x'/);
  });

  it("removes a link with its selector and verifier, with or without its scheme", () => {
    for (const text of [
      "Could not deliver https://staff.example.test/auth/link/SELECTOR42abc#v1.VERIFIER42xyz to the provider",
      "Could not deliver HTTP://staff.example.test/auth/link/SELECTOR42abc#v1.VERIFIER42xyz",
      "Could not deliver staff.example.test/auth/link/SELECTOR42abc#v1.VERIFIER42xyz",
    ]) {
      const scrubbed = withoutAddress(text);
      expect(scrubbed).toContain("[link]");
      expect(scrubbed).not.toMatch(/SELECTOR42abc|VERIFIER42xyz|auth\/link/);
    }

    expect(
      withoutAddress(
        "Could not deliver https://staff.example.test/auth/link/SELECTOR42abc#v1.VERIFIER42xyz to the provider",
      ),
    ).toBe("Could not deliver [link] to the provider");
  });
});
