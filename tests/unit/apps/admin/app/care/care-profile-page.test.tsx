// @vitest-environment jsdom

import { PathParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import CareProfilePage from "../../../../../../apps/admin/app/(app)/care/directory/[id]/page-client";

import type {
  MemberCareDetailResponse,
  MemberCarePersonnel,
} from "../../../../../../packages/database/hooks/member-care";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

configure({ asyncUtilTimeout: 10_000 });

const PERSON: MemberCarePersonnel = {
  nameMissing: false,
  id: "p-1",
  name: "Grace Mwangi",
  initials: "GM",
  location: "Nairobi, Kenya",
  timezone: "Africa/Nairobi",
  status: "Needs Attention",
  lastCheckIn: "2026-10-01",
  role: "Field nurse",
  region: "Africa",
  healthSignals: { emotional: 80, spiritual: 70, physical: 60, financial: 50 },
  careGaps: ["Monthly call overdue"],
};

const detail: MemberCareDetailResponse = {
  personnel: PERSON,
  openGoalCount: 0,
  next: {},
  activities: [],
  privateNotes: [],
  goals: [],
  requirements: [],
};

async function renderProfile(
  answer: MemberCareDetailResponse | Error = detail,
  nextPage?: (params: URLSearchParams) => Response,
) {
  const user = { id: "user-1", email: "staff@example.test" };

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const read = vi.fn(async () => {
    if (answer instanceof Error) {
      throw answer;
    }

    return answer.personnel === null
      ? new Response(null, { status: 404 })
      : Response.json(answer);
  });

  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/auth/session") {
      return Response.json({ user });
    }

    if (url === "/api/admin/member-care/directory/p-1") {
      return await read();
    }

    if (nextPage && url.startsWith("/api/admin/member-care/directory/p-1?")) {
      return nextPage(new URL(url, "https://example.test").searchParams);
    }

    throw new Error(`Unexpected request ${url}`);
  });

  const initialState = createMCBootstrapState({
    userId: user.id,
    email: user.email,
    tenantId: "tenant-1",
    role: "staff",
    capabilities: ["care.access"],
  });

  render(
    <QueryClientProvider client={client}>
      <PathParamsContext value={{ id: PERSON.id }}>
        <MCProvider initialState={initialState}>
          <CareProfilePage />
        </MCProvider>
      </PathParamsContext>
    </QueryClientProvider>,
  );

  if (answer instanceof Error) {
    await screen.findByText("Couldn't load this care profile");
  } else if (answer.personnel === null) {
    await screen.findByText("This care profile does not exist");
  } else {
    await screen.findByRole("region", { name: "Details" });
  }

  return read;
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const precedes = (a: Node, b: Node) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("Care profile page", () => {
  it("shows the manual flag, saved cadence and open goals in the care summary", async () => {
    await renderProfile({
      ...detail,
      personnel: {
        ...PERSON,
        manualAttention: true,
        birthDate: "1990-04-12",
      },
      activities: [],
      privateNotes: [],
      openGoalCount: 1,
      goals: [
        {
          id: "g1",
          personnelId: PERSON.id,
          title: "Follow-up",
          status: "active",
        },
        {
          id: "g2",
          personnelId: PERSON.id,
          title: "Check-in",
          status: "completed",
        },
      ],
      requirements: [
        {
          id: "r1",
          personnelId: PERSON.id,
          activityType: "Video Call",
          intervalDays: 7,
        },
      ],
    });
    const details = screen.getByRole("region", { name: "Details" });
    expect(within(details).getByText("Flagged")).toBeTruthy();
    expect(within(details).getByText("Apr 12, 1990")).toBeTruthy();
    expect(within(details).getByText("Video call every 7 days")).toBeTruthy();
    expect(
      within(details).getByText("Open goals").nextElementSibling?.textContent,
    ).toBe("1");
  });

  it("uses the full open-goal count and loads older care plan rows independently before editing schedules", async () => {
    const cursor = {
      before: "2026-04-12T10:00:00.123456+00:00",
      id: "55555555-5555-4555-8555-555555555555",
    };

    const oldGoal = {
      id: "old",
      personnelId: PERSON.id,
      title: "Weekly call",
      status: "active",
    };

    const schedule = {
      id: "s",
      personnelId: PERSON.id,
      activityType: "Check-in",
      intervalDays: 9,
    };

    const requests: URLSearchParams[] = [];
    await renderProfile(
      {
        ...detail,
        personnel: { ...PERSON, careGaps: [] },
        openGoalCount: 1,
        goals: [
          {
            id: "new",
            personnelId: PERSON.id,
            title: "Plan visit",
            status: "completed",
          },
        ],
        requirements: [
          {
            ...schedule,
            id: "r",
            activityType: "Video Call",
            intervalDays: 12,
          },
        ],
        next: { goals: cursor, requirements: cursor },
      },
      (params) => {
        requests.push(params);

        return Response.json({
          items: [params.get("section") === "goals" ? oldGoal : schedule],
          nextCursor: null,
        });
      },
    );
    expect(requests).toHaveLength(0);
    expect(screen.getByText("Open goals").nextElementSibling?.textContent).toBe(
      "1",
    );
    expect(screen.queryByText("No open care needs.")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Care plan" }));
    expect(screen.queryByLabelText("Every (days)")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Load more goals" }));
    await expect(screen.findByText("Weekly call")).resolves.toBeTruthy();
    expect(screen.getByText("Plan visit")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Load more goals" }),
    ).toBeNull();
    expect(screen.getByText("Open goals").nextElementSibling?.textContent).toBe(
      "1",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Load more schedules" }),
    );
    await expect(screen.findByDisplayValue("9")).resolves.toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Update schedule" }),
    ).toBeTruthy();
    expect(requests.map((params) => Object.fromEntries(params))).toEqual([
      { section: "goals", ...cursor },
      { section: "requirements", ...cursor },
    ]);
  });

  it("keeps older activity retryable and withdraws the profile on a later access refusal", async () => {
    const cursor = {
      before: "2026-04-12T10:00:00Z",
      id: "55555555-5555-4555-8555-555555555555",
    };

    const current = {
      id: "new",
      personnelId: PERSON.id,
      kind: "activity",
      content: "Latest call",
      type: "Video Call",
      date: cursor.before,
      authorId: "staff",
      authorName: "Staff",
      isPrivate: false,
    } as const;

    let requests = 0;
    await renderProfile(
      {
        ...detail,
        activities: [current],
        next: { activities: cursor },
      },
      () => {
        requests++;

        if (requests === 1) {
          return Response.json({ error: "Unavailable" }, { status: 500 });
        }

        if (requests === 2) {
          return Response.json({
            items: [{ ...current, id: "older", content: "Earlier call" }],
            nextCursor: {
              ...cursor,
              id: "66666666-6666-4666-8666-666666666666",
            },
          });
        }

        return Response.json({ error: "Denied" }, { status: 403 });
      },
    );
    fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
    const timeline = within(screen.getByRole("region", { name: "Activity" }));

    const load = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Load more activity" }),
      );

    load();
    await expect(screen.findByRole("alert")).resolves.toBeTruthy();
    expect(timeline.getByText("Latest call")).toBeTruthy();
    load();
    await expect(timeline.findByText("Earlier call")).resolves.toBeTruthy();
    expect(timeline.getByText("Latest call")).toBeTruthy();
    load();
    await expect(
      screen.findByText("No access to Member Care"),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Earlier call")).toBeNull();
    expect(screen.queryByText("Latest call")).toBeNull();
  });

  it("keeps the loaded profile and open emergency text on a transient refresh failure (ISM-04)", async () => {
    const user = { id: "user-1", email: "staff@example.test" };

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    let detailCalls = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/api/auth/session") {
        return Response.json({ user });
      }

      if (url === "/api/admin/member-care/directory/p-1") {
        detailCalls++;

        if (detailCalls === 1) {
          return Response.json(detail);
        }

        return Response.json({ error: "Unavailable" }, { status: 503 });
      }

      if (url.startsWith("/api/admin/member-care/directory/p-1?")) {
        return Response.json({ items: [], nextCursor: null });
      }

      if (url === "/api/admin/member-care/directory/p-1/sealed-cases") {
        return Response.json({ cases: [], emergency: null });
      }

      if (url === "/api/admin/member-care/emergency-access/reviews") {
        return Response.json({ reviews: [] });
      }

      throw new Error(`Unexpected request ${url}`);
    });

    const initialState = createMCBootstrapState({
      userId: user.id,
      email: user.email,
      tenantId: "tenant-1",
      role: "staff",
      capabilities: ["care.access"],
    });

    render(
      <QueryClientProvider client={client}>
        <PathParamsContext value={{ id: PERSON.id }}>
          <MCProvider initialState={initialState}>
            <CareProfilePage />
          </MCProvider>
        </PathParamsContext>
      </QueryClientProvider>,
    );

    await screen.findByRole("region", { name: "Details" });

    fireEvent.click(screen.getByRole("button", { name: "More care actions" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Emergency access…" }),
    );
    fireEvent.change(await screen.findByRole("textbox"), {
      target: { value: "My drafted emergency reason" },
    });

    await client.refetchQueries({
      queryKey: ["admin", "member-care", "detail", "p-1"],
    });

    await screen.findByText(/may be out of date/i, undefined, {
      timeout: 2000,
    });
    expect(
      screen.getByRole("region", { name: "Details", hidden: true }),
    ).toBeTruthy();
    expect(
      screen.getByDisplayValue("My drafted emergency reason"),
    ).toBeTruthy();
    expect(screen.queryByText("Couldn't load this care profile")).toBeNull();
    expect(screen.queryByText("This care profile does not exist")).toBeNull();
  });

  it("withdraws the loaded profile on a later 403 refusal of the detail read (ISM-04)", async () => {
    const user = { id: "user-1", email: "staff@example.test" };

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    let detailCalls = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/api/auth/session") {
        return Response.json({ user });
      }

      if (url === "/api/admin/member-care/directory/p-1") {
        detailCalls++;

        if (detailCalls === 1) {
          return Response.json(detail);
        }

        return Response.json({ error: "Denied" }, { status: 403 });
      }

      if (url === "/api/admin/member-care/directory/p-1/sealed-cases") {
        return Response.json({ cases: [], emergency: null });
      }

      if (url === "/api/admin/member-care/emergency-access/reviews") {
        return Response.json({ reviews: [] });
      }

      throw new Error(`Unexpected request ${url}`);
    });

    const initialState = createMCBootstrapState({
      userId: user.id,
      email: user.email,
      tenantId: "tenant-1",
      role: "staff",
      capabilities: ["care.access"],
    });

    render(
      <QueryClientProvider client={client}>
        <PathParamsContext value={{ id: PERSON.id }}>
          <MCProvider initialState={initialState}>
            <CareProfilePage />
          </MCProvider>
        </PathParamsContext>
      </QueryClientProvider>,
    );

    await screen.findByRole("region", { name: "Details" });
    await client.refetchQueries({
      queryKey: ["admin", "member-care", "detail", "p-1"],
    });

    await screen.findByText("No access to Member Care");
    expect(screen.queryByRole("region", { name: "Details" })).toBeNull();
  });

  it("keeps a missing name in the muted description instead of presenting it as a worker name", async () => {
    await renderProfile({
      ...detail,
      personnel: {
        ...PERSON,
        name: "Name not set",
        nameMissing: true,
        initials: "",
      },
      activities: [],
      privateNotes: [],
      goals: [],
      requirements: [],
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Care profile" }),
    ).toBeTruthy();
    expect(
      screen.getByText("Name not set · Field nurse · Nairobi, Kenya"),
    ).toBeTruthy();
  });

  it("shows a retryable load error instead of not found on a failed detail read", async () => {
    const refetch = await renderProfile(new Error("Access denied"));
    expect(refetch).toHaveBeenCalledOnce();
    refetch.mockClear();
    expect(screen.getByText("Couldn't load this care profile")).toBeTruthy();
    expect(screen.queryByText("This care profile does not exist")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("keeps true missing profiles distinct from errors", async () => {
    await renderProfile({
      ...detail,
      personnel: null,
      activities: [],
      privateNotes: [],
      goals: [],
      requirements: [],
    });
    expect(screen.getByText("This care profile does not exist")).toBeTruthy();
  });

  it("puts status, last check-in and local time before the health signals, so phones see them first", async () => {
    await renderProfile();

    const details = screen.getByRole("region", { name: "Details" });
    expect(details.textContent).toContain("Status");
    expect(details.textContent).toContain("Needs attention");
    expect(details.textContent).toContain("Last contact");
    expect(details.textContent).toContain("Local time");

    const healthSignals = screen.getByRole("region", {
      name: "Health signals",
    });

    expect(precedes(details, healthSignals)).toBe(true);
    expect(
      precedes(
        details,
        screen.getByRole("combobox", { name: "Profile section" }),
      ),
    ).toBe(true);
  });

  it("keeps role, location and region out of the phone triage card and after the care needs", async () => {
    await renderProfile();

    const details = screen.getByRole("region", { name: "Details" });

    for (const label of ["Role", "Location", "Region"]) {
      expect(within(details).queryByText(label)).toBeNull();
    }

    // One card for phones (after the care needs) and one for wide screens
    // (under Details); CSS displays exactly one of them.
    const [wide, phone] = screen.getAllByRole("region", { name: "Assignment" });

    if (!wide || !phone) {
      throw new Error("Expected both assignment regions");
    }

    for (const assignment of [wide, phone]) {
      expect(within(assignment).getByText("Role")).toBeTruthy();
      expect(within(assignment).getByText("Field nurse")).toBeTruthy();
      expect(within(assignment).getByText("Location")).toBeTruthy();
      expect(within(assignment).getByText("Nairobi, Kenya")).toBeTruthy();
      expect(within(assignment).getByText("Region")).toBeTruthy();
      expect(within(assignment).getByText("Africa")).toBeTruthy();
    }

    // Phones read the page top to bottom: care needs come first.
    const healthSignals = screen.getByRole("region", {
      name: "Health signals",
    });

    expect(precedes(healthSignals, phone)).toBe(true);
    expect(phone.closest("[class~='xl:hidden']")).not.toBeNull();

    // Wide screens keep it in the right-hand column under the triage facts.
    expect(precedes(details, wide)).toBe(true);
    const wrapper = wide.closest("[class~='hidden']");
    expect(wrapper?.className).toContain("xl:block");
    expect(wrapper?.closest("[class*='xl:col-start-3']")).toBe(
      details.closest("[class*='xl:col-start-3']"),
    );
  });

  it("keeps the details card in the right-hand column on wide screens", async () => {
    await renderProfile();

    const details = screen.getByRole("region", { name: "Details" });
    const column = details.closest("[class*='xl:col-start-3']");
    expect(column).not.toBeNull();
    expect(column?.className).toContain("xl:row-start-1");
  });

  it("leaves nothing of one worker's dialog on the page of another", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });

    vi.stubGlobal("fetch", async (url: string) =>
      url === "/api/auth/session"
        ? Response.json({ user: { id: "user-1", email: "s@example.test" } })
        : Response.json(
            url.endsWith("/sealed-cases")
              ? { cases: [], emergency: null }
              : {
                  ...detail,
                  personnel: {
                    ...PERSON,
                    id: url.split("/").at(-1),
                    name: `Worker ${url.split("/").at(-1)}`,
                  },
                },
          ),
    );

    const initialState = createMCBootstrapState({
      userId: "user-1",
      email: "s@example.test",
      tenantId: "tenant-1",
      role: "staff",
      capabilities: ["care.access"],
    });

    const page = (id: string) => (
      <QueryClientProvider client={client}>
        <PathParamsContext value={{ id }}>
          <MCProvider initialState={initialState}>
            <CareProfilePage />
          </MCProvider>
        </PathParamsContext>
      </QueryClientProvider>
    );

    const { rerender } = render(page("a"));
    await screen.findByRole("heading", { name: "Worker a" });
    rerender(page("b"));
    await screen.findByRole("heading", { name: "Worker b" });
    fireEvent.click(screen.getByRole("button", { name: "More care actions" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Emergency access…" }),
    );
    fireEvent.change(await screen.findByRole("textbox"), {
      target: { value: "Words about b" },
    });
    rerender(page("a"));
    await screen.findByRole("heading", { name: "Worker a" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByDisplayValue("Words about b")).toBeNull();
  });

  it("keeps each details label on one line and moves a long value below it instead", async () => {
    await renderProfile();

    const details = screen.getByRole("region", { name: "Details" });

    for (const label of ["Contact schedule", "Local time", "Last contact"]) {
      const term = within(details).getByText(label);
      expect(term.tagName).toBe("DT");
      expect(term.className).toContain("shrink-0");
      expect(term.className).toContain("whitespace-nowrap");
      expect(term.parentElement?.className).toContain("flex-wrap");
      expect(term.nextElementSibling?.className).toContain("ml-auto");
    }
  });

  it("keeps numbers with their units and the working-hours phrase together", async () => {
    const NBSP = "\u00A0";

    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-21T19:00:00Z"),
    });

    try {
      await renderProfile({
        ...detail,
        requirements: [
          {
            id: "r1",
            personnelId: PERSON.id,
            activityType: "In-Person Visit",
            intervalDays: 90,
          },
        ],
      });

      const details = screen.getByRole("region", { name: "Details" });
      expect(details.textContent).toContain(`every 90${NBSP}days`);
      expect(details.textContent).toContain(
        `outside${NBSP}working${NBSP}hours`,
      );

      const healthSignals = screen.getByRole("region", {
        name: "Health signals",
      });

      expect(healthSignals.textContent).toContain(
        `scores out${NBSP}of${NBSP}100.`,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the default check-in interval with its unit", async () => {
    const NBSP = "\u00A0";
    await renderProfile();

    const details = screen.getByRole("region", { name: "Details" });
    expect(details.textContent).toContain(
      `Check-in every 30${NBSP}days (default)`,
    );
  });
});
