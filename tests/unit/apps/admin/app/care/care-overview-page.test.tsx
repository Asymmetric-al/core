// @vitest-environment jsdom
import { MCProvider } from "@asym/lib/mission-control/context";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { assert, afterEach, expect, test, vi } from "vitest";

import MemberCareDashboardPage from "../../../../../../apps/admin/app/(app)/care/page-client";

configure({ asyncUtilTimeout: 10_000 });

function showDashboard(fetchDashboard: () => Promise<Response>) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  vi.stubGlobal("fetch", (url: string) => {
    if (url === "/api/auth/session") {
      return Promise.resolve(Response.json({ user: null }));
    }

    if (url === "/api/admin/member-care/emergency-access/reviews") {
      return Promise.resolve(Response.json({ reviews: [] }));
    }

    if (url !== "/api/admin/member-care/dashboard") {
      throw new Error("Unexpected dashboard request");
    }

    return fetchDashboard();
  });
  render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={{
          user: null,
          tenant: null,
          role: "staff",
          capabilities: ["care.access"],
        }}
      >
        <MemberCareDashboardPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("offers one retry for the shared overview and chart request", async () => {
  const fetchDashboard = vi.fn(async () =>
    Response.json({ error: "Unavailable" }, { status: 503 }),
  );

  showDashboard(fetchDashboard);
  await screen.findByRole("alert");
  expect(fetchDashboard).toHaveBeenCalledOnce();
  fetchDashboard.mockClear();
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(fetchDashboard).toHaveBeenCalledOnce());
  expect(screen.queryByText(/No contacts logged/)).toBeNull();
});

test("keeps the chart loading while the overview has no data", () => {
  const wasOnline = onlineManager.isOnline();
  onlineManager.setOnline(false);

  try {
    showDashboard(() => new Promise<Response>(() => {}));
    expect(screen.getByRole("status").textContent).toContain(
      "Loading Contacts logged by week",
    );
    expect(screen.queryByText(/No contacts logged/)).toBeNull();
  } finally {
    cleanup();
    onlineManager.setOnline(wasOnline);
  }
});

test("groups the weekly chart below follow-ups with a consistent card gap", async () => {
  showDashboard(async () =>
    Response.json({
      personnel: [],
      personnelTotal: 0,
      goals: [],
      activities: [],
      requirements: [],
      lastContacts: {},
    }),
  );

  const column = (await screen.findByRole("region", { name: "Follow-up due" }))
    .parentElement;

  assert.isNotNull(column);

  expect(
    column.contains(
      screen.getByRole("heading", { name: "Contacts logged by week" }),
    ),
  ).toBe(true);
  expect(column.classList.contains("gap-6")).toBe(true);
  expect(column.classList.contains("flex-col")).toBe(true);
  expect(
    column.contains(screen.getByRole("heading", { name: "Recent activity" })),
  ).toBe(false);
});

test("keeps the check-in window's number with its unit when the label wraps on phones", async () => {
  showDashboard(async () =>
    Response.json({
      personnel: [],
      personnelTotal: 0,
      goals: [],
      activities: [],
      requirements: [],
      lastContacts: {},
    }),
  );

  const summary = await screen.findByRole("region", {
    name: "Member Care summary",
  });

  const label = within(summary).getByText("Check-ins, last 30 days");

  expect(label.textContent).toBe("Check-ins, last 30\u00A0days");
});
