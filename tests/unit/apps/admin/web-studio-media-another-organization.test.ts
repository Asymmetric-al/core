import { describe, expect, it } from "vitest";

import { isAnotherOrganizationRefusal } from "../../../../apps/admin/src/cms/another-organization";

describe("the Web Studio media endpoints recognise a record write refused for another organization", () => {
  it.each([
    "The media row 4f9c0e3a-1d2b-4c5d-8e7f-0a1b2c3d4e5f belongs to another organization.",
    "The media row 4f9c0e3a belongs to another organization.",
    "The media row 4f9c0e3a belongs to another organization than the one this step acts for",
  ])(
    "treats an Error saying %j as a refusal for another organization",
    (message) => {
      expect(isAnotherOrganizationRefusal(new Error(message))).toBe(true);
    },
  );

  it.each([
    ["an unrelated failure", new Error("database down")],
    [
      "the phrase in another case",
      new Error("The media row x Belongs To Another Organization."),
    ],
    [
      "a phrase cut short",
      new Error("The media row x belongs to another organisation."),
    ],
    ["half the phrase", new Error("Another organization owns this media row.")],
  ])(
    "does not treat %s as a refusal for another organization, so the endpoint rethrows it",
    (_name, error) => {
      expect(isAnotherOrganizationRefusal(error)).toBe(false);
    },
  );

  it.each([
    ["a thrown string", "The media row x belongs to another organization."],
    [
      "a plain object with the message",
      { message: "The media row x belongs to another organization." },
    ],
    ["null", null],
    ["undefined", undefined],
  ])(
    "does not treat %s as a refusal, since only an Error carries the refusal",
    (_name, thrown) => {
      expect(isAnotherOrganizationRefusal(thrown)).toBe(false);
    },
  );
});
