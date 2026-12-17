import { createAuthRequests } from "../../../auth/next-auth-request";
import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "../../../../../packages/auth/e2e-auth";
import { isValidElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Page, {
  metadata,
} from "../../../../../apps/admin/app/(app)/contributions/page";
import PageClient from "../../../../../apps/admin/app/(app)/contributions/page-client";
import { canChooseOrganizationFunds } from "../../../../../apps/admin/app/(app)/contributions/page-access";

async function renderPageClientProps(headers: HeadersInit) {
  const requests = createAuthRequests();

  const request = new Request("http://localhost:3030/contributions", {
    headers,
  });

  request.headers.set("host", "localhost:3030");

  const unexpected = vi
    .fn<typeof fetch>()
    .mockRejectedValue(new Error("Unexpected contributions fetch"));

  vi.stubGlobal("fetch", unexpected);

  let props: unknown;

  await requests.inRequest(request, async () => {
    const element: unknown = await Page();

    expect(isValidElement(element)).toBe(true);

    if (
      !isValidElement(element) ||
      !(element.props instanceof Object) ||
      !("children" in element.props)
    ) {
      throw new TypeError("Expected the contributions page with children");
    }

    const { children } = element.props;
    expect(isValidElement(children)).toBe(true);

    if (!isValidElement(children)) {
      throw new TypeError("Expected a contributions page client");
    }

    expect(children.type).toBe(PageClient);
    props = children.props;

    return new Response(null);
  });
  await requests.settle();
  expect(unexpected).not.toHaveBeenCalled();

  return props;
}

describe("apps/admin/app/(app)/contributions/page auth gate", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("names the browser tab from the same title as the page heading", () => {
    // The root layout's template renders this as "Contributions | Mission
    // Control".
    expect(metadata.title).toBe("Contributions");
  });

  it.each([
    [["admin.reports.view", "admin.gifts.manage"], true],
    [["admin.reports.view"], false],
    [["admin.gifts.manage"], false],
    [[], false],
  ] as const)(
    "offers the organization-funds choice only to a holder of both admin.reports.view and admin.gifts.manage (holding %j: %s)",
    (held, offered) => {
      expect(canChooseOrganizationFunds(true, held)).toBe(offered);
    },
  );

  it("offers no organization-funds choice to an unauthenticated visitor", async () => {
    expect(
      canChooseOrganizationFunds(false, [
        "admin.reports.view",
        "admin.gifts.manage",
      ]),
    ).toBe(false);
    await expect(renderPageClientProps({})).resolves.toMatchObject({
      canChooseOrganizationFunds: false,
      canUseProviderActions: false,
    });
  });

  it("passes the active finance assignment's permissions through the page to the grid", async () => {
    vi.stubEnv("E2E_AUTH_BYPASS", "1");
    const userId = "00000000-0000-4000-8000-000000000001";
    const tenantId = "00000000-0000-4000-8000-000000000002";

    const cookie = await createE2EAuthCookieValue({
      userId,
      tenantId,
      role: "staff",
      profileId: userId,
      memberships: [
        {
          id: "00000000-0000-4000-8000-000000000003",
          tenantId,
          role: "staff",
          staffRole: "finance",
          isTenantAdmin: false,
        },
      ],
    });

    await expect(
      renderPageClientProps({
        cookie: `${E2E_AUTH_COOKIE_NAMES.admin}=${cookie}`,
        "x-asym-role-class": "staff",
      }),
    ).resolves.toMatchObject({
      canChooseOrganizationFunds: true,
      canUseProviderActions: false,
    });
  });
});
