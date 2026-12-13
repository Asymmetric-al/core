import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ReactElement, ReactNode } from "react";

const { getAuthContextMock, hasContextCapabilityMock } = vi.hoisted(() => ({
  getAuthContextMock: vi.fn(),
  hasContextCapabilityMock: vi.fn(),
}));

type PageClientProps = {
  canChooseOrganizationFunds?: boolean;
};

type PageComponent = () => Promise<ReactElement>;

type AuthContextShape = {
  email: string | null;
  isAuthenticated: boolean;
  memberships: unknown[];
  profileId: string | null;
  role: string | null;
  tenantId: string | null;
  userId: string | null;
};

let Page: PageComponent;
let pageMetadata: { title?: unknown } | undefined;

function unauthenticatedContext(): AuthContextShape {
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

function authenticatedContext(): AuthContextShape {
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

function assertElement(value: ReactNode): ReactElement {
  expect(isValidElement(value)).toBe(true);

  return value as ReactElement;
}

async function renderPageClientProps(): Promise<PageClientProps> {
  const pageElement = assertElement(await Page());
  const pageChildren = (pageElement.props as { children: ReactNode }).children;
  const pageClientElement = assertElement(pageChildren);

  return pageClientElement.props as PageClientProps;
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
    vi.doMock("../../../../../packages/auth/context", () => ({
      getAuthContext: getAuthContextMock,
      hasContextCapability: hasContextCapabilityMock,
    }));
    vi.doMock(
      "../../../../../apps/admin/app/(app)/contributions/page-client",
      () => ({
        default: () => null,
      }),
    );

    const pageModule =
      (await import("../../../../../apps/admin/app/(app)/contributions/page")) as {
        default: unknown;
        metadata?: { title?: unknown };
      };

    Page = pageModule.default as PageComponent;
    pageMetadata = pageModule.metadata;
  });

  it("names the browser tab from the same title as the page heading", () => {
    // The root layout's template renders this as "Contributions | Mission
    // Control".
    expect(pageMetadata?.title).toBe("Contributions");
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
          (held as readonly string[]).includes(capability),
      );

      const props = await renderPageClientProps();

      expect(props.canChooseOrganizationFunds).toBe(offered);
    },
  );

  it("offers no organization-funds choice to an unauthenticated visitor", async () => {
    getAuthContextMock.mockResolvedValue(unauthenticatedContext());
    hasContextCapabilityMock.mockReturnValue(true);

    const props = await renderPageClientProps();

    expect(props.canChooseOrganizationFunds).toBe(false);
  });
});
