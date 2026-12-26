// @vitest-environment jsdom

import "next/dist/server/node-environment-baseline";
import {
  cleanup,
  fireEvent,
  render as mount,
  screen,
} from "@testing-library/react";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SupportContactsPage from "../../../../../../apps/admin/app/(app)/support/contacts/page";
import SupportTicketLoading from "../../../../../../apps/admin/app/(app)/support/tickets/[id]/loading";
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

import { resolveAsyncElement } from "../../../../helpers/resolve-async-element";
import type { ReactNode } from "react";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import {
  sessionCookie,
  withRequestStore,
} from "../../../../../../packages/api/tests/unit/next-request-store";

const userId = "00000000-0000-4000-8000-0000000000a1";
const tenantId = "00000000-0000-4000-8000-000000000001";
const assignmentId = "00000000-0000-4000-8000-000000000010";
const stamp = "2026-04-15T08:00:00.000Z";

const router = {
  bfcacheId: "tickets",
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
};

let failure: Error | null;
let missing: { code: string; message: string } | null;

let assignment: {
  assignedTo: string | null;
  assignedToName: string | null;
} | null;

let resolved = false;

const transport = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const key = `${request.method} ${url.pathname}`;

    if (url.origin !== "http://127.0.0.1:54321") {
      throw new Error("Unexpected origin");
    }

    switch (key) {
      case "GET /auth/v1/user": {
        return Response.json({
          id: userId,
          email: "staff@example.test",
          aud: "authenticated",
          app_metadata: {},
          user_metadata: {},
          created_at: stamp,
        });
      }

      case "GET /rest/v1/profiles": {
        return Response.json({ id: "profile-1" });
      }

      case "POST /rest/v1/rpc/current_user_assignments": {
        resolved = true;

        return Response.json([
          {
            id: assignmentId,
            user_id: userId,
            tenant_id: tenantId,
            role: "staff",
            staff_role: "development",
            is_tenant_admin: true,
            updated_at: stamp,
          },
        ]);
      }

      case "GET /rest/v1/support_contacts":
      case "GET /rest/v1/support_tickets": {
        if (
          url.searchParams.get("tenant_id") !== `eq.${tenantId}` ||
          request.headers.get("x-asym-tenant") !== tenantId ||
          request.headers.get("x-asym-assignment") !== assignmentId
        ) {
          throw new Error("Wrong request scope");
        }

        if (missing) {
          return Response.json(missing, { status: 404 });
        }

        if (assignment && url.pathname === "/rest/v1/support_tickets") {
          return Response.json([
            {
              id: "ticket-db-id",
              public_id: "SUP-1",
              tenant_id: tenantId,
              queue_id: "donor_care",
              status: "open",
              subject: "Address change",
              priority: "normal",
              assigned_to_profile_id: assignment.assignedTo,
              channel: "email",
              summary: "Please update my mailing address.",
              created_by: userId,
              contact_id: null,
              contact_name_snapshot: null,
              contact_email_snapshot: null,
              tags: [],
              follow_up_at: null,
              created_at: stamp,
              updated_at: stamp,
            },
          ]);
        }

        return Response.json([]);
      }

      case "POST /rest/v1/rpc/support_member_names": {
        return Response.json(
          assignment?.assignedToName
            ? [{ first_name: assignment.assignedToName, last_name: null }]
            : [],
        );
      }

      default: {
        throw new Error(`Unexpected request: ${key}`);
      }
    }
  },
);

function supportRequest(path: string) {
  return new NextRequest(path, {
    headers: {
      host: "localhost",
      "x-asym-role-class": "staff",
      cookie: `sb-127-auth-token=${sessionCookie()}`,
    },
  });
}

function callRoute<T>(url: string, run: (incoming: NextRequest) => Promise<T>) {
  const incoming = supportRequest(url);

  return withRequestStore(incoming, () => run(incoming));
}

function page<T>(read: () => Promise<T>) {
  const incoming = supportRequest("http://localhost/support/tickets");

  return withRequestStore(incoming, async () => {
    const store = workUnitAsyncStorage.getStore();

    if (store?.type !== "request") {
      throw new Error("Expected request store");
    }

    if (!failure) {
      return await read();
    }

    const requestHeaders = store.headers;
    const original = new Headers(incoming.headers);
    vi.spyOn(requestHeaders, "get").mockImplementation((name: string) => {
      if (failure && resolved && name === "host") {
        throw failure;
      }

      return original.get(name);
    });

    return await read();
  });
}

function render(children: ReactNode) {
  return mount(
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value="/support/tickets">
        {children}
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

beforeEach(() => {
  resolved = false;
  failure = null;
  missing = null;
  assignment = null;
  vi.stubGlobal("fetch", transport);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type === "rejected") {
      throw result.value;
    }
  }
});

describe("Support tickets, detail, and contacts outage vs empty states", () => {
  it("keeps ticket navigation available while the private detail loads", () => {
    render(<SupportTicketLoading />);
    expect(
      screen.getByRole("status", { name: "Loading ticket" }).textContent,
    ).toContain("Loading ticket");
    expect(
      screen.getByRole("link", { name: "Tickets" }).getAttribute("href"),
    ).toContain("/support/tickets");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("returns 503 on missing-table errors across support API routes and reserves 200/404 for successful empty reads", async () => {
    const missingTable = {
      code: "PGRST205",
      message:
        "Could not find the table 'public.support_tickets' in the schema cache",
    };

    missing = missingTable;

    const listErr = await callRoute(
      "http://localhost/api/admin/support/tickets",
      (incoming) => getSupportTicketsRoute(incoming),
    );

    expect(listErr.status).toBe(503);

    const detailErr = await callRoute(
      "http://localhost/api/admin/support/tickets/SUP-1",
      (incoming) =>
        getSupportTicketRoute(incoming, {
          params: Promise.resolve({ id: "SUP-1" }),
        }),
    );

    expect(detailErr.status).toBe(503);

    const summaryErr = await callRoute(
      "http://localhost/api/admin/support",
      (incoming) => getSupportSummaryRoute(incoming),
    );

    expect(summaryErr.status).toBe(503);

    missing = null;

    const listEmpty = await callRoute(
      "http://localhost/api/admin/support/tickets",
      (incoming) => getSupportTicketsRoute(incoming),
    );

    expect(listEmpty.status).toBe(200);
    await expect(listEmpty.json()).resolves.toEqual([]);

    const detailNotFound = await callRoute(
      "http://localhost/api/admin/support/tickets/SUP-404",
      (incoming) =>
        getSupportTicketRoute(incoming, {
          params: Promise.resolve({ id: "SUP-404" }),
        }),
    );

    expect(detailNotFound.status).toBe(404);
  });

  it("renders a retryable error state on SupportTicketsPage instead of an empty table when loading fails", async () => {
    failure = new ApiHttpError(
      503,
      "Support tickets are temporarily unavailable. Try again.",
    );

    render(
      await page(() =>
        SupportTicketsPage({ searchParams: Promise.resolve({}) }),
      ),
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/unavailable|couldn’t be loaded/i);
    expect(screen.queryByText(/No support tickets yet/i)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("shows a read-only request summary with routes back to tickets and the inbox", async () => {
    assignment = { assignedTo: null, assignedToName: null };
    render(
      await page(() =>
        SupportTicketDetailPage({
          params: Promise.resolve({ id: "SUP-1" }),
        }),
      ),
    );

    expect(screen.getByRole("alert").textContent).toContain("View only");
    expect(
      screen
        .getByRole("link", { name: "Back to tickets" })
        .getAttribute("href"),
    ).toBe("/support/tickets");
    expect(
      screen.getByRole("link", { name: "Inbox" }).getAttribute("href"),
    ).toBe("/support");
    expect(screen.getByText("Request summary")).toBeTruthy();
    expect(screen.getByText("Please update my mailing address.")).toBeTruthy();
    expect(screen.queryByText("Thread summary")).toBeNull();
    expect(screen.queryByText("Latest activity")).toBeNull();
  });

  it("shows each ticket detail once with its label and keeps the ticket number visible", async () => {
    assignment = { assignedTo: null, assignedToName: null };
    render(
      await page(() =>
        SupportTicketDetailPage({
          params: Promise.resolve({ id: "SUP-1" }),
        }),
      ),
    );

    expect(screen.getByText(/SUP-1/)).toBeTruthy();

    for (const [label, value] of [
      ["Status", "Open"],
      ["Priority", "Normal"],
      ["Track", "Donor Care"],
      ["Follow-up", "Not scheduled"],
    ] as const) {
      expect(screen.getByText(value, { exact: false })).toBe(
        screen.getByText(label).nextElementSibling,
      );
    }
  });

  it.each([
    ["staff-1", "Ada", "Assigned to Ada."],
    ["staff-1", null, "A teammate is assigned. Name unavailable."],
    [null, null, "Unassigned."],
  ])(
    "shows the assignment for %s and %s",
    async (assignedTo, assignedToName, message) => {
      assignment = { assignedTo, assignedToName };
      render(
        await page(() =>
          SupportTicketDetailPage({
            params: Promise.resolve({ id: "SUP-1" }),
          }),
        ),
      );
      expect(screen.getByText("Assignment and tags")).toBeTruthy();
      expect(screen.getByText(`${message} Tags: none.`)).toBeTruthy();
    },
  );

  it("says once that no ticket with that number was found in this organization, and leads back to the tickets", async () => {
    render(
      await page(() =>
        SupportTicketDetailPage({
          params: Promise.resolve({ id: "SUP-404" }),
        }),
      ),
    );

    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Support ticket not found",
      }),
    ).toBeTruthy();
    expect(
      screen.getAllByText("No ticket SUP-404 was found in this organization."),
    ).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(
      /data set|Missing ticket|does not exist|could not be found/i,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Back to tickets" })
        .getAttribute("href"),
    ).toMatch(/\/support\/tickets$/);
  });

  it("renders a retryable error state on SupportTicketDetailPage instead of Not found when loading fails", async () => {
    failure = new ApiHttpError(
      503,
      "This support ticket is temporarily unavailable. Try again.",
    );

    render(
      await page(() =>
        SupportTicketDetailPage({
          params: Promise.resolve({ id: "SUP-99" }),
        }),
      ),
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/unavailable|couldn’t be loaded/i);
    expect(screen.queryByText(/not found/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("renders a retryable error state on SupportContactsPage instead of empty contacts when loading fails", async () => {
    failure = new ApiHttpError(
      503,
      "Support contacts are temporarily unavailable. Try again.",
    );

    const element = SupportContactsPage({
      searchParams: Promise.resolve({}),
    });

    render(await page(() => resolveAsyncElement(element)));

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/unavailable|couldn’t be loaded/i);
    expect(screen.queryByText(/No saved contacts yet/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("still propagates 403 authorization failures instead of masking them as transient errors", async () => {
    failure = new ApiHttpError(403, "Forbidden.");

    await expect(
      page(() => SupportTicketsPage({ searchParams: Promise.resolve({}) })),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("renders a filter validation state keeping the filter form on HTTP 400 instead of masking it as temporary unavailability", async () => {
    const oversizedSearch = "a".repeat(130);

    render(
      await page(() =>
        SupportTicketsPage({
          searchParams: Promise.resolve({ search: oversizedSearch }),
        }),
      ),
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/invalid ticket filters/i);
    expect(alert.textContent).not.toMatch(/temporarily unavailable/i);
    expect(
      screen.getByRole("search", { name: /filter tickets/i }),
    ).toBeTruthy();
    expect(
      screen.getByLabelText<HTMLInputElement>(/search tickets/i).value,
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

    failure = new ApiHttpError(400, "Bad request");
    await expect(
      page(() =>
        SupportTicketDetailPage({ params: Promise.resolve({ id: "bad" }) }),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});

const supportPages = [
  [
    "the new ticket page",
    async () => await resolveAsyncElement(NewSupportTicketPage()),
  ],
  [
    "the tickets page",
    async () => await SupportTicketsPage({ searchParams: Promise.resolve({}) }),
  ],
  [
    "a ticket's page",
    async () =>
      await SupportTicketDetailPage({
        params: Promise.resolve({ id: "SUP-1" }),
      }),
  ],
  [
    "the contacts page",
    async () =>
      await resolveAsyncElement(
        SupportContactsPage({ searchParams: Promise.resolve({}) }),
      ),
  ],
] as const;

describe.each(supportPages)(
  "the load-error contract of %s",
  (_page, renderPage) => {
    afterEach(cleanup);

    it.each([
      ["access denied (403)", new ApiHttpError(403, "Forbidden.")],
      ["not found (404)", new ApiHttpError(404, "Missing")],
      ["a conflict (409)", new ApiHttpError(409, "Changed")],
    ])(
      "hands %s to the route's error boundary: trying again would not change it",
      async (_answer, error) => {
        failure = error;
        await expect(page(renderPage)).rejects.toBe(error);
      },
    );

    it.each([
      ["a time-out (408)", new ApiHttpError(408, "Timeout")],
      ["a rate limit (429)", new ApiHttpError(429, "Limited")],
      ["an Auth provider outage (503)", new SessionUnavailableError()],
    ])("shows the retryable state for %s", async (_answer, error) => {
      failure = error;
      render(await page(renderPage));
      expect(screen.getByRole("alert").textContent).toMatch(
        /couldn’t be loaded/i,
      );
      router.refresh.mockClear();
      fireEvent.click(screen.getByRole("button", { name: /try again/i }));
      expect(router.refresh).toHaveBeenCalledOnce();
    });
  },
);
