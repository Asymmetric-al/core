// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import TasksLoading from "../../../../../../apps/admin/app/(app)/tasks/loading";
import { TasksPageContent } from "../../../../../../apps/admin/app/(app)/tasks/tasks-content";

import { MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY } from "@asym/database/hooks";
import {
  LocaleFormatProvider,
  createLocaleFormatters,
} from "@asym/lib/hooks/use-locale-format";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

let client: QueryClient;
const request = vi.fn<(url: string) => Promise<Response>>();

function showFollowUps() {
  return render(
    <QueryClientProvider client={client}>
      <LocaleFormatProvider
        value={createLocaleFormatters(
          { locale: "en-US", timeZone: "UTC" },
          true,
        )}
      >
        <TasksPageContent />
      </LocaleFormatProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: true,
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
  client = new QueryClient();
  request.mockReset().mockReturnValue(new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", request);
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

test("searches real follow-ups and keeps a phone sort control", () => {
  const items = [
    {
      id: "receipt",
      summary: "Receipt failed",
      issueLabel: "Receipt",
      urgency: "critical",
      contributionId: "gift",
      donorId: null,
      firstSeenAt: "2026-11-01T00:00:00Z",
    },
  ];

  client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, {
    items,
    groups: [],
  });
  showFollowUps();
  expect(screen.getByText("Nov 1, 2026").getAttribute("datetime")).toBe(
    "2026-11-01T00:00:00Z",
  );
  expect(
    screen.getByText(/Team to-dos are no longer available here/),
  ).toBeTruthy();
  expect(
    screen.getByRole("combobox", { name: "Sort follow-ups" }),
  ).toBeTruthy();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search listed follow-ups" }),
    { target: { value: "missing" } },
  );
  expect(screen.queryByText("Receipt failed")).toBeNull();
  expect(screen.getByText("No follow-ups match")).toBeTruthy();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search listed follow-ups" }),
    { target: { value: "receipt" } },
  );
  expect(screen.getByText("Receipt failed")).toBeTruthy();
});

test("shows real follow-ups with gift and donor links and no sample board", () => {
  const items = [
    {
      id: "gift",
      summary: "Receipt failed",
      issueLabel: "Receipt",
      urgency: "critical",
      contributionId: "gift/1",
      donorId: "donor",
      firstSeenAt: "2026-11-01T00:00:00Z",
    },
    {
      id: "donor",
      summary: "Check donor",
      issueLabel: "Donor",
      urgency: "high",
      contributionId: null,
      donorId: "donor/1",
      firstSeenAt: "2026-11-01T00:00:00Z",
    },
    {
      id: "unlinked",
      summary: "Check provider",
      issueLabel: "Provider",
      urgency: "normal",
      contributionId: null,
      donorId: null,
      firstSeenAt: "2026-11-01T00:00:00Z",
    },
  ];

  client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, {
    items,
    groups: [{ key: "receipt", title: "Receipt", urgency: "critical", items }],
  });
  showFollowUps();
  expect(screen.getByRole("heading", { name: "Needs attention" })).toBeTruthy();
  expect(
    screen
      .getByRole("link", { name: "Open contribution" })
      .getAttribute("href"),
  ).toBe("/contributions/gift%2F1");
  expect(
    screen.getByRole("link", { name: "Open donor" }).getAttribute("href"),
  ).toBe("/crm?donor=donor%2F1");
  expect(screen.getByText("Not linked to a gift or donor yet")).toBeTruthy();
  expect(
    screen.getByText(
      /Close a monthly gift follow-up here once it is dealt with/,
    ),
  ).toBeTruthy();
  expect(screen.getByText(/when a record is linked/i)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
  expect(screen.queryByText("Sample tasks")).toBeNull();
});

test.each([true, false, undefined])(
  "says when more follow-ups are open than it lists: %s",
  (hasMore) => {
    client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, {
      items: [
        {
          id: "receipt",
          summary: "Receipt failed",
          issueLabel: "Receipt",
          urgency: "critical",
          contributionId: "gift",
          donorId: null,
          firstSeenAt: "2026-11-01T00:00:00Z",
        },
      ],
      groups: [],
      hasMore,
    });
    showFollowUps();

    expect(
      screen.getByText(
        /Counts below cover the follow-ups listed here\. Retired issues are excluded\./,
      ),
    ).toBeTruthy();
    expect(
      screen.queryAllByText(
        /More follow-ups are open than are listed here\. The most urgent and the oldest waiting receipts are listed first; others appear as these are resolved\./,
      ),
    ).toHaveLength(hasMore ? 1 : 0);
  },
);

test("counts the list once and keeps urgency totals independent of search", () => {
  const items = ["critical", "high", "high", "normal"].map((urgency, i) => ({
    id: `follow-up-${i}`,
    summary: `Follow-up ${i}`,
    issueLabel: i === 3 ? "Receipt" : "Refund",
    urgency,
    contributionId: `gift-${i}`,
    donorId: null,
    firstSeenAt: "2026-11-01T00:00:00Z",
  }));

  client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, {
    items,
    groups: [],
  });
  showFollowUps();
  expect(screen.getByText("4 listed")).toBeTruthy();

  const summary = screen.getByRole("region", {
    name: "Urgency of listed follow-ups",
  });

  expect(within(summary).queryByText("4")).toBeNull();

  const search = screen.getByRole("searchbox", {
    name: "Search listed follow-ups",
  });

  fireEvent.change(search, { target: { value: "follow-up" } });
  expect(screen.getByText("4 listed")).toBeTruthy();
  fireEvent.change(search, { target: { value: "receipt" } });
  expect(screen.getByText("1 of 4 listed")).toBeTruthy();
  expect(summary.textContent).toMatch(/Critical\s*1/);
  expect(summary.textContent).toMatch(/High\s*2/);
  fireEvent.change(search, { target: { value: "missing" } });
  expect(screen.getByText("0 of 4 listed")).toBeTruthy();
  fireEvent.change(search, { target: { value: "" } });
  expect(screen.getByText("4 listed")).toBeTruthy();
});

test("lists more than ten follow-ups and orders urgent work before normal work", () => {
  const items = Array.from({ length: 12 }, (_, index) => ({
    id: `follow-up-${index}`,
    summary: `Follow-up ${index}`,
    issueLabel: "Receipt",
    urgency: index === 11 ? "critical" : "normal",
    contributionId: `gift-${index}`,
    donorId: null,
    firstSeenAt: "2026-11-01T00:00:00Z",
  }));

  client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, {
    items,
    groups: [],
  });
  showFollowUps();
  const list = screen.getByRole("list", { name: "Listed follow-ups" });
  expect(within(list).getAllByRole("link")).toHaveLength(12);
  expect(within(list).getAllByRole("link")[0]?.getAttribute("href")).toBe(
    "/contributions/gift-11",
  );
});

test("does not report empty or zero when loading fails and offers Retry", async () => {
  request.mockImplementationOnce(async () =>
    Response.json({ error: "Service unavailable" }, { status: 503 }),
  );
  showFollowUps();
  const alert = await screen.findByRole("alert");
  expect(request).toHaveBeenCalledOnce();
  request.mockClear();
  expect(alert.textContent).toContain("Service unavailable");
  expect(screen.queryByText("Nothing needs follow-up")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(request.mock.calls[0]?.[0]).toBe(
    "/api/admin/mission-control/needs-attention",
  );
});

test("keeps loading distinct from an empty queue", () => {
  showFollowUps();
  expect(
    screen.getByRole("status", { name: "Loading follow-ups" }),
  ).toBeTruthy();
  expect(screen.queryByText("Nothing needs follow-up")).toBeNull();
});

test("keeps the same task guidance while the route and follow-ups load", () => {
  const fallback = render(<TasksLoading />);
  const notice = /Team to-dos are no longer available here/;
  const description = fallback.getByText(notice).textContent;
  expect(
    fallback.getByRole("heading", { name: "Needs attention" }),
  ).toBeTruthy();
  fallback.unmount();

  showFollowUps();
  expect(screen.getByText(notice).textContent).toBe(description);
});

test("sends a payment account follow-up to payment settings and names what the empty list holds", () => {
  const items = [
    {
      id: "account",
      summary: "The payment account was disconnected.",
      issueLabel: "Payment account disconnected",
      urgency: "critical",
      contributionId: null,
      donorId: null,
      destination: "payment_settings",
      firstSeenAt: "2026-11-01T00:00:00Z",
    },
  ];

  client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, {
    items,
    groups: [],
  });
  const { unmount } = showFollowUps();

  expect(
    screen
      .getByRole("link", { name: "Open payment settings" })
      .getAttribute("href"),
  ).toBe("/settings/payments");
  expect(screen.queryByText("Not linked to a gift or donor yet")).toBeNull();
  unmount();

  client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, {
    items: [],
    groups: [],
  });
  showFollowUps();
  expect(screen.getByText("Nothing needs follow-up")).toBeTruthy();
  expect(
    screen.getByText(
      "Failed receipt resends, payment reviews, monthly gift follow-ups and payment account problems appear here.",
    ),
  ).toBeTruthy();
});
