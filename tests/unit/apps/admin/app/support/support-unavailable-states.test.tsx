// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveAsyncElement } from "../../../../helpers/resolve-async-element";

import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  loadSupportTicketList: vi.fn(),
  loadSupportTicketDetail: vi.fn(),
  loadSupportContacts: vi.fn(),
  refresh: vi.fn(),
  getAuthContext: vi.fn(),
  createRequestSessionClient: vi.fn(),
  fromMock: vi.fn(),
}));

vi.mock("@asym/api/admin/support/loaders", () => ({
  loadSupportTicketList: mocks.loadSupportTicketList,
  loadSupportTicketDetail: mocks.loadSupportTicketDetail,
  loadSupportContacts: mocks.loadSupportContacts,
}));

vi.mock("@asym/auth/tenant-navigation", () => ({
  TenantLink: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children?: ReactNode;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  useRoutePathname: () => "/support/tickets",
  useTenantRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: mocks.getAuthContext,
}));

vi.mock("@asym/api/shared/request-session-client", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../../../../packages/api/src/shared/request-session-client")
  >()),
  createRequestSessionClient: mocks.createRequestSessionClient,
  requestCarriesSupabaseSession: () => true,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: () => ({
    log: vi.fn(),
    logRequired: vi.fn(),
  }),
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({
  captureError: vi.fn(),
}));

import SupportContactsPage from "../../../../../../apps/admin/app/(app)/support/contacts/page";
import SupportTicketDetailPage from "../../../../../../apps/admin/app/(app)/support/tickets/[id]/page";
import SupportTicketsPage from "../../../../../../apps/admin/app/(app)/support/tickets/page";
import { GET as getSupportSummaryRoute } from "../../../../../../packages/api/src/admin/support/index";
import { GET as getSupportTicketRoute } from "../../../../../../packages/api/src/admin/support/ticket";
import { GET as getSupportTicketsRoute } from "../../../../../../packages/api/src/admin/support/tickets";
import { ApiHttpError } from "../../../../../../packages/api/src/shared/http-errors";
import { membershipsForRole } from "../../../../../fixtures/auth-memberships";

function makeQuery(result: unknown) {
  const query: Record<string, ReturnType<typeof vi.fn>> & {
    then?: PromiseLike<unknown>["then"];
  } = {
    eq: vi.fn(() => query),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
    order: vi.fn(() => query),
    or: vi.fn(() => query),
    select: vi.fn(() => query),
  };
  query.then = (onFulfilled, onRejected) =>
    Promise.resolve(result).then(onFulfilled, onRejected);
  return query;
}

describe("Support tickets, detail, and contacts outage vs empty states", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const tenantId = "00000000-0000-4000-8000-000000000001";
    mocks.getAuthContext.mockResolvedValue({
      isAuthenticated: true,
      userId: "user-1",
      profileId: "profile-1",
      tenantId,
      role: "admin",
      memberships: membershipsForRole("admin", tenantId),
      assignment: {
        assignmentId: "00000000-0000-4000-8000-000000000010",
        userId: "user-1",
        tenantId,
        membershipRole: "staff",
        staffRole: "operations",
        isTenantAdmin: true,
        revision: "1",
      },
    });
    mocks.createRequestSessionClient.mockResolvedValue({
      from: mocks.fromMock,
      rpc: vi.fn(),
    });
  });

  afterEach(cleanup);

  it("returns 503 on missing-table errors across support API routes and reserves 200/404 for successful empty reads", async () => {
    const missingTable = {
      code: "PGRST205",
      message:
        "Could not find the table 'public.support_tickets' in the schema cache",
    };
    mocks.fromMock.mockImplementation(() =>
      makeQuery({ data: null, error: missingTable }),
    );

    const listErr = await getSupportTicketsRoute(
      new NextRequest("http://localhost/api/admin/support/tickets"),
    );
    expect(listErr.status).toBe(503);

    const detailErr = await getSupportTicketRoute(
      new NextRequest("http://localhost/api/admin/support/tickets/SUP-1"),
      { params: Promise.resolve({ id: "SUP-1" }) },
    );
    expect(detailErr.status).toBe(503);

    const summaryErr = await getSupportSummaryRoute(
      new NextRequest("http://localhost/api/admin/support"),
    );
    expect(summaryErr.status).toBe(503);

    mocks.fromMock.mockImplementation(() =>
      makeQuery({ data: [], error: null }),
    );
    const listEmpty = await getSupportTicketsRoute(
      new NextRequest("http://localhost/api/admin/support/tickets"),
    );
    expect(listEmpty.status).toBe(200);
    expect(await listEmpty.json()).toEqual([]);

    mocks.fromMock.mockImplementation(() =>
      makeQuery({ data: null, error: null }),
    );
    const detailNotFound = await getSupportTicketRoute(
      new NextRequest("http://localhost/api/admin/support/tickets/SUP-404"),
      { params: Promise.resolve({ id: "SUP-404" }) },
    );
    expect(detailNotFound.status).toBe(404);
  });

  it("renders a retryable error state on SupportTicketsPage instead of an empty table when loading fails", async () => {
    mocks.loadSupportTicketList.mockRejectedValue(
      new ApiHttpError(
        503,
        "Support tickets are temporarily unavailable. Try again.",
      ),
    );

    render(await SupportTicketsPage({ searchParams: Promise.resolve({}) }));

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/unavailable|couldn’t be loaded/i);
    expect(screen.queryByText(/No support tickets yet/i)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("renders a retryable error state on SupportTicketDetailPage instead of Not found when loading fails", async () => {
    mocks.loadSupportTicketDetail.mockRejectedValue(
      new ApiHttpError(
        503,
        "This support ticket is temporarily unavailable. Try again.",
      ),
    );

    render(
      await SupportTicketDetailPage({
        params: Promise.resolve({ id: "SUP-99" }),
      }),
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/unavailable|couldn’t be loaded/i);
    expect(screen.queryByText(/not found/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("renders a retryable error state on SupportContactsPage instead of empty contacts when loading fails", async () => {
    mocks.loadSupportContacts.mockRejectedValue(
      new ApiHttpError(
        503,
        "Support contacts are temporarily unavailable. Try again.",
      ),
    );

    const element = SupportContactsPage({
      searchParams: Promise.resolve({}),
    });
    render((await resolveAsyncElement(element)) as ReactNode);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/unavailable|couldn’t be loaded/i);
    expect(screen.queryByText(/No saved contacts yet/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("still propagates 403 authorization failures instead of masking them as transient errors", async () => {
    mocks.loadSupportTicketList.mockRejectedValue(
      new ApiHttpError(403, "Forbidden."),
    );

    await expect(
      SupportTicketsPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toMatchObject({ status: 403 });
  });
});
