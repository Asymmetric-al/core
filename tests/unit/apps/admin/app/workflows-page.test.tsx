// @vitest-environment jsdom

import { adaptForAppRouterInstance } from "next/dist/shared/lib/router/adapters";
import pagesRouter from "next/router";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import WorkflowsPageClient from "../../../../../apps/admin/app/(app)/workflows/page-client";

const navigation = { params: new URLSearchParams(), replace: vi.fn() };

const router = {
  ...adaptForAppRouterInstance(pagesRouter),
  replace: navigation.replace,
};

function WorkflowsRoute() {
  return (
    <AppRouterContext value={router}>
      <PathnameContext value="/workflows">
        <SearchParamsContext value={navigation.params}>
          <WorkflowsPageClient />
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 640, 224),
  );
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  navigation.params = new URLSearchParams();
  navigation.replace.mockReset();
});

function run(
  id: string,
  state: string,
  level: "urgent" | "visible",
  workflowName = id,
) {
  return {
    dispatchRequestId: id,
    productArea: "Giving",
    workflowName,
    subjectType: "donation_saga_outbox",
    subjectId: `outbox-${id}`,
    state,
    attempts: 1,
    lastErrorCode: null,
    createdAt: "2026-11-09T00:00:00.000Z",
    dispatchedAt: null,
    notification: {
      level,
      reason: level === "urgent" ? "Needs review" : "Running",
    },
  };
}

function respond(summaries: unknown[], urgent: number) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ summaries, counts: { urgent, visible: 0 } }),
    }),
  );
}

describe("Workflow runs page", () => {
  it("distinguishes loading and empty runs without a duplicate outcome chart", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    const view = render(<WorkflowsRoute />);
    expect(
      screen.getByRole("status", { name: "Loading workflow summaries" }),
    ).toBeTruthy();
    expect(screen.queryByText("Loading Recent runs by outcome")).toBeNull();
    expect(screen.queryByText(/0 in progress;/)).toBeNull();
    view.unmount();
    respond([], 0);
    render(<WorkflowsRoute />);
    await screen.findByText(/Showing the latest 0 runs, up to 50/);
    expect(screen.queryByText("No workflow runs to compare yet.")).toBeNull();
    expect(screen.queryByText(/0 in progress;/)).toBeNull();
  });

  it("scopes summary figures to the returned runs without repeating them in a chart", async () => {
    respond(
      [run("a", "failed", "urgent"), run("b", "completed", "visible")],
      1,
    );
    render(<WorkflowsRoute />);
    await expect(
      screen.findByText(/Showing the latest 2 runs, up to 50/),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Recent runs by outcome" }),
    ).toBeNull();
    expect(
      screen.getByRole("region", { name: "Workflow summary" }).textContent,
    ).toContain("Completed1");
  });

  it("counts handed-off runs apart: In progress holds only work that is still going, and Completed claims nothing Core did not see finish", async () => {
    respond(
      [
        run("a", "handed_off", "visible"),
        run("b", "handed_off", "visible"),
        run("c", "processing", "visible"),
        run("d", "completed", "visible"),
      ],
      0,
    );
    render(<WorkflowsRoute />);
    await screen.findByText(/Showing the latest 4 runs, up to 50/);

    const figures =
      screen.getByRole("region", { name: "Workflow summary" }).textContent ??
      "";

    expect(figures).toContain("In progress1");
    expect(figures).toContain("Handed off2");
    expect(figures).toContain("Completed1");
    expect(figures).not.toContain("State not known");
  });

  it("counts urgent runs once and lists only them from the callout", async () => {
    respond(
      [
        run("a", "retrying", "urgent", "Donation receipt"),
        run("d", "failed", "urgent", "Recurring payment"),
        // A held inbound email waits for an administrator; the notification
        // policy no longer counts it as urgent staff work.
        run("b", "action_required", "visible", "Inbound email routing"),
        run("c", "completed", "visible", "Year-end statement"),
      ],
      2,
    );
    render(<WorkflowsRoute />);
    await expect(screen.findByText("2 urgent runs")).resolves.toBeTruthy();

    // The callout must not give held emails as a reason for urgency.
    const callout = screen
      .getByText("2 urgent runs")
      .closest('[role="alert"], [data-slot="alert"]');

    expect(callout?.textContent ?? "").not.toMatch(/held email/i);
    // The routing-review card names its own subset, not "waiting on staff".
    expect(screen.getByText("Held for routing review")).toBeTruthy();
    expect(screen.queryByText("Waiting on staff")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show urgent runs" }));
    expect(navigation.replace).toHaveBeenCalledWith(
      "/workflows?status=urgent",
      {
        scroll: false,
      },
    );
  });

  it("opens already filtered from a ?status= link", async () => {
    navigation.params = new URLSearchParams("status=failedOrStopped");
    respond(
      [
        run("a", "failed", "urgent", "Refund notice"),
        run("c", "completed", "visible", "Year-end statement"),
      ],
      1,
    );
    render(<WorkflowsRoute />);
    await expect(screen.findByText("Refund notice")).resolves.toBeTruthy();
    expect(screen.queryByText("Year-end statement")).toBeNull();
  });

  it("names a failed load and loads again from Retry", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          summaries: [],
          counts: { urgent: 0, visible: 0 },
        }),
      });

    vi.stubGlobal("fetch", fetchMock);

    render(<WorkflowsRoute />);
    const title = await screen.findByText("Couldn't load workflow runs");
    expect(title).toBeTruthy();
    expect(
      screen.getByText("Workflow summaries are not available right now."),
    ).toBeTruthy();
    expect(
      screen.queryByText("Load workflow runs again to compare outcomes."),
    ).toBeNull();
    expect(screen.queryByText(/0 in progress;/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByText("Couldn't load workflow runs")).toBeNull(),
    );
  });

  it("moves focus to the status filter when Show urgent runs removes itself", async () => {
    respond([run("a", "failed", "urgent", "Refund notice")], 1);
    const view = render(<WorkflowsRoute />);

    const show = await screen.findByRole("button", {
      name: "Show urgent runs",
    });

    act(() => show.focus());
    fireEvent.click(show);
    const filter = screen.getByRole("combobox", { name: "Filter by status" });
    // What the filter reads once the task that focused it ends, which is
    // when assistive technology can first read it.
    const announced: string[] = [];
    filter.addEventListener("focus", () =>
      queueMicrotask(() => {
        announced.push(filter.textContent ?? "");
      }),
    );
    // Focus waits for the URL so the filter is announced with its new value.
    expect(document.activeElement).toBe(show);

    navigation.params = new URLSearchParams("status=urgent");
    view.rerender(<WorkflowsRoute />);
    await Promise.resolve();
    expect(
      screen.queryByRole("button", { name: "Show urgent runs" }),
    ).toBeNull();
    expect(document.activeElement).toBe(filter);
    expect(announced).toHaveLength(1);
    expect(announced[0]).toContain("Urgent");
  });

  it("keeps focus on the reload from Retry through to the loaded runs", async () => {
    let finish: (value: unknown) => void = () => {};

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );

    vi.stubGlobal("fetch", fetchMock);

    render(<WorkflowsRoute />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    act(() => retry.focus());
    fireEvent.click(retry);

    const loading = screen.getByRole("status", {
      name: "Loading workflow summaries",
    });

    expect(document.activeElement).toBe(loading);

    await act(async () => {
      finish({
        ok: true,
        json: async () => ({
          summaries: [run("c", "completed", "visible")],
          counts: { urgent: 0, visible: 1 },
        }),
      });
    });

    const summary = await screen.findByText(
      /Showing the latest 1 run, up to 50/,
    );

    expect(document.activeElement).toBe(summary);
  });

  it("keeps focus on the reload when Retry is pressed before the alert's effects have run", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockReturnValueOnce(new Promise(() => {})),
    );
    // React commits the alert in one task and runs its effects in a later
    // one: the commit asks for a paint, so the scheduler yields first. Press
    // Retry between the two, from the microtask that follows the commit.
    let pressed: (active: Element | null) => void = () => {};

    const focusAfterPress = new Promise<Element | null>((resolve) => {
      pressed = resolve;
    });

    const observer = new MutationObserver(() => {
      const retry = screen.queryByRole("button", { name: "Retry" });

      if (!retry) {
        return;
      }

      observer.disconnect();
      retry.focus();
      fireEvent.click(retry);
      pressed(document.activeElement);
    });

    observer.observe(document.body, { childList: true, subtree: true });
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      render(<WorkflowsRoute />);

      const active = await Promise.race([
        focusAfterPress,
        new Promise<never>((resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error("Retry did not appear within 5 s")),
            5000,
          );
        }),
      ]);

      expect(active).toBe(
        screen.getByRole("status", { name: "Loading workflow summaries" }),
      );
    } finally {
      clearTimeout(timer);
      observer.disconnect();
    }
  });

  it("returns focus to Retry when the reload fails again", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 503 }));

    vi.stubGlobal("fetch", fetchMock);

    render(<WorkflowsRoute />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    act(() => retry.focus());
    fireEvent.click(retry);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Retry" }),
      ),
    );
  });

  it("leaves focus alone when the person moved on while the runs reloaded", async () => {
    let finish: (value: unknown) => void = () => {};

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );

    vi.stubGlobal("fetch", fetchMock);
    render(
      <>
        <button type="button">Elsewhere</button>
        <WorkflowsRoute />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    act(() => elsewhere.focus());
    await act(async () => {
      finish({
        ok: true,
        json: async () => ({
          summaries: [],
          counts: { urgent: 0, visible: 0 },
        }),
      });
    });
    await screen.findByText(/Showing the latest 0 runs, up to 50/);
    expect(document.activeElement).toBe(elsewhere);
  });
});

describe("Workflow runs when inbound routing is unavailable", () => {
  const partial = {
    summaries: [run("a", "completed", "visible", "Donation receipt")],
    counts: { urgent: 0, visible: 1 },
    routingUnavailable: true,
  };

  it("opts in to partial summaries on both the initial load and Retry", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(partial))
      .mockResolvedValueOnce(
        Response.json({ summaries: partial.summaries, counts: partial.counts }),
      );

    vi.stubGlobal("fetch", fetchMock);
    render(<WorkflowsRoute />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await screen.findByText(/Showing the latest 1 run/);

    const url = "/api/admin/workflows/summaries?allowPartial=1";
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([url, url]);
  });

  it("warns about missing routing details and counts only the available runs", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(partial)));
    render(<WorkflowsRoute />);
    await screen.findByText("Donation receipt");

    const notice = screen.getByRole("alert");
    expect(notice.textContent).toMatch(
      /some inbound email routing details are unavailable/i,
    );
    expect(notice.textContent).toMatch(
      /counts cover only the runs shown before filters/i,
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText(/Showing the latest/)).toBeNull();
    expect(
      screen.getByRole("region", { name: "Workflow summary" }).textContent,
    ).toContain("Completed1");
  });

  it("keeps the runs and focus through a single pending retry and a temporary failure, then recovers", async () => {
    const refresh = Promise.withResolvers<Response>();

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(partial))
      .mockReturnValueOnce(refresh.promise)
      .mockResolvedValueOnce(
        Response.json({
          summaries: [
            ...partial.summaries,
            run("b", "failed", "urgent", "Inbound email routing"),
          ],
          counts: { urgent: 1, visible: 1 },
        }),
      );

    vi.stubGlobal("fetch", fetchMock);
    render(<WorkflowsRoute />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    act(() => retry.focus());
    fireEvent.click(retry);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Donation receipt")).toBeTruthy();
    fireEvent.click(retry);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      refresh.resolve(new Response(null, { status: 503 }));
    });
    expect(screen.getByRole("alert").textContent).toMatch(
      /showing the previous results/i,
    );
    expect(screen.getByText("Donation receipt")).toBeTruthy();
    expect(document.activeElement).toBe(retry);

    fireEvent.click(retry);
    const summary = await screen.findByText(/Showing the latest 2 runs/);
    expect(document.activeElement).toBe(summary);
    expect(screen.getByText("Inbound email routing")).toBeTruthy();
    expect(screen.getByText("1 urgent run")).toBeTruthy();
    expect(
      screen.queryByText(/some inbound email routing details are unavailable/i),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it.each([401, 403])(
    "withdraws the previous runs when access is refused on retry (%i)",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce(Response.json(partial))
          .mockResolvedValueOnce(new Response(null, { status })),
      );
      render(<WorkflowsRoute />);
      const retry = await screen.findByRole("button", { name: "Retry" });
      act(() => retry.focus());
      fireEvent.click(retry);

      await screen.findByText("Couldn't load workflow runs");
      expect(screen.queryByText("Donation receipt")).toBeNull();
      expect(
        screen.queryByRole("region", { name: "Workflow summary" }),
      ).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Retry" }),
      );
    },
  );

  it.each([401, 403])(
    "withdraws partial results at HTTP %i before any refusal bytes arrive",
    async (status) => {
      const refusal = new Response(new ReadableStream(), { status });
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce(Response.json(partial))
          .mockResolvedValueOnce(refusal),
      );
      render(<WorkflowsRoute />);
      const retry = await screen.findByRole("button", { name: "Retry" });
      expect(screen.getByText("Donation receipt")).toBeTruthy();
      await act(async () => {
        fireEvent.click(retry);
      });
      expect(screen.queryByText("Donation receipt")).toBeNull();
      expect(
        screen.queryByRole("region", { name: "Workflow summary" }),
      ).toBeNull();
      expect(screen.getByText("Couldn't load workflow runs")).toBeTruthy();
    },
  );

  it("does not present missing runs as an empty history or zero totals", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          routingUnavailable: true,
          summaries: [],
          counts: { urgent: 0, visible: 0 },
        }),
      ),
    );
    render(<WorkflowsRoute />);

    await screen.findByRole("button", { name: "Retry" });
    expect(screen.queryByText("No workflow runs yet")).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Workflow summary" }),
    ).toBeNull();
  });
});

describe("The workflow runs page reads the summaries through the route's schema", () => {
  const UNREAD = "The workflow runs couldn’t be read.";

  function answer(body: unknown) {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body)));
  }

  async function expectUnread() {
    await expect(
      screen.findByText("Couldn't load workflow runs"),
    ).resolves.toBeTruthy();

    expect(screen.queryByText(/Showing the latest/)).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Workflow summary" }),
    ).toBeNull();
  }

  it("says runs of the wrong shape couldn't be read", async () => {
    answer({ summaries: "none", counts: { urgent: 0, visible: 0 } });
    render(<WorkflowsRoute />);
    await expectUnread();
    expect(screen.getByText(UNREAD)).toBeTruthy();
  });

  it("says the same when the counts are missing", async () => {
    answer({ summaries: [run("a", "completed", "visible")] });
    render(<WorkflowsRoute />);
    await expectUnread();
    expect(screen.getByText(UNREAD)).toBeTruthy();
  });

  it("says the same of a notification level the screen does not know", async () => {
    answer({
      summaries: [
        {
          ...run("a", "failed", "urgent"),
          notification: { level: "critical", reason: "Needs review" },
        },
      ],
      counts: { urgent: 0, visible: 0 },
    });
    render(<WorkflowsRoute />);
    await expectUnread();
    expect(screen.getByText(UNREAD)).toBeTruthy();
  });

  it("says the runs couldn't be read when the request threw", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    );
    render(<WorkflowsRoute />);
    await expectUnread();
    expect(screen.getByText(UNREAD)).toBeTruthy();
  });

  it("shows a run state it does not know as itself, as the table is built to", async () => {
    answer({
      summaries: [run("a", "paused_by_operator", "visible", "Refund notice")],
      counts: { urgent: 0, visible: 1 },
    });
    render(<WorkflowsRoute />);
    expect(
      (await screen.findAllByText("paused by operator")).length,
    ).toBeGreaterThan(0);
  });

  it("counts a run in a state it does not know as not known, never as four zeroes", async () => {
    answer({
      summaries: [run("a", "paused_by_operator", "visible", "Refund notice")],
      counts: { urgent: 0, visible: 1 },
    });
    render(<WorkflowsRoute />);
    await screen.findAllByText("paused by operator");
    expect(
      screen.getByRole("region", { name: "Workflow summary" }).textContent,
    ).toContain("State not known1");
  });

  it("counts an unconfirmed run as not confirmed, not as a state it doesn't know", async () => {
    answer({
      summaries: [run("a", "unconfirmed", "visible", "Outcome unknown")],
      counts: { urgent: 0, visible: 1 },
    });
    render(<WorkflowsRoute />);
    await screen.findAllByText("Unconfirmed");

    const { textContent } = screen.getByRole("region", {
      name: "Workflow summary",
    });

    expect(textContent).toContain("Not confirmed1");
    expect(textContent).not.toContain("State not known");
  });

  it("shows a state named like an object's own property as itself too", async () => {
    answer({
      summaries: [run("a", "constructor", "visible", "Refund notice")],
      counts: { urgent: 0, visible: 1 },
    });
    render(<WorkflowsRoute />);
    expect((await screen.findAllByText("constructor")).length).toBeGreaterThan(
      0,
    );
  });
});
