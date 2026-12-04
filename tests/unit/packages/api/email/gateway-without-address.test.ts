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

  it("leaves a text with no address as it is, and passes no text through", () => {
    expect(withoutAddress("The provider did not answer")).toBe(
      "The provider did not answer",
    );
    expect(withoutAddress(null)).toBeNull();
    expect(withoutAddress(undefined)).toBeNull();
  });
});
