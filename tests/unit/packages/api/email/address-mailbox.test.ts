import {
  mailboxHeaders,
  invalidMailboxHeaders,
  invalidDomainCharacters,
  validDomainLabels,
  invalidBareMailboxes,
  validBareMailboxes,
  nonNormalizedMailboxes,
  nonTextHeaders,
} from "../../../../fixtures/email-mailboxes";
import { describe, expect, it } from "vitest";

import {
  extractEmailAddress,
  extractEmailName,
  isBareMailbox,
  typedMailbox,
} from "../../../../../packages/api/src/email/address";

describe("AL-2681 P3b-2b fix 2: one parser for an address in a header-style value: the last bracket group with only white space after it, else one bare mailbox, else nothing", () => {
  it.each(mailboxHeaders)("reads %j as %j", (value, address) => {
    expect(extractEmailAddress(value)).toBe(address);
  });

  it.each(invalidMailboxHeaders)("reads nothing from %j", (value) => {
    expect(extractEmailAddress(value)).toBeNull();
  });

  it.each(invalidDomainCharacters)(
    "AL-2681 P3b-2b fix 15 (s): refuses %j: domain labels are ASCII letters, digits and hyphens, with no format character or ideographic full stop anywhere",
    (value) => {
      expect(isBareMailbox(value)).toBe(false);
    },
  );

  it.each(validDomainLabels)(
    "AL-2681 P3b-2b fix 15 (s): accepts %j",
    (value) => {
      expect(isBareMailbox(value)).toBe(true);
    },
  );

  it.each(nonTextHeaders.map((value) => [value] as const))(
    "reads nothing from non-text input %j",
    (value) => {
      expect(extractEmailAddress(value)).toBeNull();
    },
  );
});

describe("AL-2681 P3b-2a fix 1: a recipient is one bare mailbox, one rule for every sender", () => {
  it.each(invalidBareMailboxes)("refuses %j", (value) => {
    expect(isBareMailbox(value)).toBe(false);
  });

  it.each([
    "a@donor-login.invalid",
    "A@Donor-Login.INVALID",
    "0123456789abcdef0123456789abcdef@donor-login.invalid",
  ])(
    "refuses %j: a donor login's generated address is nobody's mailbox (AL-2671)",
    (value) => {
      expect(isBareMailbox(value)).toBe(false);
      expect(typedMailbox(` ${value} `)).toBeNull();
      expect(extractEmailAddress(`Donor <${value}>`)).toBeNull();
    },
  );

  it.each([
    "a@donor-login.invalid.example.org",
    "a@my-donor-login.invalid",
    "donor-login.invalid@example.org",
  ])("accepts %j, which only looks like one (AL-2671)", (value) => {
    expect(isBareMailbox(value)).toBe(true);
  });

  it.each(validBareMailboxes)("accepts %j", (value) => {
    expect(isBareMailbox(value)).toBe(true);
  });

  it.each(nonNormalizedMailboxes)(
    "refuses %j, which compatibility normalization would change",
    (value) => {
      expect(isBareMailbox(value)).toBe(false);
    },
  );
});

describe("the name a person gives beside their address", () => {
  it.each([
    ["Wren Field <wren@example.org>", "Wren Field"],
    ["  Wren   Field\t<Wren@Example.org> ", "Wren   Field"],
    ['"Field, Wren" <wren@example.org>', "Field, Wren"],
    [String.raw`"Wren \"W\" Field" <wren@example.org>`, 'Wren "W" Field'],
  ])("reads %j as %j", (value, name) => {
    expect(extractEmailName(value)).toBe(name);
  });

  it.each([
    "wren@example.org",
    "<wren@example.org>",
    '"" <wren@example.org>',
    '"wren@example.org" <wren@example.org>',
    '"Evil <other@example.org>" <real@example.org>',
    "=?utf-8?Q?Wr=C3=A9n?= <wren@example.org>",
    "Wren Field <not an address>",
    "Wren Field",
    null,
  ])("reads no name from %j", (value) => {
    expect(extractEmailName(value)).toBeNull();
  });
});
