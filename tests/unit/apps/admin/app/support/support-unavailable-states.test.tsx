// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadSupportTicketList: vi.fn(),
  loadSupportTicketDetail: vi.fn(),
  loadSupportTicketIntake: vi.fn(),
  loadSupportContacts: vi.fn(),
  refresh: vi.fn(),
  getAuthContext: vi.fn(),
  createRequestSessionClient: vi.fn(),
  fromMock: vi.fn(),
}));

vi.mock("@asym/api/admin/support/loaders", () => ({
  loadSupportTicketList: mocks.loadSupportTicketList,
  loadSupportTicketDetail: mocks.loadSupportTicketDetail,
  loadSupportTicketIntake: mocks.loadSupportTicketIntake,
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
  ...(await importOriginal<Record<string, unknown>>()),
  getAuthContext: mocks.getAuthContext,
}));

vi.mock("@asym/api/shared/request-session-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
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
import NewSupportTicketPage from "../../../../../../apps/admin/app/(app)/support/tickets/new/page";
import SupportTicketsPage from "../../../../../../apps/admin/app/(app)/support/tickets/page";
import {
  isSupportQueryValidationError,
  shouldRethrowSupportLoadError,
} from "../../../../../../apps/admin/features/support-hub/components/workspace/support-load-error";
import { GET as getSupportSummaryRoute } from "../../../../../../packages/api/src/admin/support/index";
import { GET as getSupportTicketRoute } from "../../../../../../packages/api/src/admin/support/ticket";
import { GET as getSupportTicketsRoute } from "../../../../../../packages/api/src/admin/support/tickets";
import { ApiHttpError } from "../../../../../../packages/api/src/shared/http-errors";
import { SessionUnavailableError } from "../../../../../../packages/auth/provider-answer";
import { membershipsForRole } from "../../../../../fixtures/auth-memberships";
import { resolveAsyncElement } from "../../../../helpers/resolve-async-element";

import type { ReactNode } from "react";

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

    const missingTableQuery = () =>
      makeQuery({ data: null, error: missingTable });

    mocks.fromMock.mockImplementation(missingTableQuery);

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

    const emptyListQuery = () => makeQuery({ data: [], error: null });
    mocks.fromMock.mockImplementation(emptyListQuery);

    const listEmpty = await getSupportTicketsRoute(
      new NextRequest("http://localhost/api/admin/support/tickets"),
    );

    expect(listEmpty.status).toBe(200);
    await expect(listEmpty.json()).resolves.toEqual([]);

    const emptyDetailQuery = () => makeQuery({ data: null, error: null });
    mocks.fromMock.mockImplementation(emptyDetailQuery);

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
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it.each([
    ["staff-1", "Ada", "Ada is responsible for the next response."],
    ["staff-1", null, "A teammate is assigned. Name unavailable."],
    [null, null, "No one is assigned to respond."],
  ])(
    "shows the assignment for %s and %s",
    async (assignedTo, assignedToName, message) => {
      mocks.loadSupportTicketDetail.mockResolvedValueOnce({
        contacts: [],
        queues: [],
        ticket: {
          id: "SUP-1",
          queueId: "questions",
          status: "open",
          subject: "Address change",
          priority: "normal",
          assignedTo,
          assignedToName,
          tags: [],
        },
      });
      render(
        await SupportTicketDetailPage({
          params: Promise.resolve({ id: "SUP-1" }),
        }),
      );
      expect(
        screen.getByText("Latest activity").nextElementSibling?.textContent,
      ).toBe(`${message} Tags: none.`);
    },
  );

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
    expect(mocks.refresh).toHaveBeenCalledOnce();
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
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("still propagates 403 authorization failures instead of masking them as transient errors", async () => {
    mocks.loadSupportTicketList.mockRejectedValue(
      new ApiHttpError(403, "Forbidden."),
    );

    await expect(
      SupportTicketsPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("renders a filter validation state keeping the filter form on HTTP 400 instead of masking it as temporary unavailability", async () => {
    const oversizedSearch = "a".repeat(130);
    mocks.loadSupportTicketList.mockRejectedValue(
      new ApiHttpError(400, "Invalid support ticket query."),
    );

    render(
      await SupportTicketsPage({
        searchParams: Promise.resolve({ search: oversizedSearch }),
      }),
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/invalid ticket filters/i);
    expect(alert.textContent).not.toMatch(/temporarily unavailable/i);
    expect(
      screen.getByRole("search", { name: /filter tickets/i }),
    ).toBeTruthy();
    expect(
      (screen.getByLabelText(/search tickets/i) as HTMLInputElement).value,
    ).toBe(oversizedSearch);
    expect(
      screen.getByRole("link", { name: /reset filters/i }).getAttribute("href"),
    ).toBe("/support/tickets");
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
  });

  it("classifies 4xx validation/client errors separately from retryable 5xx/availability load errors", async () => {
    expect(
      isSupportQueryValidationError(new ApiHttpError(400, "Bad query")),
    ).toBe(true);
    expect(
      isSupportQueryValidationError(new ApiHttpError(422, "Invalid")),
    ).toBe(true);
    expect(isSupportQueryValidationError(new ApiHttpError(503, "Down"))).toBe(
      false,
    );

    expect(
      shouldRethrowSupportLoadError(new ApiHttpError(400, "Bad query")),
    ).toBe(true);
    expect(shouldRethrowSupportLoadError(new ApiHttpError(401, "Unauth"))).toBe(
      true,
    );
    expect(shouldRethrowSupportLoadError(new ApiHttpError(403, "Denied"))).toBe(
      true,
    );
    expect(
      shouldRethrowSupportLoadError(new ApiHttpError(404, "Missing")),
    ).toBe(true);
    expect(
      shouldRethrowSupportLoadError(new ApiHttpError(422, "Invalid")),
    ).toBe(true);
    expect(
      shouldRethrowSupportLoadError(new ApiHttpError(408, "Timeout")),
    ).toBe(false);
    expect(
      shouldRethrowSupportLoadError(new ApiHttpError(429, "Limited")),
    ).toBe(false);
    expect(shouldRethrowSupportLoadError(new ApiHttpError(503, "Down"))).toBe(
      false,
    );
    expect(shouldRethrowSupportLoadError(new Error("ECONNRESET"))).toBe(false);

    mocks.loadSupportTicketDetail.mockRejectedValue(
      new ApiHttpError(400, "Bad request"),
    );
    await expect(
      SupportTicketDetailPage({ params: Promise.resolve({ id: "bad" }) }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

const supportPages = [
  [
    "the new ticket page",
    mocks.loadSupportTicketIntake,
    async () => await resolveAsyncElement(NewSupportTicketPage()),
  ],
  [
    "the tickets page",
    mocks.loadSupportTicketList,
    async () => await SupportTicketsPage({ searchParams: Promise.resolve({}) }),
  ],
  [
    "a ticket's page",
    mocks.loadSupportTicketDetail,
    async () =>
      await SupportTicketDetailPage({
        params: Promise.resolve({ id: "SUP-1" }),
      }),
  ],
  [
    "the contacts page",
    mocks.loadSupportContacts,
    async () =>
      await ((await resolveAsyncElement(
        SupportContactsPage({ searchParams: Promise.resolve({}) }),
      )) as ReactNode),
  ],
] as const;

describe.each(supportPages)(
  "the load-error contract of %s",
  (_page, load, renderPage) => {
    afterEach(cleanup);

    it.each([
      ["access denied (403)", new ApiHttpError(403, "Forbidden.")],
      ["not found (404)", new ApiHttpError(404, "Missing")],
      ["a conflict (409)", new ApiHttpError(409, "Changed")],
    ])(
      "hands %s to the route's error boundary: trying again would not change it",
      async (_answer, error) => {
        load.mockReset().mockRejectedValue(error);
        await expect(renderPage()).rejects.toBe(error);
      },
    );

    it.each([
      ["a time-out (408)", new ApiHttpError(408, "Timeout")],
      ["a rate limit (429)", new ApiHttpError(429, "Limited")],
      ["an Auth provider outage (503)", new SessionUnavailableError()],
    ])("shows the retryable state for %s", async (_answer, error) => {
      load.mockReset().mockRejectedValue(error);
      render(await renderPage());
      expect(screen.getByRole("alert").textContent).toMatch(
        /couldn’t be loaded/i,
      );
      mocks.refresh.mockClear();
      fireEvent.click(screen.getByRole("button", { name: /try again/i }));
      expect(mocks.refresh).toHaveBeenCalledOnce();
    });
  },
);
