// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { ReportSummaryCards } from "../../../../../../../apps/admin/features/support-hub/components/reports/ReportSummaryCards";
import { OverviewReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/OverviewReport";
import { InboxReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/InboxReport";
import { AgentsReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/AgentsReport";
import { LabelsReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/LabelsReport";
import { TeamsReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/TeamsReport";

import { supportConversation } from "../support-conversation";
import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";

const empty = { conversations: [], messages: [] };

const slices = [
  "volume",
  "open-count",
  "first-response",
  "resolution",
  "customer-waiting",
  "messages-received",
  "messages-sent",
  "resolution-count",
  "snoozed-count",
  "agent-mix",
  "label-mix",
  "team-mix",
];

function renderReport(ui: React.ReactElement, loading = false) {
  const { client, wrapper: Queries, fetchSupport } = supportQueries();
  const response = Promise.withResolvers<boolean>();
  const unexpected: string[] = [];
  fetchSupport.mockImplementation(async (path, init) => {
    if (
      path !== "/api/admin/support/reports" ||
      (init.method ?? "GET") !== "GET"
    ) {
      unexpected.push(path);
      throw new Error(`Unexpected report request ${path}`);
    }

    return (await response.promise)
      ? Response.json(empty)
      : Response.json({ error: "Report unavailable" }, { status: 403 });
  });
  onTestFinished(() => expect(unexpected).toEqual([]));
  client.setQueryData(keys.teams, []);
  client.setQueryData(keys.agents, []);
  client.setQueryData(keys.inboxes, []);
  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.businessHours, []);

  if (!loading) {
    for (const slice of slices) {
      const queryKey = keys.reports(slice, null);
      client.setQueryData(queryKey, empty);
      const query = client.getQueryCache().find({ queryKey });

      if (!query) {
        throw new Error(`Missing ${slice} report`);
      }

      query.setState({
        status: "error",
        error: new Error("Report unavailable"),
      });
    }
  }

  const view = render(ui, {
    wrapper: ({ children }) => (
      <Queries>
        <NuqsTestingAdapter searchParams="?from=2026-01-01&to=2026-02-01">
          {children}
        </NuqsTestingAdapter>
      </Queries>
    ),
  });

  async function settle(ok: boolean) {
    await act(async () => {
      response.resolve(ok);
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
  }

  async function recover() {
    await act(async () => {
      client.setQueriesData(
        { queryKey: ["admin", "support", "reports"] },
        empty,
      );
    });
  }

  return { ...view, settle, recover, fetchSupport };
}

function expectExportDisabled() {
  const button = screen.getByRole("button", { name: "Export" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button);
  expect(screen.queryByRole("menu")).toBeNull();
}

beforeEach(() => {
  // A loaded report's table sits on the shared data grid, which reads the
  // viewport and its own width.
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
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

const surfaces = [
  [OverviewReport, "Conversations started in this range"],
  [InboxReport, "In this range"],
  [AgentsReport, "Conversations per agent"],
  [LabelsReport, "Conversations per label"],
  [TeamsReport, "Conversations per team"],
] as const;

function startRetry() {
  const retry = screen.getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);

  return retry;
}

test.each([
  OverviewReport,
  InboxReport,
  AgentsReport,
  LabelsReport,
  TeamsReport,
])("blocks fabricated zero series and export when %s fails", (Surface) => {
  const { fetchSupport } = renderReport(<Surface />);
  expect(fetchSupport).not.toHaveBeenCalled();
  expectExportDisabled();
  expect(screen.queryAllByText("0")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(fetchSupport).toHaveBeenCalledWith(
    "/api/admin/support/reports",
    expect.objectContaining({ credentials: "same-origin" }),
  );
});

test.each(surfaces)(
  "says it is trying again, then focuses the %o report's first heading once it loads",
  async (Surface, heading) => {
    const { container, settle, fetchSupport } = renderReport(<Surface />);
    const retry = startRetry();
    expect(screen.getByRole("button", { name: "Trying again…" })).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(retry);
    const calls = fetchSupport.mock.calls.length;
    fireEvent.click(retry);
    expect(fetchSupport).toHaveBeenCalledTimes(calls);
    await settle(true);

    const target = await screen.findByRole("heading", { name: heading });
    expect(document.activeElement).toBe(target);
    expect(container.contains(target)).toBe(true);
  },
);

test("focuses the loaded heading when the report settles before the retry promise", async () => {
  const { settle, recover } = renderReport(<LabelsReport />);
  startRetry();
  await recover();

  const target = await screen.findByRole("heading", {
    name: "Conversations per label",
  });

  expect(document.activeElement).toBe(target);
  await settle(true);
});

test.each(surfaces)(
  "announces a repeat %o failure again and puts focus back on Try again",
  async (Surface, heading) => {
    const page = () => (
      <>
        <button type="button">Elsewhere</button>
        <Surface />
      </>
    );

    const { settle, recover } = renderReport(page());
    const alert = screen.getByRole("alert");
    startRetry();
    await settle(false);
    await waitFor(() => expect(screen.getByRole("alert")).not.toBe(alert));
    const again = screen.getByRole("button", { name: "Try again" });
    expect(again.getAttribute("aria-disabled")).not.toBe("true");
    expect(document.activeElement).toBe(again);
    // A later recovery the person did not ask for leaves their focus alone.
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    await recover();
    await waitFor(() =>
      expect(
        screen.queryByRole("status", { name: "Loading report" }),
      ).toBeNull(),
    );
    await screen.findByRole("heading", { name: heading });
    expect(document.activeElement).toBe(elsewhere);
  },
);

test("leaves focus where the person moved it while the retry ran", async () => {
  const page = () => (
    <>
      <button type="button">Elsewhere</button>
      <TeamsReport />
    </>
  );

  const { settle } = renderReport(page());
  startRetry();
  const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
  elsewhere.focus();
  await settle(true);
  await screen.findByRole("heading", { name: "Conversations per team" });
  expect(document.activeElement).toBe(elsewhere);
});

test.each([
  OverviewReport,
  InboxReport,
  AgentsReport,
  LabelsReport,
  TeamsReport,
])("keeps export disabled while %s loads", (Surface) => {
  renderReport(<Surface />, true);
  expectExportDisabled();
  expect(screen.getByRole("status")).toBeTruthy();
  expect(screen.queryAllByText("0")).toHaveLength(0);
});

test.each([
  [
    OverviewReport,
    "Support summary",
    "Current support summary",
    "Open or pending",
    "Conversations started in this range",
  ],
  [
    InboxReport,
    "Inbox summary",
    "Current inbox summary",
    "Snoozed",
    "In this range",
  ],
] as const)(
  "keeps current totals separate from the three range totals while %o loads",
  async (Surface, rangeName, currentName, currentLabel, rangeHeading) => {
    const { settle } = renderReport(<Surface />, true);

    function summaries() {
      expect(screen.getByRole("heading", { name: rangeHeading })).toBeTruthy();
      expect(screen.getByRole("heading", { name: "Right now" })).toBeTruthy();
      const range = screen.getByRole("region", { name: rangeName });
      const current = screen.getByRole("region", { name: currentName });
      expect(within(range).queryByText(currentLabel)).toBeNull();
      expect(within(current).getByText(currentLabel)).toBeTruthy();

      return [range, current] as const;
    }

    const [range, current] = summaries();
    expect(within(range).getAllByText("Loading")).toHaveLength(3);
    expect(within(current).getAllByText("Loading")).toHaveLength(1);

    for (const group of [range, current]) {
      expect(group.getAttribute("aria-busy")).toBe("true");
      expect(within(group).queryByText("Loading…")).toBeNull();
    }

    await settle(true);

    for (const group of summaries()) {
      expect(group.hasAttribute("aria-busy")).toBe(false);
      expect(within(group).queryByText("Loading")).toBeNull();
    }
  },
);

test.each([
  [OverviewReport, 2],
  [InboxReport, 3],
] as const)(
  "reserves the chart pair and any full-width chart while %o loads",
  (Surface, count) => {
    renderReport(<Surface />, true);
    const status = screen.getByRole("status", { name: "Loading report" });
    const pair = status.querySelector(".lg\\:grid-cols-2");
    expect(pair?.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(2);
    expect(
      status.querySelectorAll(':scope > [data-slot="skeleton"]'),
    ).toHaveLength(count - 2);
  },
);

test.each([
  [OverviewReport, "Support summary", "Current support summary"],
  [InboxReport, "Inbox summary", "Current inbox summary"],
] as const)(
  "places the three range cards beside the current card in one desktop row while loading and once ready for %o",
  async (Surface, rangeName, currentName) => {
    const { settle } = renderReport(<Surface />, true);

    function expectRowLayout() {
      const range = screen.getByRole("region", { name: rangeName });
      const current = screen.getByRole("region", { name: currentName });
      const rangeSection = range.parentElement;
      const currentSection = current.parentElement;
      expect(rangeSection).not.toBeNull();
      expect(currentSection).not.toBeNull();
      expect(rangeSection?.parentElement).toBe(currentSection?.parentElement);

      const rowClasses =
        rangeSection?.parentElement?.className.split(" ") ?? [];

      expect(rowClasses).toEqual(
        expect.arrayContaining([
          "grid",
          "grid-cols-1",
          "lg:grid-cols-4",
          "lg:[&>*:first-child]:col-span-3",
        ]),
      );

      for (const section of [rangeSection, currentSection]) {
        expect(section?.className.split(" ")).toEqual(
          expect.arrayContaining(["flex", "flex-col", "gap-3"]),
        );
      }

      for (const region of [range, current]) {
        expect(region.className.split(" ")).toContain("flex-1");
      }
    }

    expectRowLayout();
    await settle(true);
    expectRowLayout();
  },
);

test("hides Overview card helpers computed from placeholder data while loading", () => {
  renderReport(<OverviewReport />, true);
  expect(screen.queryByText("Business hours only")).toBeNull();

  const summary = within(
    screen.getByRole("region", { name: "Support summary" }),
  );

  expect(
    screen.queryByRole("switch", { name: "Business hours only" }),
  ).toBeNull();
  expect(summary.queryByText("No reply times recorded")).toBeNull();
  expect(summary.queryByText("No resolution times recorded")).toBeNull();
});

test("marks each summary card not available when its totals fail", () => {
  render(
    <ReportSummaryCards
      isError
      cards={[
        { label: "Created", value: 0, helper: "New conversations" },
        { label: "Waiting", value: 0, tone: "attention" },
      ]}
    />,
  );

  const summary = within(
    screen.getByRole("region", { name: "Report summary" }),
  );

  expect(summary.getAllByText("Not available")).toHaveLength(2);
  expect(summary.getAllByText("Couldn't load this report total.")).toHaveLength(
    2,
  );
  expect(summary.queryAllByText("0")).toHaveLength(0);
  expect(summary.queryByText("Needs attention")).toBeNull();
});

const AT = "2026-01-10T00:00:00.000Z";

const agent = {
  id: "agent-1",
  name: "Robin Staff",
  email: "robin@example.test",
  avatarUrl: null,
  title: null,
};

const label = {
  id: "label-1",
  tenantId: "tenant-1",
  name: "Receipts",
  slug: "receipts",
  tone: "blue",
  description: null,
  createdAt: AT,
  updatedAt: AT,
};

const answers = new Map<string, object>([
  [
    "reports",
    {
      conversations: [
        {
          ...supportConversation,
          createdAt: AT,
          assignee: agent,
          labels: [label],
        },
      ],
      messages: [],
      truncated: true,
      limit: 2000,
    },
  ],
  ["labels", { labels: [label] }],
  ["business-hours", { businessHours: [] }],
  ["teams", { teams: [] }],
  ["agents", { agents: [agent] }],
  ["inboxes", { inboxes: [] }],
]);

async function loadReport(
  ui: React.ReactElement,
  heading: string,
  search = "",
) {
  const { client, wrapper: Queries, fetchSupport } = supportQueries();
  const failures = new Map<string, number>();
  fetchSupport.mockImplementation(async (path) => {
    const read = path.slice("/api/admin/support/".length);
    const status = failures.get(read);

    if (status !== undefined) {
      return Response.json({ error: "Failed" }, { status });
    }

    const answer = answers.get(read);

    if (!answer) {
      throw new Error(`Unexpected report request ${path}`);
    }

    return Response.json(answer);
  });

  const { container } = render(ui, {
    wrapper: ({ children }) => (
      <Queries>
        <NuqsTestingAdapter
          searchParams={`?from=2026-01-01&to=2026-02-01${search}`}
          hasMemory
        >
          {children}
        </NuqsTestingAdapter>
      </Queries>
    ),
  });

  await waitFor(() =>
    expect(screen.queryByRole("status", { name: "Loading report" })).toBeNull(),
  );
  await screen.findByRole("heading", { name: heading });

  async function reload(read: string, status: number) {
    failures.set(read, status);
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["admin", "support", read] });
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
  }

  const figures = () =>
    Array.from(
      container.querySelectorAll("table"),
      (table) => table.textContent,
    );

  return { failures, fetchSupport, figures, reload };
}

const staleTitle = "Couldn’t refresh this report";

test.each(surfaces)(
  "keeps the %o figures beside Retry when a reread fails, then removes them on a 403",
  async (Surface, heading) => {
    const { failures, figures, reload } = await loadReport(
      <Surface />,
      heading,
    );

    const loaded = figures();
    expect(loaded.length).toBeGreaterThan(0);
    expect(
      screen.getByText(
        "This report counts only the 2,000 most recently updated conversations",
      ),
    ).toBeTruthy();

    await reload("reports", 500);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(staleTitle);
    expect(alert.textContent).toContain("may be out of date");
    expect(figures()).toEqual(loaded);
    expect(screen.queryByText("Loading report…")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Export" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");

    failures.clear();
    const retry = within(alert).getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText(staleTitle)).toBeNull());
    expect(figures()).toEqual(loaded);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: heading }),
    );

    await reload("reports", 403);
    await expect(
      screen.findByText("Couldn’t load this report"),
    ).resolves.toBeTruthy();
    expect(figures()).toEqual([]);
    expect(screen.queryByText(staleTitle)).toBeNull();
  },
);

test.each(["labels", "business-hours"])(
  "keeps the figures beside Retry when only the %s read fails, and Retry rereads it",
  async (read) => {
    const { failures, fetchSupport, figures, reload } = await loadReport(
      <LabelsReport />,
      "Conversations per label",
    );

    const loaded = figures();
    await reload(read, 500);
    expect(screen.getByText(staleTitle)).toBeTruthy();
    expect(figures()).toEqual(loaded);

    failures.clear();
    fetchSupport.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByText(staleTitle)).toBeNull());
    expect(fetchSupport.mock.calls.map(([path]) => path)).toEqual([
      `/api/admin/support/${read}`,
    ]);

    await reload(read, 403);
    expect(screen.getByText("Couldn’t load this report")).toBeTruthy();
    expect(figures()).toEqual([]);
  },
);

test("keeps a team report and its team choice when only the teams read fails, then removes both on a 403", async () => {
  answers.set("teams", {
    teams: [
      {
        id: "care",
        name: "Care",
        slug: "care",
        description: null,
        initials: "C",
      },
    ],
  });
  onTestFinished(() => {
    answers.set("teams", { teams: [] });
  });

  const { figures, reload } = await loadReport(
    <OverviewReport />,
    "Conversations started in this range",
    "&scopeKind=team&scopeId=care",
  );

  const loaded = figures();
  await reload("teams", 500);
  expect(screen.getByText(staleTitle)).toBeTruthy();
  expect(figures()).toEqual(loaded);
  expect(screen.getByRole("combobox", { name: "Team" }).textContent).toContain(
    "Care",
  );
  expect(screen.queryByText("Teams unavailable.")).toBeNull();

  await reload("teams", 403);
  expect(screen.getByText("Couldn’t load this report")).toBeTruthy();
  expect(figures()).toEqual([]);
  expect(screen.getByText("Teams unavailable.")).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Team" })).toBeNull();
});

test("keeps the figures and offers Retry again when the retry fails too", async () => {
  const { figures, fetchSupport, reload } = await loadReport(
    <TeamsReport />,
    "Conversations per team",
  );

  const loaded = figures();
  await reload("reports", 500);
  const retry = screen.getByRole("button", { name: "Retry" });
  retry.focus();
  fetchSupport.mockClear();
  fireEvent.click(retry);
  expect(retry.textContent).toBe("Trying again…");
  await waitFor(() => expect(retry.textContent).toBe("Retry"));
  expect(fetchSupport).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(retry);
  expect(figures()).toEqual(loaded);
});
