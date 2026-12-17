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
      : Response.json({ error: "Report unavailable" }, { status: 503 });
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
  [OverviewReport, "In this range"],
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
  [OverviewReport, 3],
  [InboxReport, 4],
] as const)(
  "says Loading once per summary card while %o loads",
  (Surface, cards) => {
    renderReport(<Surface />, true);

    const summary = within(
      screen.getByRole("region", { name: "Report summary" }),
    );

    expect(summary.queryAllByText("Loading")).toHaveLength(cards);
    expect(summary.queryAllByText("Loading…")).toHaveLength(0);
  },
);

test("hides Overview card helpers computed from placeholder data while loading", () => {
  renderReport(<OverviewReport />, true);

  const summary = within(
    screen.getByRole("region", { name: "Report summary" }),
  );

  expect(summary.queryByText("No replies in this range")).toBeNull();
  expect(summary.queryByText("None resolved in this range")).toBeNull();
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
