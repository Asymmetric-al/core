import { describe, expect, it } from "vitest";

import {
  extractEmailAddress,
  isBareMailbox,
} from "../../../../../packages/api/src/email/address";

describe("AL-2681 P3b-2b fix 2: one parser for an address in a header-style value: the last bracket group with only white space after it, else one bare mailbox, else nothing", () => {
  it.each([
    ['"Evil <other@example.org>" <real@example.org>', "real@example.org"],
    ["Evil <other@example.org> <Real@Example.org>  ", "real@example.org"],
    ["Name <real@example.org>", "real@example.org"],
    ["Real@Example.org", "real@example.org"],
    ["  real@example.org\t", "real@example.org"],
  ])("reads %j as %j", (value, address) => {
    expect(extractEmailAddress(value)).toBe(address);
  });

  it.each([
    "Evil <other@example.org> real@example.org",
    "<other@example.org> trailing",
    "real@example.org, other@example.org",
    "Name <not an address>",
    "Name <>",
    "real@localhost",
    "",
    "   ",
  ])("reads nothing from %j", (value) => {
    expect(extractEmailAddress(value)).toBeNull();
  });

  it.each([
    "user@exämple.org",
    "user@exam!ple.org",
    "user@exa_mple.org",
    "user@sub.example。org",
    "us。er@example.org",
    "us‍er@example.org",
    "user⁠@example.org",
    "​user@example.org",
    "user@example.org​",
  ])(
    "AL-2681 P3b-2b fix 15 (s): refuses %j: domain labels are ASCII letters, digits and hyphens, with no format character or ideographic full stop anywhere",
    (value) => {
      expect(isBareMailbox(value)).toBe(false);
    },
  );

  it.each([
    "user@xn--exmple-cua.org",
    "user@sub-1.example.org",
    "user@123.example.org",
  ])("AL-2681 P3b-2b fix 15 (s): accepts %j", (value) => {
    expect(isBareMailbox(value)).toBe(true);
  });

  it("reads nothing from a value that is not text", () => {
    expect(extractEmailAddress(42)).toBeNull();
    expect(extractEmailAddress(null)).toBeNull();
    expect(extractEmailAddress(["real@example.org"])).toBeNull();
  });
});

describe("AL-2681 P3b-2a fix 1: a recipient is one bare mailbox, one rule for every sender", () => {
  it.each([
    "x<blocked@example.com>",
    "<blocked@example.com>",
    "blocked@example.com>",
    "Name blocked@example.com",
    "a,b@example.com",
    "blocked@example.com,other@example.com",
    "a;b@example.com",
    '"a"@example.com',
    '"a b"@example.com',
    "a(b)@example.com",
    "a:b@example.com",
    "a\\b@example.com",
    "a[b]@example.com",
    " blocked@example.com",
    "blocked@example.com\n",
    "a\tb@example.com",
    "a\u0000b@example.com",
    "a\u007fb@example.com",
    "a\u00a0b@example.com",
    "x@y@example.com",
    "@example.com",
    "blocked@",
    "blocked",
    "blocked@example",
    "blocked@.com",
    "blocked@example.",
    "",
  ])("refuses %j", (value) => {
    expect(isBareMailbox(value)).toBe(false);
  });

  it.each([
    "blocked@example.com",
    "Donor@Example.org",
    "o'brien@example.com",
    "a.b+c@sub.example.org",
    "a*b@example.test",
    "a%b@example.test",
    "a_b@example.test",
    "josé@example.org",
  ])("accepts %j", (value) => {
    expect(isBareMailbox(value)).toBe(true);
  });

  it.each([
    "ｕser@example.test",
    "ﬁle@example.test",
    "user@ｅxample.test",
    "user⁵@example.test",
    "josé@example.org",
  ])("refuses %j, which compatibility normalization would change", (value) => {
    expect(isBareMailbox(value)).toBe(false);
  });
});
