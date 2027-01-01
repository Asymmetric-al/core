import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { saveAddressSetupSchema } from "../../../../../../packages/api/src/admin/support-hub/address-setup-schemas";

const save = (publicAddress: string | null, path: string | null = "existing") =>
  saveAddressSetupSchema.safeParse({
    requestId: randomUUID(),
    setupId: null,
    expectedRevision: null,
    inboxId: null,
    path,
    publicAddress,
    mailService: null,
  });

const problemOf = (publicAddress: string) =>
  save(publicAddress).error?.issues.map(({ path, message }) => ({
    path,
    message,
  }));

describe("the address an administrator types", () => {
  it.each([
    ["  donorcare@harbor.example ", "donorcare@harbor.example"],
    ["Donor.Care+Gifts@Harbor.EXAMPLE", "Donor.Care+Gifts@harbor.example"],
    ["care@münchen.example", "care@xn--mnchen-3ya.example"],
  ])("reads %s as one mailbox and joins it with no other", (typed, address) => {
    expect(save(typed).data?.publicAddress).toBe(address);
  });

  it("keeps an empty field empty", () => {
    expect(save("   ").data?.publicAddress).toBeNull();
    expect(save(null).data?.publicAddress).toBeNull();
  });

  it.each([
    [
      "care@harbor.example, help@harbor.example",
      "Enter one email address, without spaces or commas.",
    ],
    [
      "care@harbor.example help@harbor.example",
      "Enter one email address, without spaces or commas.",
    ],
    [
      "Donor Care <care@harbor.example>",
      "Enter only the address, without a name or brackets.",
    ],
    [
      "josé@harbor.example",
      "Support Hub can’t use this address yet. The part before the @ can only have the letters a to z, numbers and signs such as a dot or a plus.",
    ],
    ["care", "Enter a full email address, such as care@example.org."],
    [
      "care@harbor",
      "Check the part after the @. It should look like example.org.",
    ],
    [
      "care@192.0.2.1",
      "Check the part after the @. It should look like example.org.",
    ],
    [
      "ca..re@harbor.example",
      "Check the part before the @. It can’t start or end with a dot, or have two dots together.",
    ],
    [`${"a".repeat(65)}@harbor.example`, "This address is too long."],
  ])("says what to correct in %s", (typed, message) => {
    expect(problemOf(typed)).toStrictEqual([
      { path: ["publicAddress"], message },
    ]);
  });

  it("asks for the choice before an address", () => {
    expect(save("care@harbor.example", null).error?.issues).toMatchObject([
      { path: ["path"], message: "Choose which address you want to use." },
    ]);
  });
});
