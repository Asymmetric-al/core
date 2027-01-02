import { describe, expect, it, vi } from "vitest";

import { loadWithLimits } from "../../../../../packages/api/tests/fixtures/cms-capacity";
import { listPublicOrganizationFundsForHost } from "../../../../../packages/api/src/donate/public-organization-funds";
import type { PublicOrganizationFundsRpc } from "../../../../../packages/api/src/donate/public-organization-funds";

const FUND_1 = "11111111-1111-4111-8111-111111111111";
const FUND_2 = "22222222-2222-4222-8222-222222222222";

describe("AL-2681 WP8d PR 1: host-resolved public organization-level funds reader", () => {
  it("uses the project name and note limits for the public giving list", async () => {
    const { listPublicOrganizationFundsForHost: list } = await loadWithLimits(
      [
        ["public.projectNameCharacters", 4],
        ["public.projectNoteCharacters", 5],
      ],
      () =>
        import("../../../../../packages/api/src/donate/public-organization-funds"),
    );

    const rpc = vi.fn<PublicOrganizationFundsRpc>(async () => ({
      data: [
        { id: FUND_1, name: "Camp", public_note: "Longer" },
        { id: FUND_2, name: "Wells", public_note: "Water" },
      ],
      error: null,
    }));

    await expect(list("give.example.test", () => rpc)).resolves.toEqual([
      { id: FUND_1, name: "Camp", publicNote: null },
    ]);
  });

  it("keeps every project in the public giving list while the limit for project names is broken", async () => {
    const { listPublicOrganizationFundsForHost: list } = await loadWithLimits(
      [["public.projectNameCharacters", 0]],
      () =>
        import("../../../../../packages/api/src/donate/public-organization-funds"),
    );

    const rpc = vi.fn<PublicOrganizationFundsRpc>(async () => ({
      data: [
        { id: FUND_1, name: "N".repeat(160), public_note: null },
        { id: FUND_2, name: "N".repeat(161), public_note: null },
      ],
      error: null,
    }));

    await expect(list("give.example.test", () => rpc)).resolves.toEqual([
      { id: FUND_1, name: "N".repeat(160), publicNote: null },
    ]);
  });

  it("returns only safe public display fields (id, name, publicNote) and strips unsafe control/bidi rows", async () => {
    const rpc = vi.fn<PublicOrganizationFundsRpc>(async () => ({
      data: [
        {
          id: FUND_1,
          name: "General Ministry Fund",
          public_note: "Supports core field ministry.",
          description: "INTERNAL CARE SHOULD NEVER PASS",
          restriction_class: "unrestricted",
        },
        {
          id: FUND_2,
          name: "Bad\u202EName",
          public_note: "Valid note",
        },
        {
          id: "33333333-3333-4333-8333-333333333333",
          name: "Relief Fund",
          public_note: "Bad\u0007Note",
        },
      ],
      error: null,
    }));

    const funds = await listPublicOrganizationFundsForHost(
      "give.example.test",
      () => rpc,
    );

    expect(rpc).toHaveBeenCalledWith("list_public_organization_funds", {
      p_host: "give.example.test",
    });
    expect(funds).toEqual([
      {
        id: FUND_1,
        name: "General Ministry Fund",
        publicNote: "Supports core field ministry.",
      },
      {
        id: "33333333-3333-4333-8333-333333333333",
        name: "Relief Fund",
        publicNote: null,
      },
    ]);
  });

  it("counts Unicode characters like the database so 495-char note and 160-char name with emoji stay visible (B1/T4)", async () => {
    const emojiNote495 = `${"a".repeat(489)}${"🙏".repeat(6)}`;
    const emojiName160 = `${"N".repeat(154)}${"🙏".repeat(6)}`;
    const emojiNote501 = `${"b".repeat(495)}${"🙏".repeat(6)}`;
    const emojiName161 = `${"M".repeat(155)}${"🙏".repeat(6)}`;

    expect(emojiNote495.match(/./gsu)).toHaveLength(495);
    expect(emojiNote495).toHaveLength(501);
    expect(emojiName160.match(/./gsu)).toHaveLength(160);
    expect(emojiName160).toHaveLength(166);

    const rpc = vi.fn<PublicOrganizationFundsRpc>(async () => ({
      data: [
        {
          id: FUND_1,
          name: emojiName160,
          public_note: emojiNote495,
        },
        {
          id: FUND_2,
          name: "Fund With Overlong Note",
          public_note: emojiNote501,
        },
        {
          id: "33333333-3333-4333-8333-333333333333",
          name: emojiName161,
          public_note: "Valid note",
        },
      ],
      error: null,
    }));

    const funds = await listPublicOrganizationFundsForHost(
      "give.example.test",
      () => rpc,
    );

    expect(funds).toEqual([
      {
        id: FUND_1,
        name: emojiName160,
        publicNote: emojiNote495,
      },
      {
        id: FUND_2,
        name: "Fund With Overlong Note",
        publicNote: null,
      },
    ]);
  });

  it("fails closed to an empty array on blank host, missing client, RPC error, or malformed data", async () => {
    const rpc = vi.fn<PublicOrganizationFundsRpc>(async () => ({
      data: null,
      error: { message: "boom" },
    }));

    await expect(
      listPublicOrganizationFundsForHost("   ", () => rpc),
    ).resolves.toEqual([]);
    expect(rpc).not.toHaveBeenCalled();

    await expect(
      listPublicOrganizationFundsForHost("give.example.test", () => null),
    ).resolves.toEqual([]);
    await expect(
      listPublicOrganizationFundsForHost("give.example.test", () => rpc),
    ).resolves.toEqual([]);
  });
});
