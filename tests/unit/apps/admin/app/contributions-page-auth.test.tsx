import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getAuthContextMock, hasContextCapabilityMock } = vi.hoisted(() => ({
  getAuthContextMock: vi.fn(),
  hasContextCapabilityMock: vi.fn(),
}));

type PageAuth = {
  email: string | null;
  isAuthenticated: boolean;
  memberships: unknown[];
  profileId: string | null;
  role: string | null;
  tenantId: string | null;
  userId: string | null;
};

let page: typeof import("../../../../../apps/admin/app/(app)/contributions/page");

function unauthenticatedContext(): PageAuth {
  return {
    email: null,
    isAuthenticated: false,
    memberships: [],
    profileId: null,
    role: null,
    tenantId: null,
    userId: null,
  };
}

function authenticatedContext(): PageAuth {
  return {
    email: "finance@example.com",
    isAuthenticated: true,
    memberships: [],
    profileId: "profile_1",
    role: "admin",
    tenantId: "tenant_1",
    userId: "user_1",
  };
}

async function renderPageClientProps() {
  const element: unknown = await page.default();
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

  return children.props;
}

describe("apps/admin/app/(app)/contributions/page auth gate", () => {
  beforeEach(async () => {
    vi.resetModules();
    getAuthContextMock.mockReset();
    hasContextCapabilityMock.mockReset();

    vi.doMock("@asym/auth/context", () => ({
      getAuthContext: getAuthContextMock,
      hasContextCapability: hasContextCapabilityMock,
    }));
    page =
      await import("../../../../../apps/admin/app/(app)/contributions/page");
  });

  it("names the browser tab from the same title as the page heading", () => {
    // The root layout's template renders this as "Contributions | Mission
    // Control".
    expect(page.metadata.title).toBe("Contributions");
  });

  it.each([
    [["admin.reports.view", "admin.gifts.manage"], true],
    [["admin.reports.view"], false],
    [["admin.gifts.manage"], false],
    [[], false],
  ] as const)(
    "offers the organization-funds choice only to a holder of both admin.reports.view and admin.gifts.manage (holding %j: %s)",
    async (held, offered) => {
      const auth = authenticatedContext();
      getAuthContextMock.mockResolvedValue(auth);
      hasContextCapabilityMock.mockImplementation(
        (_context: unknown, capability: string) =>
          held.some((item) => item === capability),
      );

      const props = await renderPageClientProps();

      expect(props).toHaveProperty("canChooseOrganizationFunds", offered);
    },
  );

  it("offers no organization-funds choice to an unauthenticated visitor", async () => {
    getAuthContextMock.mockResolvedValue(unauthenticatedContext());
    hasContextCapabilityMock.mockReturnValue(true);

    const props = await renderPageClientProps();

    expect(props).toHaveProperty("canChooseOrganizationFunds", false);
  });
});
