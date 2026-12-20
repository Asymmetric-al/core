import { beforeEach, describe, expect, it, vi } from "vitest";

const requestHeaders = new Map<string, string>();

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Directly invoking the donation page has no Next request headers. Supply the proxy prefix for the finance address and an empty header set for the unscoped redirect.
vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => requestHeaders.get(name) ?? null,
  }),
}));

const TENANT = "00000000-0000-0000-0000-000000000001";

describe("canonical contribution route", () => {
  beforeEach(() => {
    requestHeaders.clear();
  });

  it("opens the shared contribution detail overlay for a donation id without requiring CRM context", async () => {
    const { default: Page } =
      await import("../../../../../apps/admin/app/(app)/contributions/[contributionId]/page");

    const result = Page({
      params: Promise.resolve({ contributionId: "donation-123" }),
    });

    await expect(result).rejects.toThrow("NEXT_REDIRECT");
    await expect(result).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/contributions?gift=donation-123;307;",
    });
  });

  it("keeps the tenant in the page address (plan 5.2)", async () => {
    requestHeaders.set("x-asym-address-prefix", `/${TENANT}~finance`);

    const { default: Page } =
      await import("../../../../../apps/admin/app/(app)/contributions/[contributionId]/page");

    await expect(
      Page({
        params: Promise.resolve({ contributionId: "donation-123" }),
      }),
    ).rejects.toMatchObject({
      message: "NEXT_REDIRECT",
      digest: `NEXT_REDIRECT;replace;/${TENANT}~finance/contributions?gift=donation-123;307;`,
    });
  });
});
