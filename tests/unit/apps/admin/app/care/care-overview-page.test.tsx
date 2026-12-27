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

const NO_INTAKES = {
  receives: false,
  has_receiver: false,
  waiting_for_receiver: 0,
  items: [],
  has_more: false,
};

function showDashboard(
  fetchDashboard: () => Promise<Response>,
  fetchIntakes = () => Promise.resolve(Response.json(NO_INTAKES)),
) {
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

    if (url === "/api/admin/member-care/intakes?closed=false") {
      return fetchIntakes();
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

function showDashboardWithClient(fetchDashboard: () => Promise<Response>) {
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

    if (url === "/api/admin/member-care/intakes?closed=false") {
      return Promise.resolve(Response.json(NO_INTAKES));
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

  return client;
}

const SAMPLE_PERSON = {
  nameMissing: false,
  id: "p-1",
  name: "Grace Mwangi",
  initials: "GM",
  location: "Nairobi",
  timezone: "Africa/Nairobi",
  status: "Healthy",
  lastCheckIn: null,
  role: "Field nurse",
  region: "Africa",
  healthSignals: {
    emotional: null,
    spiritual: null,
    physical: null,
    financial: null,
  },
  careGaps: [],
};

const SAMPLE_DASHBOARD = {
  personnel: [SAMPLE_PERSON],
  personnelTotal: 1,
  goals: [],
  activities: [],
  requirements: [],
  lastContacts: {},
};

test("late conversations stay after the worker links with a shortcut before them", async () => {
  const intakes = Promise.withResolvers<Response>();
  showDashboard(
    async () => Response.json(SAMPLE_DASHBOARD),
    () => intakes.promise,
  );

  const worker = await screen.findByRole("link", { name: /Grace Mwangi/ });
  worker.focus();
  intakes.resolve(
    Response.json({
      ...NO_INTAKES,
      receives: true,
      has_receiver: true,
      items: Array.from({ length: 8 }, (_, index) => ({
        id: `00000000-0000-4000-8000-00000000001${index}`,
        subject: `Conversation ${index + 1}`,
        sender_name: null,
        sender_email: "sender@example.test",
        transferred_at: "2026-12-24T10:00:00.000Z",
        last_arrived_at: "2026-12-24T10:00:00.000Z",
        new_reply: false,
        closed_at: null,
        personnel_id: null,
      })),
    }),
  );

  const first = await screen.findByRole("link", { name: /Conversation 1/ });
  const links = screen.getAllByRole("link");
  expect(links.indexOf(first)).toBeGreaterThan(links.indexOf(worker));
  expect(document.activeElement).toBe(worker);

  const jump = screen.getByRole("link", { name: /From Support.*8/ });
  expect(links.indexOf(jump)).toBeLessThan(links.indexOf(worker));
  expect(jump.getAttribute("href")).toBe("#care-support");

  const target = document.querySelector<HTMLElement>("#care-support");

  expect(target?.contains(first)).toBe(true);
  expect(target?.tabIndex).toBe(-1);
});

test("keeps the loaded overview on a transient refresh failure with a retry (ISM-04)", async () => {
  let calls = 0;

  const fetchDashboard = vi.fn(async () => {
    calls++;

    if (calls === 1) {
      return Response.json(SAMPLE_DASHBOARD);
    }

    return Response.json({ error: "Unavailable" }, { status: 503 });
  });

  const client = showDashboardWithClient(fetchDashboard);
  await screen.findByText("Grace Mwangi");
  await client.refetchQueries();
  await screen.findByText(/may be out of date/i);
  expect(screen.getByText("Grace Mwangi")).toBeTruthy();
});

test("withdraws the loaded overview on a later 403 refusal (ISM-04)", async () => {
  let calls = 0;

  const fetchDashboard = vi.fn(async () => {
    calls++;

    if (calls === 1) {
      return Response.json(SAMPLE_DASHBOARD);
    }

    return Response.json({ error: "Denied" }, { status: 403 });
  });

  const client = showDashboardWithClient(fetchDashboard);
  await screen.findByText("Grace Mwangi");
  await client.refetchQueries();
  await waitFor(() => {
    expect(screen.queryByText("Grace Mwangi")).toBeNull();
  });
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
