import { describe, expect, it } from "vitest";

import {
  MAILBOX_POLICY,
  normalizeDomain,
  normalizeMailbox,
} from "../../../../packages/email/mailbox";

const local64 = "a".repeat(64);
const label63 = "b".repeat(63);

describe("the identity of one mailbox", () => {
  it.each([
    ["care@example.org", "care@example.org"],
    ["Care.Team+Prayer@Example.ORG", "Care.Team+Prayer@example.org"],
    ["o'brien_1@mail.example.org", "o'brien_1@mail.example.org"],
    ["a!#$%&'*+/=?^`{|}~-b@example.org", "a!#$%&'*+/=?^`{|}~-b@example.org"],
    ["care@123.example.org", "care@123.example.org"],
    [`${local64}@example.org`, `${local64}@example.org`],
    [`care@${label63}.org`, `care@${label63}.org`],
  ])("keeps the person's part of %s as it is", (typed, identity) => {
    expect(normalizeMailbox(typed)).toBe(identity);
  });

  it("does not treat similar mailboxes as one", () => {
    const spellings = [
      "first.last@gmail.com",
      "firstlast@gmail.com",
      "firstlast+news@gmail.com",
      "FirstLast@gmail.com",
    ];

    expect(new Set(spellings.map(normalizeMailbox)).size).toBe(4);
  });

  it.each([
    ["care@münchen.example.org", "care@xn--mnchen-3ya.example.org"],
    ["care@MÜNCHEN.example.org", "care@xn--mnchen-3ya.example.org"],
    ["care@mu\u0308nchen.example.org", "care@xn--mnchen-3ya.example.org"],
    ["care@XN--MNCHEN-3YA.example.org", "care@xn--mnchen-3ya.example.org"],
    ["care@straße.example.org", "care@xn--strae-oqa.example.org"],
    ["care@한국.example.org", "care@xn--3e0b707e.example.org"],
  ])("gives the international name in %s one form", (typed, identity) => {
    expect(normalizeMailbox(typed)).toBe(identity);
  });

  it.each([
    "Care.Team+Prayer@Example.ORG",
    "care@MÜNCHEN.example.org",
    "care@straße.example.org",
  ])("gives the same answer when %s is asked twice", (typed) => {
    const identity = normalizeMailbox(typed);

    expect(identity === null ? null : normalizeMailbox(identity)).toBe(
      identity,
    );
    expect(identity).not.toBeNull();
  });

  it("names the policy a saved identity was made under", () => {
    expect(MAILBOX_POLICY).toBe("mailbox/1");
  });
});

describe("what is not one mailbox", () => {
  it.each([
    ["nothing", ""],
    ["no person", "@example.org"],
    ["no domain", "care@"],
    ["no @", "care"],
    ["a second @", "care@team@example.org"],
    ["a display name", "Care <care@example.org>"],
    ["brackets", "<care@example.org>"],
    ["two addresses", "care@example.org,other@example.org"],
    ["two addresses with a space", "care@example.org other@example.org"],
    ["a group", "Team: care@example.org;"],
    ["a link", "mailto:care@example.org"],
    ["a comment", "care(team)@example.org"],
    ["a leading space", " care@example.org"],
    ["a trailing line break", "care@example.org\n"],
    ["a header of its own", "care@example.org\r\nBcc: other@example.org"],
    ["a tab", "ca\tre@example.org"],
    ["a null character", "ca\u0000re@example.org"],
    ["two dots together", "care..team@example.org"],
    ["a first dot", ".care@example.org"],
    ["a last dot", "care.@example.org"],
    ["a person's part over 64 characters", `a${local64}@example.org`],
  ])("refuses %s", (_reason, typed) => {
    expect(normalizeMailbox(typed)).toBeNull();
  });

  it.each([
    ["a quoted person's part", '"care team"@example.org'],
    ["a person's part outside plain ASCII", "josé@example.org"],
    ["a full-width person's part", "ｃare@example.org"],
    ["an invisible character", "ca\u200Dre@example.org"],
  ])("refuses %s, which is not supported yet", (_reason, typed) => {
    expect(normalizeMailbox(typed)).toBeNull();
  });

  it.each([
    ["one label", "care@localhost"],
    ["an empty label", "care@example..org"],
    ["a final dot", "care@example.org."],
    ["an underscore", "care@exa_mple.org"],
    ["a leading hyphen", "care@-example.org"],
    ["a trailing hyphen", "care@example-.org"],
    ["a label over 63 characters", `care@b${label63}.org`],
    ["more than 254 characters", `care@${`${label63}.`.repeat(4)}org`],
    ["an IP address", "care@192.0.2.1"],
    ["a short IP address", "care@0x7f.1"],
    ["an address literal", "care@[192.0.2.1]"],
    ["an IPv6 literal", "care@[IPv6:2001:db8::1]"],
    ["a port", "care@example.org:25"],
    ["a path", "care@example.org/other"],
    ["an escaped character", "care@%65xample.org"],
  ])("refuses a domain with %s", (_reason, typed) => {
    expect(normalizeMailbox(typed)).toBeNull();
  });

  it.each([
    ["full-width letters", "care@ｅxample.org"],
    ["a joined letter pair", "care@ﬁeld.example.org"],
    ["another kind of dot", "care@example\u3002org"],
    ["a soft hyphen", "care@exam\u00ADple.org"],
    ["an invisible joiner", "care@exam\u200Dple.org"],
    ["mixed writing directions", "care@אa.example.org"],
    ["an encoded name that means nothing", "care@xn--a.example.org"],
    ["an encoded symbol", "care@xn--orh.example.org"],
    ["an encoded capital", "care@xn--M-kfa.example.org"],
    ["a capital with two small forms", "care@ΣΑΣ.example.org"],
  ])("refuses a domain that can be read in two ways: %s", (_reason, typed) => {
    expect(normalizeMailbox(typed)).toBeNull();
  });

  it("takes 254 characters in all and not one more", () => {
    const address = (last: number) =>
      `${local64}@${label63}.${label63}.${"b".repeat(last)}.org`;

    expect(address(57)).toHaveLength(254);
    expect(normalizeMailbox(address(57))).toBe(address(57));
    expect(normalizeMailbox(address(58))).toBeNull();
  });

  it("refuses very long text without working on it", () => {
    expect(normalizeMailbox(`care@${"ü".repeat(100_000)}.org`)).toBeNull();
    expect(normalizeMailbox(`${"a.".repeat(100_000)}@example.org`)).toBeNull();
  });
});

describe("the identity of a domain on its own", () => {
  it.each([
    ["Support.Example.ORG", "support.example.org"],
    ["münchen.example.org", "xn--mnchen-3ya.example.org"],
    ["XN--MNCHEN-3YA.example.org", "xn--mnchen-3ya.example.org"],
  ])("is the one that %s has in a mailbox", (typed, identity) => {
    expect(normalizeDomain(typed)).toBe(identity);
    expect(normalizeMailbox(`care@${typed}`)).toBe(`care@${identity}`);
  });

  it.each([
    ["nothing", ""],
    ["one word", "localhost"],
    ["a closing dot", "example.org."],
    ["a mailbox", "care@example.org"],
    ["a link", "https://example.org"],
    ["a path", "example.org/support"],
    ["a port", "example.org:25"],
    ["a space", " example.org"],
    ["a wildcard", "*.example.org"],
    ["an address of a machine", "192.0.2.1"],
    ["a name that is too long", `${"a.".repeat(127)}org`],
    ["very long text", "a.".repeat(100_000)],
  ])("does not exist for %s", (_name, typed) => {
    expect(normalizeDomain(typed)).toBeNull();
  });
});
