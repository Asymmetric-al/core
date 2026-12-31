// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/crm/tasks"}
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import type { CrmTaskRow } from "@asym/database/types";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NuqsTestingAdapter } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type { OnUrlUpdateFunction } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import {
  CRM_TASK_VIEWS,
  taskDelta,
  taskState,
  writeTaskColumnOverrides,
} from "../../../../../apps/admin/app/(app)/crm/tasks/task-address";
import CrmTasksPageClient from "../../../../../apps/admin/app/(app)/crm/tasks/page-client";

const changed = vi.fn<OnUrlUpdateFunction>();

const router = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  refresh: vi.fn(),
  bfcacheId: "crm-tasks",
};

const sampleTask: CrmTaskRow = {
  id: "61200000-0000-4000-8000-000000000001",
  summary: "Check 100% receipt (batch, #42)",
  issueType: "receipt_failed",
  issueLabel: "Receipt",
  urgency: "critical",
  status: "in_progress",
  dueAt: "2026-12-31T15:00:00.000Z",
  assignedToMe: true,
  isAssigned: true,
  partyId: null,
  partyName: null,
  firstSeenAt: "2026-12-28T10:00:00.000Z",
  lastSeenAt: "2026-12-29T10:00:00.000Z",
  createdAt: "2026-12-28T10:00:00.000Z",
  updatedAt: "2026-12-29T10:00:00.000Z",
};

const secondTask: CrmTaskRow = {
  id: "61200000-0000-4000-8000-000000000002",
  summary: "Unassigned dispute follow-up",
  issueType: "payment_dispute",
  issueLabel: "Dispute",
  urgency: "high",
  status: "open",
  dueAt: null,
  assignedToMe: false,
  isAssigned: false,
  partyId: null,
  partyName: null,
  firstSeenAt: "2026-12-27T10:00:00.000Z",
  lastSeenAt: "2026-12-28T10:00:00.000Z",
  createdAt: "2026-12-27T10:00:00.000Z",
  updatedAt: "2026-12-28T10:00:00.000Z",
};

function renderTasks(
  rows: CrmTaskRow[] = [sampleTask],
  searchParams = "",
  read?: (params: URLSearchParams) => Promise<Response>,
) {
  const request = vi.fn(async (path: string) => {
    const params = new URL(path, location.origin).searchParams;

    if (read) {
      return await read(params);
    }

    return Response.json({
      rows,
      hasMore: false,
      nextCursor: null,
      limit: 50,
    });
  });

  vi.stubGlobal("fetch", request);

  render(
    <AppRouterContext.Provider value={router}>
      <QueryProvider>
        <NuqsTestingAdapter
          hasMemory
          searchParams={searchParams}
          onUrlUpdate={changed}
        >
          <CrmTasksPageClient />
        </NuqsTestingAdapter>
      </QueryProvider>
    </AppRouterContext.Provider>,
  );

  return request;
}

beforeEach(() => {
  changed.mockReset();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(6000);
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AL-612 CRM tasks URL state", () => {
  it("defaults to My tasks sorted by urgency and ignores legacy board views", () => {
    const resolved = taskState({
      view: "board",
      q: null,
      filter: null,
      sort: null,
      after: null,
      columns: null,
    });

    expect(resolved).toMatchObject({
      scope: "mine",
      search: "",
      sort: { field: "urgency", dir: "asc" },
      filters: { and: [] },
      after: null,
      notice: "",
    });
    expect(CRM_TASK_VIEWS.map((view) => view.id)).toEqual(["mine", "all"]);
  });

  it("round-trips literal , % ( ) search, filters, sort, cursor, and column overrides", () => {
    const literal = "Check 100% receipt (batch, #42)";

    const cursor = Buffer.from(
      JSON.stringify({
        scope: "all",
        field: "summary",
        direction: "asc",
        value: literal,
        id: sampleTask.id,
      }),
    ).toString("base64url");

    const filter = JSON.stringify({
      and: [{ field: "urgency", op: "in", value: ["critical"] }],
    });

    const parsed = taskState({
      view: "all",
      q: literal,
      filter,
      sort: "summary:asc",
      after: cursor,
      columns: "party,-dueAt",
    });

    expect(parsed.scope).toBe("all");
    expect(parsed.search).toBe(literal);
    expect(parsed.after).toBe(cursor);
    expect(parsed.columnOverrides).toEqual({ party: true, dueAt: false });

    expect(taskDelta(parsed)).toEqual({
      view: "all",
      q: literal,
      filter,
      sort: "summary:asc",
      after: cursor,
    });

    expect(writeTaskColumnOverrides({ party: true, dueAt: false })).toBe(
      "-dueAt,party",
    );
  });

  it("surfaces a readable notice instead of silently dropping an invalid filter parameter", () => {
    const parsed = taskState({
      view: "all",
      q: null,
      filter: "{bad-json",
      sort: null,
      after: null,
      columns: null,
    });

    expect(parsed.filters).toEqual({ and: [] });
    expect(parsed.notice).toContain("Showing All tasks.");
  });
});

describe("AL-612 /crm/tasks workspace", () => {
  it("opens on My tasks, hides the Record column by default, and renders no board controls", async () => {
    const request = renderTasks([sampleTask]);

    await waitFor(() => {
      expect(screen.getByText("Check 100% receipt (batch, #42)")).toBeTruthy();
    });

    const firstUrl = new URL(
      String(request.mock.calls[0]?.[0]),
      location.origin,
    );

    expect(firstUrl.pathname).toBe("/api/admin/crm/tasks");
    expect(firstUrl.searchParams.get("scope")).toBe("mine");
    expect(firstUrl.searchParams.get("sort")).toBe("urgency");
    expect(firstUrl.searchParams.get("dir")).toBe("asc");

    expect(
      screen.getByRole("button", { name: "List views: My tasks" }),
    ).toBeTruthy();
    expect(screen.getByText("1 task")).toBeTruthy();
    expect(screen.getByText("Assigned to you")).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: /Record/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /board/i })).toBeNull();
  });

  it("reveals the empty Record placeholder column when enabled via URL columns override", async () => {
    renderTasks([sampleTask], "columns=party");

    await screen.findByText(sampleTask.summary);
    expect(screen.getByRole("columnheader", { name: /Record/ })).toBeTruthy();

    const table = screen.getByRole("table");
    expect(within(table).getByText("Not set")).toBeTruthy();
  });

  it("switches from My tasks empty state to All tasks and updates the URL", async () => {
    const request = renderTasks([], "", async (params) =>
      Response.json({
        rows: params.get("scope") === "all" ? [secondTask] : [],
        hasMore: false,
        nextCursor: null,
        limit: 50,
      }),
    );

    await waitFor(() => {
      expect(screen.getByText("No tasks assigned to you")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Show all tasks" }));

    await waitFor(() => {
      expect(screen.getByText("Unassigned dispute follow-up")).toBeTruthy();
    });

    expect(
      screen.getByRole("button", { name: "List views: All tasks" }),
    ).toBeTruthy();
    expect(changed.mock.calls.at(-1)?.[0].options.history).toBe("push");
    expect(request.mock.calls.some(([url]) => url.includes("scope=all"))).toBe(
      true,
    );
  });

  it("applies urgency filter chips, toggles sorting, and preserves literal , % ( ) search", async () => {
    renderTasks([sampleTask]);

    await waitFor(() => {
      expect(screen.getByText("Check 100% receipt (batch, #42)")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.click(
      within(screen.getByRole("group", { name: "Urgency" })).getByText(
        "Critical",
      ),
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Remove Urgency: Critical" }),
      ).toBeTruthy();
    });

    await waitFor(() => {
      const button = within(
        screen.getByRole("columnheader", { name: /Task/ }),
      ).getByRole("button");

      expect(button.hasAttribute("disabled")).toBe(false);
    });

    fireEvent.click(
      within(screen.getByRole("columnheader", { name: /Task/ })).getByRole(
        "button",
      ),
    );

    await waitFor(() => {
      expect(
        screen
          .getByRole("columnheader", { name: /Task/ })
          .getAttribute("aria-sort"),
      ).toBe("ascending");
    });

    vi.useFakeTimers();
    const search = screen.getByRole("searchbox", { name: "Search CRM tasks" });
    fireEvent.change(search, {
      target: { value: "Check 100% receipt (batch, #42)" },
    });

    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(changed.mock.calls.at(-1)?.[0].options.history).toBe("replace");
  });

  it("shows access required without Retry when the server refuses with 403", async () => {
    renderTasks([], "", async () =>
      Response.json({ error: "Forbidden" }, { status: 403 }),
    );

    await waitFor(() => {
      expect(screen.getByText("Access required")).toBeTruthy();
    });

    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});
