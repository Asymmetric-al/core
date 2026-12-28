// @vitest-environment jsdom

import { supportHubQueryKeys } from "@asym/database/query-keys";
import { supportConversation } from "../support-conversation";
import { supportQueries } from "../support-fixture";
import {
  SUPPORT_BUSINESS_HOURS_FIXTURE,
  SUPPORT_MESSAGES_FIXTURE,
} from "../../../../../../../packages/api/src/admin/support-hub/adapter/fixtures";
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import {
  cleanup,
  render as renderBase,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { useSupportReportRouteState } from "../../../../../../../apps/admin/features/support-hub/lib/report-state";
import { InboxReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/InboxReport";
import {
  OverviewReport as ConnectedOverviewReport,
  OverviewReportView,
} from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/OverviewReport";
import { formatSupportDuration } from "../../../../../../../apps/admin/features/support-hub/lib/format-duration";

import type {
  SupportConversation,
  SupportMessage,
  SupportReportSeries,
} from "../../../../../../../apps/admin/features/support-hub/types";

function series(
  slice: SupportReportSeries["slice"],
  total: number,
  buckets: [key: string, label: string, value: number][] = [],
  unit: SupportReportSeries["unit"] = "count",
): SupportReportSeries {
  return {
    slice,
    unit,
    total,
    generatedAt: "2026-11-09T00:00:00.000Z",
    buckets: buckets.map(([key, label, value]) => ({
      key,
      label,
      value,
      secondaryValue: null,
    })),
  };
}

const exportMenu = vi.fn(() => null);

const SERIES = {
  volume: series("volume", 14, [
    ["2026-11-07", "Nov 7", 0],
    ["2026-11-08", "Nov 8", 14],
  ]),
  "open-count": series("open-count", 9, [
    ["open", "Open", 6],
    ["pending", "Pending", 3],
  ]),
  "first-response": series(
    "first-response",
    420,
    [["responded", "Responded count", 2]],
    "minutes",
  ),
  resolution: series(
    "resolution",
    2880,
    [["resolved", "Resolved count", 1]],
    "minutes",
  ),
  "customer-waiting": series(
    "customer-waiting",
    95,
    [
      ["conversations-waiting", "Conversations waiting", 3],
      ["average-wait", "Average wait (min)", 95],
      ["longest-wait", "Longest wait (min)", 300],
    ],
    "minutes",
  ),
};

const unexpected: string[] = [];

function refuse(operation: string): never {
  unexpected.push(operation);
  throw new Error(operation);
}

function report(data: SupportReportSeries) {
  return {
    data,
    isReady: true,
    isLoading: false,
    isError: false,
    isStale: false,
    truncatedAt: null,
    refetch: async (): Promise<never> => refuse("Unexpected report retry"),
  };
}

function WaitingChart({
  series: chart,
  title,
  description,
}: {
  series: SupportReportSeries;
  title: string;
  description?: string;
}) {
  return (
    <figure aria-label={title}>
      <figcaption>{description}</figcaption>
      {chart.buckets.map((bucket) => (
        <span key={bucket.key} data-value={bucket.value}>
          {bucket.label}
        </span>
      ))}
    </figure>
  );
}

function OverviewReport() {
  const { state } = useSupportReportRouteState();

  return (
    <OverviewReportView
      groupBy={state.groupBy}
      volume={report(SERIES.volume)}
      openCount={report(SERIES["open-count"])}
      firstResponse={report(SERIES["first-response"])}
      resolution={report(SERIES.resolution)}
      customerWaiting={report(SERIES["customer-waiting"])}
      ExportMenu={exportMenu}
      BarChart={WaitingChart}
    />
  );
}

function sentReply(conversation: SupportConversation): SupportMessage {
  const reply = SUPPORT_MESSAGES_FIXTURE.find(
    (message) => message.direction === "outbound",
  );

  assert.isDefined(reply);
  assert.isNotNull(conversation.firstRespondedAt);

  return {
    ...reply,
    conversationId: conversation.id,
    tenantId: conversation.tenantId,
    postedAt: conversation.firstRespondedAt,
    deliveryState: "sent",
  };
}

function card(label: string, region = "Support summary") {
  const summary = within(screen.getByRole("region", { name: region }));

  const element = summary
    .getByText(label)
    .closest<HTMLElement>('[data-slot="metric-card"]');

  assert.isNotNull(element);

  return within(element);
}

function render(
  ui: React.ReactElement,
  conversations?: SupportConversation[],
  messages: SupportMessage[] = [],
  businessHoursOnly = false,
) {
  const { client, wrapper: Queries, fetchSupport } = supportQueries();

  const searchParams = new URLSearchParams({
    groupBy: "week",
    from: "2026-04-01",
    to: "2026-04-30",
  });

  if (businessHoursOnly) {
    searchParams.set("businessHoursOnly", "true");
  }

  vi.stubGlobal("fetch", fetchSupport);

  for (const key of [
    supportHubQueryKeys.agents,
    supportHubQueryKeys.teams,
    supportHubQueryKeys.inboxes,
    supportHubQueryKeys.labels,
  ]) {
    client.setQueryData(key, []);
  }

  if (conversations) {
    client.setQueryData(
      supportHubQueryKeys.businessHours,
      SUPPORT_BUSINESS_HOURS_FIXTURE,
    );

    for (const slice of [
      ...Object.keys(SERIES),
      "messages-received",
      "messages-sent",
      "resolution-count",
      "snoozed-count",
    ]) {
      client.setQueryData(supportHubQueryKeys.reports(slice, null), {
        conversations,
        messages,
      });
    }
  }

  fetchSupport.mockImplementation(async (path) => refuse(path));

  return renderBase(ui, {
    wrapper: ({ children }) => (
      <Queries>
        <NuqsTestingAdapter searchParams={searchParams}>
          {children}
        </NuqsTestingAdapter>
      </Queries>
    ),
  });
}

beforeEach(() => {
  // The report table sits on the shared data grid, which reads the
  // viewport and its own width.
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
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
  vi.useRealTimers();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(
      `Unexpected support requests: ${unexpected.splice(0).join(", ")}`,
    );
  }
});

describe("Support overview report", () => {
  it("offers no business hours filter for elapsed-time and conversation totals", () => {
    render(<OverviewReport />);
    expect(screen.getByText("Group by")).toBeTruthy();
    expect(screen.queryByText("Business hours only")).toBeNull();
  });

  it("passes the original series to export and identifies average minutes and count", () => {
    render(<OverviewReport />);
    expect(exportMenu).toHaveBeenLastCalledWith(
      expect.objectContaining({
        items: [
          { label: "Conversations created", series: SERIES.volume },
          { label: "Open or pending", series: SERIES["open-count"] },
          { label: "First reply", series: SERIES["first-response"] },
          { label: "Resolution", series: SERIES.resolution },
          {
            label: "Customer waiting (avg. minutes, count)",
            series: SERIES["customer-waiting"],
          },
        ],
      }),
      undefined,
    );
  });

  it("groups current figures apart from the range and names the timing samples", () => {
    render(<OverviewReport />);
    expect(
      screen.getByRole("heading", {
        name: "Conversations started in this range",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Right now" })).toBeTruthy();
    expect(screen.getByText("Average of 2 conversations")).toBeTruthy();
    expect(screen.getByText("Average of 1 conversation")).toBeTruthy();
  });

  it.each([false, true])(
    "keeps Overview figures unchanged and filters only email counts with businessHoursOnly=%s",
    (businessHoursOnly) => {
      const resolved: SupportConversation = {
        ...supportConversation,
        id: "weekend",
        status: "resolved",
        createdAt: "2026-04-18T12:00:00.000Z",
        firstMessageAt: "2026-04-18T12:00:00.000Z",
        firstRespondedAt: "2026-04-19T12:00:00.000Z",
        resolvedAt: "2026-04-20T12:00:00.000Z",
      };

      const { rerender } = render(
        <ConnectedOverviewReport />,
        [supportConversation, resolved],
        [sentReply(resolved)],
        businessHoursOnly,
      );

      expect(
        screen.queryByRole("switch", { name: "Business hours only" }),
      ).toBeNull();
      expect(screen.getByText("By week of creation.")).toBeTruthy();
      expect(card("Created").getByText("2")).toBeTruthy();
      expect(card("First reply").getByText("1 d")).toBeTruthy();
      expect(card("Resolution").getByText("2 d")).toBeTruthy();
      expect(
        card("Open or pending", "Current support summary").getByText("1"),
      ).toBeTruthy();

      rerender(<InboxReport />);
      expect(
        screen.getByRole("switch", { name: "Business hours only" }),
      ).toBeTruthy();
      const sent = card("Messages sent", "Inbox summary");
      expect(sent.getByText(businessHoursOnly ? "0" : "1")).toBeTruthy();
      expect(screen.getByText("Incoming emails by week.")).toBeTruthy();
      expect(screen.getByText("Outgoing emails by week.")).toBeTruthy();
      expect(screen.getByText("By week of resolution.")).toBeTruthy();
    },
  );

  it("counts April activity on a March conversation in Messages but excludes it from April averages", () => {
    const earlier: SupportConversation = {
      ...supportConversation,
      id: "earlier",
      status: "resolved",
      createdAt: "2026-03-30T12:00:00.000Z",
      firstMessageAt: "2026-03-30T12:00:00.000Z",
      firstRespondedAt: "2026-04-02T12:00:00.000Z",
      resolvedAt: "2026-04-03T12:00:00.000Z",
    };

    const sent = sentReply(earlier);

    const { rerender } = render(
      <ConnectedOverviewReport />,
      [earlier, supportConversation],
      [sent, { ...sent, id: "failed", deliveryState: "failed" }],
    );

    const overview = within(
      screen.getByRole("region", { name: "Support summary" }),
    );

    expect(overview.getByText("1")).toBeTruthy();
    expect(overview.getByText("No reply times recorded")).toBeTruthy();
    expect(overview.getByText("No resolution times recorded")).toBeTruthy();

    rerender(<InboxReport />);

    for (const label of ["Messages sent", "Resolved"]) {
      expect(card(label, "Inbox summary").getByText("1")).toBeTruthy();
    }
  });

  it("includes May replies and resolutions in averages for conversations started in April", () => {
    render(<ConnectedOverviewReport />, [
      {
        ...supportConversation,
        status: "resolved",
        createdAt: "2026-04-29T12:00:00.000Z",
        firstMessageAt: "2026-04-29T12:00:00.000Z",
        firstRespondedAt: "2026-05-01T12:00:00.000Z",
        resolvedAt: "2026-05-02T12:00:00.000Z",
      },
    ]);

    const summary = within(
      screen.getByRole("region", { name: "Support summary" }),
    );

    expect(summary.getByText("2 d")).toBeTruthy();
    expect(summary.getByText("3 d")).toBeTruthy();
  });

  it("distinguishes no sample from a genuine zero-minute first reply", () => {
    const original = SERIES["first-response"];
    SERIES["first-response"] = {
      ...original,
      total: 0,
      buckets: [
        {
          key: "responded",
          label: "Responded count",
          value: 1,
          secondaryValue: null,
        },
      ],
    };
    const { rerender } = render(<OverviewReport />);
    expect(screen.getByText("<1 min")).toBeTruthy();
    SERIES["first-response"] = { ...original, total: 0, buckets: [] };
    rerender(<OverviewReport />);
    expect(screen.getByText("No reply times recorded")).toBeTruthy();
    SERIES["first-response"] = original;
  });

  it("formats durations the same way as the inbox", () => {
    expect(formatSupportDuration(45)).toBe("45 min");
    expect(formatSupportDuration(420)).toBe("7 h");
    expect(formatSupportDuration(4320)).toBe("3 d");
    expect(formatSupportDuration(0)).toBe("—");
  });

  it("charts only wait times and counts conversations awaiting a reply", () => {
    render(<OverviewReport />);
    const chart = screen.getByRole("figure", { name: "Customer waiting" });
    expect(within(chart).queryByText(/Conversations waiting/)).toBeNull();
    expect(within(chart).getByText("Average wait")).toBeTruthy();
    expect(
      within(chart).getByText(/3 conversations awaiting a reply/),
    ).toBeTruthy();
  });

  it("plots wait times in hours, like the table and cards beside it", () => {
    render(<OverviewReport />);
    const chart = screen.getByRole("figure", { name: "Customer waiting" });
    // 95 and 300 minutes plot as 1.6 and 5 hours, not a minutes axis.
    expect(
      within(chart).getByText("Average wait").getAttribute("data-value"),
    ).toBe("1.6");
    expect(
      within(chart).getByText("Longest wait").getAttribute("data-value"),
    ).toBe("5");
    expect(within(chart).getByText(/Wait times in hours/)).toBeTruthy();
  });

  it("shows a two-minute wait in the chart and table instead of reporting no activity", () => {
    vi.setSystemTime(new Date("2026-04-15T12:02:00.000Z"));
    render(<ConnectedOverviewReport />, [supportConversation]);

    const chart = screen.getByRole("figure", { name: "Customer waiting" });
    expect(
      within(chart).getByText(
        "Average wait: 2 minutes. Longest wait: 2 minutes.",
      ),
    ).toBeTruthy();
    const table = screen.getByRole("region", { name: "Customer waiting" });
    expect(within(table).getAllByText("2 min")).toHaveLength(2);
  });

  it("distinguishes a wait under a minute from no waiting conversations", () => {
    vi.setSystemTime(new Date("2026-04-15T12:00:12.000Z"));

    const { unmount } = render(<ConnectedOverviewReport />, [
      supportConversation,
    ]);

    const table = screen.getByRole("region", { name: "Customer waiting" });
    expect(within(table).getAllByText("<1 min")).toHaveLength(2);
    expect(
      screen.getByText(/average and longest wait.*under 1 minute/i),
    ).toBeTruthy();
    unmount();

    render(<ConnectedOverviewReport />, []);
    const emptyTable = screen.getByRole("region", { name: "Customer waiting" });
    expect(within(emptyTable).getAllByText("—")).toHaveLength(2);
    expect(screen.queryByText(/under 1 minute/i)).toBeNull();
  });

  it("separates short waits from the same customer and explains the export columns", () => {
    vi.setSystemTime(new Date("2026-04-15T12:20:00.000Z"));
    render(<ConnectedOverviewReport />, [
      supportConversation,
      {
        ...supportConversation,
        id: "conv-2",
        lastCustomerMessageAt: "2026-04-15T12:10:00.000Z",
      },
    ]);

    expect(screen.getByText(/2 conversations awaiting a reply/)).toBeTruthy();
    const chart = screen.getByRole("figure", { name: "Customer waiting" });
    expect(
      within(chart).getByText(
        "Average wait: 15 minutes. Longest wait: 20 minutes.",
      ),
    ).toBeTruthy();
    expect(
      within(chart).getByText(
        /week.*value.*average wait in minutes.*secondary.*conversations/i,
      ),
    ).toBeTruthy();
  });

  it("gives the customer waiting chart a table of the same values with named columns", () => {
    render(<OverviewReport />);

    // The shared grid's region carries the caption; the table sits inside.
    const table = within(
      screen.getByRole("region", { name: "Customer waiting" }),
    ).getByRole("table");

    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Measure", "Value"]);
    expect(within(table).getByText("5 h")).toBeTruthy();
    // Values are durations, so the "(min)" unit is not in the row names.
    expect(within(table).getByText("Average wait")).toBeTruthy();
    expect(within(table).queryByText(/\(min\)/)).toBeNull();
    expect(within(table).getByText("1.6 h")).toBeTruthy();
    expect(within(table).getByText("3")).toBeTruthy();
  });

  it("keeps the short Customer waiting table its own height beside a long period table", () => {
    render(<OverviewReport />);
    const waiting = screen.getByRole("region", { name: "Customer waiting" });

    const created = screen.getByRole("region", {
      name: "Conversations created",
    });

    // Both tables share one grid row, which aligns its cards to the top
    // instead of stretching the three-row card to a month of days.
    let grid: HTMLElement | null = waiting.parentElement;

    while (grid && !grid.contains(created)) {
      grid = grid.parentElement;
    }

    assert.isNotNull(grid);
    expect(grid.className.split(" ")).toContain("items-start");
  });

  it("offers to hide periods with no activity in the selected grouping, keeping them by default", () => {
    render(<OverviewReport />);

    const created = screen.getByRole("region", {
      name: "Conversations created",
    });

    const toggle = within(created).getByRole("switch", {
      name: "Hide weeks with no activity",
    });

    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(within(created).getByText("Nov 7")).toBeTruthy();
  });

  it("splits the active conversations into open and pending, as A's table did", () => {
    render(<OverviewReport />);

    const summary = screen.getByRole("region", {
      name: "Current support summary",
    });

    expect(within(summary).getByText("9")).toBeTruthy();
    expect(within(summary).getByText("6 open · 3 pending")).toBeTruthy();
  });

  it("shows summary durations in hours and days, not raw minutes", () => {
    render(<OverviewReport />);
    const summary = screen.getByRole("region", { name: "Support summary" });
    expect(within(summary).getByText("7 h")).toBeTruthy();
    expect(within(summary).getByText("2 d")).toBeTruthy();
    expect(within(summary).queryByText(/min$/)).toBeNull();

    cleanup();
    render(<ConnectedOverviewReport />, [
      {
        ...supportConversation,
        status: "resolved",
        firstRespondedAt: "2026-04-15T16:00:00.000Z",
        resolvedAt: "2026-04-17T12:00:00.000Z",
      },
      {
        ...supportConversation,
        id: "conv-2",
        firstRespondedAt: "2026-04-15T22:00:00.000Z",
        lastMessageDirection: "outbound",
      },
      { ...supportConversation, id: "conv-3", status: "pending" },
    ]);

    expect(card("Created").getByText("3")).toBeTruthy();
    expect(card("First reply").getByText("7 h")).toBeTruthy();
    expect(
      card("First reply").getByText("Average of 2 conversations"),
    ).toBeTruthy();
    expect(card("Resolution").getByText("2 d")).toBeTruthy();
    expect(
      card("Resolution").getByText("Average of 1 conversation"),
    ).toBeTruthy();
    expect(screen.getByText("1 open · 1 pending")).toBeTruthy();
    expect(screen.getByText(/1 conversation awaiting a reply/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Export" })).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "Hide weeks with no activity" }),
    ).toBeTruthy();
  });
});
