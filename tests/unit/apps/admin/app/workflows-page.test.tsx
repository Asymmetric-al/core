// @vitest-environment jsdom

import { markRouteRefusal } from "@asym/database/request-scope-headers";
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
import { Activity } from "react";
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

function renderWorkflowActivity() {
  const route = (mode: "visible" | "hidden") => (
    <Activity mode={mode}>
      <WorkflowsRoute />
    </Activity>
  );

  const view = render(route("visible"));

  return {
    hide: () => view.rerender(route("hidden")),
    restore: () => view.rerender(route("visible")),
  };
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

function failedEmail(inboundRetry: "body" | "routing") {
  return {
    ...run("10000000-0000-4000-8000-000000000001", "failed", "visible"),
    productArea: "email",
    workflowName: "email/inbound-email.process.requested",
    subjectType: "email_inbound_message",
    subjectId: "20000000-0000-4000-8000-000000000002",
    lastErrorCode: inboundRetry === "routing" ? "inbound_routing_failed" : null,
    inboundRetry,
  };
}

function workflowAnswer(
  email: Omit<
    ReturnType<typeof failedEmail>,
    "inboundRetry" | "lastErrorCode"
  > & {
    inboundRetry?: "body" | "routing";
    lastErrorCode: string | null;
  },
  tenantId = "tenant-1",
  history?: unknown[],
  routingUnavailable?: true,
) {
  const { inboundRetry, ...row } = email;
  const summaries = history ?? [row];

  return Response.json({
    routingUnavailable,
    inboundRecovery: {
      tenantId,
      issues: inboundRetry
        ? [
            {
              inboundEmailRowId: email.subjectId,
              failedDispatchRequestId: email.dispatchRequestId,
              kind: inboundRetry,
            },
          ]
        : [],
    },
    summaries,
    counts: { urgent: 0, visible: summaries.length },
  });
}

describe("Inbound recovery from Workflow runs", () => {
  it.each(["hidden", "restored"])(
    "abandons the eligibility check that finishes while the route is %s and accepts a fresh action",
    async (when) => {
      const email = failedEmail("body");
      const check = Promise.withResolvers<Response>();

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockReturnValueOnce(check.promise)
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(
          workflowAnswer({ ...email, inboundRetry: undefined }),
        );

      vi.stubGlobal("fetch", transport);
      const route = renderWorkflowActivity();
      const retry = { name: "Retry body retrieval" };
      fireEvent.click(await screen.findByRole("button", retry));
      route.hide();

      if (when === "restored") {
        route.restore();
      }

      await act(async () => {
        check.resolve(workflowAnswer(email));
      });

      if (when === "hidden") {
        route.restore();
      }

      await waitFor(() => expect(transport).toHaveBeenCalledTimes(3));
      const again = screen.getByRole("button", retry);
      expect(again.getAttribute("aria-disabled")).not.toBe("true");
      expect(screen.queryByText(/Checking the latest/)).toBeNull();
      fireEvent.click(again);
      await screen.findByText(/No retry was sent/);
      expect(transport).toHaveBeenCalledTimes(4);
      expect(
        transport.mock.calls.some(([, init]) => init?.method === "POST"),
      ).toBe(false);
    },
  );

  it.each(["hidden write", "hidden readback", "write after return"] as const)(
    "preserves the retry receipt across navigation (%s)",
    async (phase) => {
      const email = failedEmail("body");
      const pending = Promise.withResolvers<Response>();

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(workflowAnswer(email));

      const lost = phase === "hidden readback";

      if (lost) {
        transport.mockRejectedValueOnce(new Error("lost response"));
      }

      transport
        .mockReturnValueOnce(pending.promise)
        .mockImplementation(async () => workflowAnswer(email));
      vi.stubGlobal("fetch", transport);
      const route = renderWorkflowActivity();
      const retry = { name: "Retry body retrieval" };
      fireEvent.click(await screen.findByRole("button", retry));
      const calls = lost ? 4 : 3;
      await waitFor(() => expect(transport).toHaveBeenCalledTimes(calls));
      route.hide();

      if (phase === "write after return") {
        route.restore();
      }

      expect(screen.queryByRole("button", retry)).toBeNull();
      await act(async () => {
        pending.resolve(
          lost
            ? workflowAnswer(email)
            : Response.json({
                status: "retry_dispatched",
                dispatch: "already_dispatched",
              }),
        );
      });

      if (phase !== "write after return") {
        route.restore();
      }

      const check = screen.getByRole("button", { name: "Check retry status" });
      expect(check.getAttribute("aria-disabled")).not.toBe("true");
      expect(screen.queryByRole("button", retry)).toBeNull();
      expect(transport).toHaveBeenCalledTimes(calls + 1);
      fireEvent.click(check);
      await screen.findByText(/The same failure is still listed/);
      expect(screen.queryByRole("button", retry) !== null).toBe(lost);
      expect(
        transport.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1);
    },
  );

  it.each(["tenant-1", "tenant-2"])(
    "keeps a pending retry scoped to its tenant when recovery returns for %s after an unavailable restore",
    async (tenantId) => {
      const email = failedEmail("body");
      const pending = Promise.withResolvers<Response>();

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(
          Response.json({
            recoveryUnavailable: true,
            summaries: [],
            counts: { urgent: 0, visible: 0 },
          }),
        )
        .mockImplementation(async () => workflowAnswer(email, tenantId));

      vi.stubGlobal("fetch", transport);
      const route = renderWorkflowActivity();
      const retry = { name: "Retry body retrieval" };
      const check = { name: "Check retry status" };
      fireEvent.click(await screen.findByRole("button", retry));
      await waitFor(() => expect(transport).toHaveBeenCalledTimes(3));
      route.hide();
      route.restore();
      await screen.findByText(/email recovery actions are unavailable/i);
      expect(screen.queryByText(email.subjectId)).toBeNull();
      expect(
        screen.queryByRole("region", { name: "Inbound email recovery" }),
      ).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await screen.findByRole("region", { name: "Inbound email recovery" });

      if (tenantId === "tenant-1") {
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: /retry/i }));
        });
      }

      await act(async () => {
        pending.resolve(
          Response.json({ status: "retry_dispatched", dispatch: "dispatched" }),
        );
      });
      expect(
        transport.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1);
      expect(
        screen.getByRole("button", tenantId === "tenant-1" ? check : retry),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", tenantId === "tenant-1" ? retry : check),
      ).toBeNull();
    },
  );

  it("offers current recovery outside the 50 runs without changing their totals or filters", async () => {
    const recent = Array.from({ length: 50 }, (_, n) =>
      run(String(n), "completed", "visible"),
    );

    navigation.params.set("status", "urgent");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          workflowAnswer(failedEmail("body"), "tenant-1", recent),
        ),
    );
    render(<WorkflowsRoute />);
    await screen.findByText(/Showing the latest 50 runs/);
    expect(
      screen.getByRole("region", { name: "Workflow summary" }).textContent,
    ).toContain("Completed50");
    expect(
      screen.getByRole("region", { name: "Workflow summary" }).textContent,
    ).toContain("Failed or stopped0");
    expect(
      screen.getByRole("button", { name: "Retry body retrieval" }),
    ).toBeTruthy();
  });

  it("does not send or display another tenant's result when the selected tenant changes", async () => {
    const email = failedEmail("body");

    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockResolvedValueOnce(
        workflowAnswer(email, "tenant-2", [
          run("other tenant", "completed", "visible"),
        ]),
      );

    vi.stubGlobal("fetch", transport);
    render(<WorkflowsRoute />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry body retrieval" }),
    );
    await screen.findByText(/No retry was sent/);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).not.toContain("other tenant");
  });

  it.each([
    [403, true],
    [404, true],
    [404, false],
  ])(
    "allows another intentional request only after reconciling a %i refusal (first refresh succeeds: %s)",
    async (status, refreshes) => {
      const email = failedEmail("body");

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(
          markRouteRefusal(
            Response.json({ error: "private refusal" }, { status }),
          ),
        );

      if (!refreshes) {
        transport.mockRejectedValueOnce(new Error("private read failure"));
      }

      transport
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(
          Response.json({ status: "retry_dispatched", dispatch: "dispatched" }),
        )
        .mockResolvedValueOnce(
          workflowAnswer({
            ...email,
            inboundRetry: undefined,
            state: "processing",
          }),
        );

      const writes = () =>
        transport.mock.calls.filter(([, init]) => init?.method === "POST");

      vi.stubGlobal("fetch", transport);
      render(<WorkflowsRoute />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Retry body retrieval" }),
      );
      await screen.findByText(/request was refused/);
      expect(
        screen.queryByRole("button", { name: "Retry body retrieval" }) !== null,
      ).toBe(refreshes);

      if (!refreshes) {
        fireEvent.click(
          screen.getByRole("button", { name: "Check retry status" }),
        );
      }

      const again = await screen.findByRole("button", {
        name: "Retry body retrieval",
      });

      expect(writes()).toHaveLength(1);
      expect(document.body.textContent).not.toContain("private");
      fireEvent.click(again);
      await screen.findByText("Body retrieval retry requested.");
      expect(writes()).toHaveLength(2);
    },
  );

  it.each([401, 403])(
    "withdraws the runs when a retry is refused with %i and the next read fails",
    async (status) => {
      const email = failedEmail("body");

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(
          markRouteRefusal(
            Response.json({ error: "private refusal" }, { status }),
          ),
        )
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(
          Response.json({ status: "retry_dispatched", dispatch: "dispatched" }),
        )
        .mockResolvedValueOnce(
          workflowAnswer({ ...email, inboundRetry: undefined }),
        );

      const writes = () =>
        transport.mock.calls.filter(([, init]) => init?.method === "POST");

      vi.stubGlobal("fetch", transport);
      render(<WorkflowsRoute />);

      const request = await screen.findByRole("button", {
        name: "Retry body retrieval",
      });

      request.focus();
      fireEvent.click(request);
      await screen.findByText("Couldn't load workflow runs");
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Retry" }),
      );
      expect(screen.queryByText(email.subjectId)).toBeNull();
      expect(
        screen.queryByRole("region", { name: "Workflow summary" }),
      ).toBeNull();
      expect(document.body.textContent).not.toContain("private refusal");

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Check retry status" }),
      );

      const again = await screen.findByRole("button", {
        name: "Retry body retrieval",
      });

      expect(writes()).toHaveLength(1);
      fireEvent.click(again);
      await screen.findByText("Body retrieval retry requested.");
      expect(writes()).toHaveLength(2);
    },
  );

  it.each(["hidden", "reloading", "reloaded", "shown again"] as const)(
    "applies a refused retry that is answered after leaving (%s)",
    async (when) => {
      const email = failedEmail("body");
      const write = Promise.withResolvers<Response>();
      const reload = Promise.withResolvers<Response>();

      const partialAnswer = (name: string) =>
        workflowAnswer(
          email,
          "tenant-1",
          [run(name, "completed", "visible", name)],
          true,
        );

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(partialAnswer("Earlier run"))
        .mockResolvedValueOnce(partialAnswer("Earlier run"))
        .mockReturnValueOnce(write.promise)
        .mockReturnValueOnce(reload.promise);

      vi.stubGlobal("fetch", transport);
      const route = renderWorkflowActivity();
      fireEvent.click(
        await screen.findByRole("button", { name: "Retry body retrieval" }),
      );
      await waitFor(() => expect(transport).toHaveBeenCalledTimes(3));
      route.hide();

      const refuse = async () => {
        await act(async () => {
          write.resolve(
            markRouteRefusal(
              Response.json({ error: "Forbidden" }, { status: 403 }),
            ),
          );
        });
        expect(screen.queryByText("Earlier run")).toBeNull();
      };

      if (when === "hidden") {
        await refuse();
      }

      route.restore();

      if (when === "reloading") {
        await refuse();
      }

      await act(async () => {
        reload.resolve(
          when === "shown again"
            ? partialAnswer("Fresh run")
            : new Response(null, { status: 503 }),
        );
      });

      if (when === "reloaded" || when === "shown again") {
        await refuse();
      }

      expect(screen.queryByText("Earlier run")).toBeNull();
      expect(screen.queryByText("Fresh run") !== null).toBe(
        when === "shown again",
      );
      expect(transport).toHaveBeenCalledTimes(4);
    },
  );

  it.each([
    ["a pending", "a failed reload on return"],
    ["a pending", "a refused page Retry"],
    ["an unconfirmed", "a failed reload on return"],
    ["an unconfirmed", "a refused page Retry"],
  ])("still only checks %s retry after %s", async (outcome, interruption) => {
    const email = failedEmail("body");
    const write = Promise.withResolvers<Response>();
    const reload = Promise.withResolvers<Response>();
    const leaves = interruption === "a failed reload on return";
    const answer = () => workflowAnswer(email, "tenant-1", undefined, true);

    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(leaves ? workflowAnswer(email) : answer())
      .mockResolvedValueOnce(leaves ? workflowAnswer(email) : answer())
      .mockReturnValueOnce(write.promise)
      .mockResolvedValueOnce(new Response(null, { status: leaves ? 503 : 403 }))
      .mockReturnValueOnce(reload.promise);

    vi.stubGlobal("fetch", transport);
    const route = renderWorkflowActivity();
    const retry = { name: "Retry body retrieval" };
    const pageRetry = { name: "Retry" };
    fireEvent.click(await screen.findByRole("button", retry));
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(3));

    if (leaves) {
      route.hide();
      route.restore();
    } else {
      fireEvent.click(screen.getByRole("button", pageRetry));
    }

    await screen.findByText("Couldn't load workflow runs");

    if (outcome === "an unconfirmed") {
      await act(async () => {
        write.reject(new Error("lost response"));
      });
    }

    fireEvent.click(screen.getByRole("button", pageRetry));
    screen.getByRole("status", { name: "Loading workflow summaries" });
    await act(async () => {
      reload.resolve(workflowAnswer(email));
    });
    expect(
      screen.getByRole("button", { name: "Check retry status" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", retry)).toBeNull();
    expect(
      transport.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  });

  it("allows another deliberate request after the body retry claim expires and the same failure is confirmed", async () => {
    const email = failedEmail("body");
    const start = Date.now();
    const time = vi.spyOn(Date, "now").mockReturnValue(start);

    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockResolvedValueOnce(
        Response.json({ status: "active_retry_in_progress", dispatch: null }),
      )
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockRejectedValueOnce(new Error("refresh failed"))
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockResolvedValueOnce(
        Response.json({ status: "retry_dispatched", dispatch: "dispatched" }),
      )
      .mockResolvedValueOnce(
        workflowAnswer({
          ...email,
          inboundRetry: undefined,
          state: "processing",
        }),
      );

    const writes = () =>
      transport.mock.calls.filter(([, init]) => init?.method === "POST");

    const check = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Check retry status" }),
      );

    vi.stubGlobal("fetch", transport);
    render(<WorkflowsRoute />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry body retrieval" }),
    );
    await screen.findByText(/already in progress/);
    time.mockReturnValue(start + 15 * 60_000 - 1);
    check();
    await screen.findByText(/Check again later/);
    time.mockReturnValue(start + 15 * 60_000);
    check();
    await screen.findByText(/Couldn’t refresh the workflow runs/);
    check();
    await screen.findByText(/You can request a retry/);
    expect(writes()).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry body retrieval" }),
    );
    await screen.findByText("Body retrieval retry requested.");
    expect(writes()).toHaveLength(2);
  });

  it("does not ask staff to check a vanished failure after a lost response", async () => {
    const email = failedEmail("body");

    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValueOnce(
        workflowAnswer({
          ...email,
          inboundRetry: undefined,
          state: "completed",
        }),
      );

    vi.stubGlobal("fetch", transport);
    render(<WorkflowsRoute />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry body retrieval" }),
    );
    await screen.findByText(/Couldn’t confirm the retry/);
    expect(document.body.textContent).toContain(
      "This failure is no longer listed.",
    );
    expect(
      screen.queryByRole("button", { name: "Check retry status" }),
    ).toBeNull();
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it("checks a lost answer without replaying it or carrying it into a later failure", async () => {
    const email = failedEmail("body");

    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockResolvedValueOnce(
        workflowAnswer({
          ...email,
          dispatchRequestId: "30000000-0000-4000-8000-000000000003",
        }),
      );

    vi.stubGlobal("fetch", transport);
    render(<WorkflowsRoute />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry body retrieval" }),
    );
    await screen.findByText(/Couldn’t confirm the retry/);
    fireEvent.click(screen.getByRole("button", { name: "Check retry status" }));
    await screen.findByText(/same failure is still listed/);
    expect(screen.queryByText(/Couldn’t confirm the retry/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check retry status" }));
    await screen.findByRole("button", { name: "Retry body retrieval" });
    expect(
      transport.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  });

  it.each([
    ["body", "Retry body retrieval"],
    ["routing", "Retry routing"],
  ] as const)(
    "allows a deliberate %s retry after a lost answer only when staff check the same failure",
    async (kind, label) => {
      const email = failedEmail(kind);

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockRejectedValueOnce(new Error("lost"))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(workflowAnswer(email, "tenant-2"))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(
          kind === "body"
            ? Response.json({
                status: "retry_dispatched",
                dispatch: "dispatched",
              })
            : Response.json({
                status: "queued_for_recovery",
                dispatch: "queued_for_recovery",
              }),
        )
        .mockResolvedValueOnce(
          workflowAnswer({
            ...email,
            inboundRetry: undefined,
            state: "processing",
          }),
        );

      const writes = () =>
        transport.mock.calls.filter(([, init]) => init?.method === "POST");

      const check = () =>
        fireEvent.click(
          screen.getByRole("button", { name: "Check retry status" }),
        );

      vi.stubGlobal("fetch", transport);
      render(<WorkflowsRoute />);
      fireEvent.click(await screen.findByRole("button", { name: label }));
      await screen.findByText(/Couldn’t confirm the retry/);
      expect(screen.queryByRole("button", { name: label })).toBeNull();
      check();
      await screen.findByText(/Couldn’t refresh the workflow runs/);
      expect(screen.queryByRole("button", { name: label })).toBeNull();
      check();
      await screen.findByText(/same failure is still listed/);
      expect(writes()).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: label }));
      await screen.findByText("Running");
      expect(writes()).toHaveLength(2);
      expect(transport.mock.calls[6]?.[0]).toBe(
        "/api/admin/workflows/summaries?allowPartial=1",
      );
      await expect(
        new Response(writes()[1]?.[1]?.body).json(),
      ).resolves.toEqual({
        kind,
        inboundEmailRowId: email.subjectId,
        failedDispatchRequestId: email.dispatchRequestId,
      });
    },
  );

  it("withholds retries for unqualified, held, stopped and historical runs", async () => {
    const email = failedEmail("routing");
    respond(
      [
        { ...email, inboundRetry: undefined },
        { ...email, dispatchRequestId: "held", state: "action_required" },
        { ...email, dispatchRequestId: "stopped", state: "dead_letter" },
        { ...email, dispatchRequestId: "other", workflowName: "other" },
        { ...email, dispatchRequestId: "delivered", state: "completed" },
      ],
      0,
    );
    render(<WorkflowsRoute />);
    await screen.findByText("Held for routing");
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  });

  it.each(["body", "routing"] as const)(
    "does not send a stale %s retry against a new failure",
    async (kind) => {
      const email = failedEmail(kind);

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(
          workflowAnswer({
            ...email,
            dispatchRequestId: "30000000-0000-4000-8000-000000000003",
          }),
        );

      vi.stubGlobal("fetch", transport);
      render(<WorkflowsRoute />);
      fireEvent.click(await screen.findByRole("button", { name: /Retry/ }));
      await screen.findByText(/No retry was sent/);
      expect(transport.mock.calls.map(([url]) => url)).toEqual([
        "/api/admin/workflows/summaries?allowPartial=1",
        "/api/admin/workflows/summaries?allowPartial=1",
      ]);
    },
  );

  it.each([401, 403, 404, 410])(
    "withdraws previous runs when a retry check returns %s",
    async (status) => {
      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(workflowAnswer(failedEmail("body")))
        .mockResolvedValueOnce(
          Response.json({ error: "private refusal" }, { status }),
        );

      vi.stubGlobal("fetch", transport);
      render(<WorkflowsRoute />);

      const original = await screen.findByRole("button", {
        name: "Retry body retrieval",
      });

      original.focus();
      fireEvent.click(original);
      const refresh = await screen.findByRole("button", { name: "Retry" });

      expect(document.activeElement).toBe(refresh);
      expect(original.isConnected).toBe(false);
      expect(
        screen.queryByRole("region", { name: "Workflow summary" }),
      ).toBeNull();
      expect(
        screen.queryByRole("region", { name: "Inbound email recovery" }),
      ).toBeNull();
      expect(transport).toHaveBeenCalledTimes(2);
      expect(document.body.textContent).not.toContain("private refusal");
    },
  );

  it("offers separately verified recovery even when there are no independently confirmed runs", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          workflowAnswer(failedEmail("body"), "tenant-1", [], true),
        ),
    );
    render(<WorkflowsRoute />);
    await screen.findByText("Incomplete results");
    expect(
      screen.getByRole("button", { name: "Retry body retrieval" }),
    ).toBeTruthy();
    expect(screen.queryByText("No workflow runs yet")).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Workflow summary" }),
    ).toBeNull();
  });

  it("does not post when the latest run cannot be confirmed", async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(workflowAnswer(failedEmail("routing")))
      .mockRejectedValueOnce(new Error("private read failure"));

    vi.stubGlobal("fetch", transport);
    render(<WorkflowsRoute />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry routing" }),
    );
    await screen.findByText(
      /Couldn’t check the latest runs. No retry was sent/,
    );
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls[1]?.[0]).toBe(
      "/api/admin/workflows/summaries?allowPartial=1",
    );
    expect(document.body.textContent).not.toMatch(/private/);
  });

  it("keeps a body retry receipt separate from a subsequent routing failure", async () => {
    const email = failedEmail("body");

    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockResolvedValueOnce(workflowAnswer(email))
      .mockResolvedValueOnce(
        Response.json({ status: "not_needed", dispatch: null }),
      )
      .mockResolvedValueOnce(workflowAnswer(failedEmail("routing")));

    vi.stubGlobal("fetch", transport);
    render(<WorkflowsRoute />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry body retrieval" }),
    );
    await screen.findByText("This retry is no longer needed.");
    expect(screen.getByRole("button", { name: "Retry routing" })).toBeTruthy();
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it.each([
    [
      "a lost answer",
      () => Promise.reject(new Error("private response")),
      /Couldn’t confirm the retry/,
    ],
    [
      "an unreadable answer",
      () => Response.json({ status: "retry_dispatched", dispatch: null }),
      /Couldn’t confirm the retry/,
    ],
    [
      "a stopped handoff",
      () =>
        markRouteRefusal(
          Response.json(
            {
              status: "dead_letter",
              dispatch: "dead_letter",
              error: "private response",
            },
            { status: 409 },
          ),
        ),
      /Ask an operator/,
    ],
    [
      "an active retry",
      () =>
        Response.json({ status: "active_retry_in_progress", dispatch: null }),
      /already in progress/,
    ],
    [
      "a queued handoff",
      () =>
        Response.json({
          status: "retry_dispatched",
          dispatch: "queued_for_recovery",
        }),
      /Body retrieval retry queued for recovery/,
    ],
    [
      "a superseded target",
      () => Response.json({ status: "not_needed", dispatch: null }),
      /no longer needed/,
    ],
  ] as const)(
    "only checks status after %s and a failed refresh",
    async (_name, answer, receipt) => {
      const email = failedEmail("body");

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockImplementationOnce(async () => await answer())
        .mockRejectedValueOnce(new Error("private read failure"))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(
          workflowAnswer({
            ...email,
            state: "completed",
            inboundRetry: undefined,
          }),
        );

      vi.stubGlobal("fetch", transport);
      render(<WorkflowsRoute />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Retry body retrieval" }),
      );
      await screen.findByText(/Couldn’t refresh the workflow runs/);
      expect(document.body.textContent).toMatch(receipt);
      expect(document.body.textContent).not.toMatch(/private/);
      expect(
        screen.queryByRole("button", { name: "Retry body retrieval" }),
      ).toBeNull();
      const check = screen.getByRole("button", { name: "Check retry status" });
      fireEvent.click(check);
      await waitFor(() => expect(transport).toHaveBeenCalledTimes(5));
      await waitFor(() =>
        expect(check.getAttribute("aria-disabled")).not.toBe("true"),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Check retry status" }),
      );
      await screen.findByText("Completed", { selector: "[data-slot=badge]" });
      expect(
        screen.queryByRole("button", { name: "Check retry status" }),
      ).toBeNull();
      expect(
        transport.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1);
    },
  );

  it.each([
    ["body", 1200, "Retry body retrieval", "Body retrieval retry requested."],
    ["routing", 390, "Retry routing", "Routing retry queued for recovery."],
  ] as const)(
    "checks the current %s failure, submits once and reads back the runs",
    async (kind, width, label, result) => {
      vi.stubGlobal("innerWidth", width);
      const email = failedEmail(kind);
      const pending = Promise.withResolvers<Response>();

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockResolvedValueOnce(workflowAnswer(email))
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(
          workflowAnswer({
            ...email,
            state: "processing",
            inboundRetry: undefined,
            lastErrorCode: null,
          }),
        );

      vi.stubGlobal("fetch", transport);
      render(<WorkflowsRoute />);
      const retry = await screen.findByRole("button", { name: label });
      retry.focus();
      fireEvent.click(retry);
      fireEvent.click(retry);
      await waitFor(() => expect(transport).toHaveBeenCalledTimes(3));
      expect(transport.mock.calls.map(([url]) => url)).toEqual([
        "/api/admin/workflows/summaries?allowPartial=1",
        "/api/admin/workflows/summaries?allowPartial=1",
        "/api/admin/support-hub/inbound/retry",
      ]);
      const request = transport.mock.calls[2]?.[1];
      expect(request?.method).toBe("POST");
      await expect(new Response(request?.body).json()).resolves.toEqual({
        kind,
        inboundEmailRowId: email.subjectId,
        failedDispatchRequestId: email.dispatchRequestId,
      });
      await act(async () => {
        pending.resolve(
          kind === "body"
            ? Response.json({
                status: "retry_dispatched",
                dispatch: "dispatched",
              })
            : Response.json(
                {
                  status: "queued_for_recovery",
                  dispatch: "queued_for_recovery",
                },
                { status: 202 },
              ),
        );
      });
      await expect(screen.findByText(result)).resolves.toBeTruthy();
      expect(screen.getByText("Running")).toBeTruthy();
      expect(screen.queryByRole("button", { name: label })).toBeNull();
      expect(transport.mock.calls[3]?.[0]).toBe(
        "/api/admin/workflows/summaries?allowPartial=1",
      );
      expect(transport).toHaveBeenCalledTimes(4);
      expect(document.activeElement).toBe(screen.getByText(result));
    },
  );
});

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

    const { promise: focusAfterPress, resolve: pressed } =
      Promise.withResolvers<Element | null>();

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

  it("keeps the receipt and allows a fresh recovery read without claiming runs are hidden", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          summaries: partial.summaries,
          counts: partial.counts,
          recoveryUnavailable: true,
        }),
      )
      .mockResolvedValueOnce(workflowAnswer(failedEmail("body")));

    vi.stubGlobal("fetch", fetchMock);
    render(<WorkflowsRoute />);
    await screen.findByText("Donation receipt");
    expect(
      screen.getByText(/email recovery actions are unavailable/i),
    ).toBeTruthy();
    expect(
      screen.queryByText(/runs that need those details are hidden/i),
    ).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Inbound email recovery" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("region", { name: "Inbound email recovery" });
    expect(screen.queryByText("Incomplete results")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("warns about missing routing details and counts only the available runs", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(partial)));
    render(<WorkflowsRoute />);
    await screen.findByText("Donation receipt");

    const notice = screen.getByRole("alert", { name: "Workflow run status" });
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
    expect(
      screen.getByRole("alert", { name: "Workflow run status" }).textContent,
    ).toMatch(/showing the previous results/i);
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

  it.each([401, 403, 404, 409, 410])(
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

  it.each([401, 403, 404, 409, 410])(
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

  it("keeps remaining recovery actions usable if a concurrent page Retry removes the clicked row", async () => {
    const issueA = {
      inboundEmailRowId: "20000000-0000-4000-8000-000000000001",
      failedDispatchRequestId: "10000000-0000-4000-8000-000000000001",
      kind: "routing" as const,
    };

    const issueB = {
      inboundEmailRowId: "20000000-0000-4000-8000-000000000002",
      failedDispatchRequestId: "10000000-0000-4000-8000-000000000002",
      kind: "body" as const,
    };

    const recoveryCheck = Promise.withResolvers<Response>();
    const pageRefresh = Promise.withResolvers<Response>();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          ...partial,
          inboundRecovery: { tenantId: "tenant-1", issues: [issueA, issueB] },
        }),
      )
      .mockReturnValueOnce(recoveryCheck.promise)
      .mockReturnValueOnce(pageRefresh.promise);

    vi.stubGlobal("fetch", fetchMock);
    render(<WorkflowsRoute />);

    const retryA = await screen.findByRole("button", { name: "Retry routing" });
    const retryB = screen.getByRole("button", { name: "Retry body retrieval" });
    const pageRetry = screen.getByRole("button", { name: "Retry" });

    fireEvent.click(retryA);
    expect(retryB.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(pageRetry);

    const onlyB = {
      summaries: partial.summaries,
      counts: partial.counts,
      inboundRecovery: { tenantId: "tenant-1", issues: [issueB] },
    };

    await act(async () => {
      pageRefresh.resolve(Response.json(onlyB));
    });
    expect(screen.queryByRole("button", { name: "Retry routing" })).toBeNull();

    await act(async () => {
      recoveryCheck.resolve(Response.json(onlyB));
    });

    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Retry body retrieval" })
          .getAttribute("aria-disabled"),
      ).not.toBe("true"),
    );
    expect(
      screen.getByText("The selection changed. No retry was sent.", {
        selector: "p",
      }),
    ).toBeTruthy();
  });

  it.each([
    ["Retry", "hidden"],
    ["Retry", "reloading"],
    ["Retry", "reloaded"],
    ["Retry body retrieval", "hidden"],
    ["Retry body retrieval", "reloading"],
    ["Retry body retrieval", "reloaded"],
  ])(
    "withdraws the previous runs when the read %s started is refused after leaving (%s)",
    async (name, when) => {
      const left = Promise.withResolvers<Response>();
      const reload = Promise.withResolvers<Response>();

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          workflowAnswer(
            failedEmail("body"),
            "tenant-1",
            partial.summaries,
            true,
          ),
        )
        .mockReturnValueOnce(left.promise)
        .mockReturnValueOnce(reload.promise);

      vi.stubGlobal("fetch", transport);
      const route = renderWorkflowActivity();
      fireEvent.click(await screen.findByRole("button", { name }));
      route.hide();

      const refuse = async () => {
        await act(async () => {
          left.resolve(new Response(null, { status: 403 }));
        });
        expect(screen.queryByText("Donation receipt")).toBeNull();
      };

      if (when === "hidden") {
        await refuse();
      }

      route.restore();

      if (when === "reloading") {
        await refuse();
      }

      await act(async () => {
        reload.resolve(new Response(null, { status: 503 }));
      });

      if (when === "reloaded") {
        await refuse();
      }

      expect(screen.queryByText("Donation receipt")).toBeNull();
      expect(screen.getByText("Couldn't load workflow runs")).toBeTruthy();
      expect(
        screen
          .getByRole("button", { name: "Retry" })
          .getAttribute("aria-disabled"),
      ).not.toBe("true");
      expect(transport).toHaveBeenCalledTimes(3);
    },
  );

  it.each(["before", "after"] as const)(
    "shows the reload's runs when an older refusal arrives %s them",
    async (order) => {
      const page = Promise.withResolvers<Response>();
      const reload = Promise.withResolvers<Response>();

      vi.stubGlobal(
        "fetch",
        vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(Response.json(partial))
          .mockReturnValueOnce(page.promise)
          .mockReturnValueOnce(reload.promise),
      );
      const route = renderWorkflowActivity();
      fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
      route.hide();
      route.restore();

      const answers = [
        () => page.resolve(new Response(null, { status: 403 })),
        () =>
          reload.resolve(
            Response.json({
              summaries: [run("fresh", "completed", "visible", "Fresh run")],
              counts: { urgent: 0, visible: 1 },
            }),
          ),
      ];

      for (const answer of order === "before" ? answers : answers.reverse()) {
        await act(async () => answer());
        expect(screen.queryByText("Donation receipt")).toBeNull();
      }

      expect(screen.getByText("Fresh run")).toBeTruthy();
      expect(screen.queryByText("Couldn't load workflow runs")).toBeNull();
    },
  );

  it.each(["failed", "unavailable", "other tenant", "verified"] as const)(
    "honors a page refusal unless a newer recovery read verified access (%s)",
    async (outcome) => {
      const email = failedEmail("body");
      const page = Promise.withResolvers<Response>();

      const answers = {
        failed: new Response(null, { status: 503 }),
        unavailable: Response.json({ ...partial, recoveryUnavailable: true }),
        "other tenant": workflowAnswer(email, "tenant-2"),
        verified: workflowAnswer(
          { ...email, inboundRetry: undefined },
          "tenant-1",
          [run("fresh", "completed", "visible", "Fresh run")],
        ),
      };

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          workflowAnswer(email, "tenant-1", partial.summaries, true),
        )
        .mockReturnValueOnce(page.promise)
        .mockResolvedValueOnce(answers[outcome]);

      vi.stubGlobal("fetch", transport);
      render(<WorkflowsRoute />);
      fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
      fireEvent.click(
        screen.getByRole("button", { name: "Retry body retrieval" }),
      );
      await screen.findByText(/No retry was sent/, { selector: "p" });

      await act(async () => {
        page.resolve(new Response(null, { status: 403 }));
      });
      expect(screen.queryByText("Donation receipt")).toBeNull();
      expect(transport).toHaveBeenCalledTimes(3);

      const verified = outcome === "verified";
      expect(screen.queryByText("Fresh run") !== null).toBe(verified);
      expect(screen.queryByText("Couldn't load workflow runs") === null).toBe(
        verified,
      );
      expect(
        screen.queryByRole("button", { name: "Retry body retrieval" }),
      ).toBeNull();
    },
  );

  it.each(["page", "recovery"])(
    "ignores a pending eligibility answer after a page refusal when %s started first",
    async (first) => {
      const email = failedEmail("routing");
      const page = Promise.withResolvers<Response>();
      const eligibility = Promise.withResolvers<Response>();

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          workflowAnswer(email, "tenant-1", partial.summaries, true),
        )
        .mockReturnValueOnce(
          first === "page" ? page.promise : eligibility.promise,
        )
        .mockReturnValueOnce(
          first === "page" ? eligibility.promise : page.promise,
        );

      vi.stubGlobal("fetch", transport);
      render(<WorkflowsRoute />);
      const retry = await screen.findByRole("button", { name: "Retry" });
      const recover = screen.getByRole("button", { name: "Retry routing" });
      fireEvent.click(first === "page" ? retry : recover);
      fireEvent.click(first === "page" ? recover : retry);

      await act(async () => {
        page.resolve(new Response(null, { status: 403 }));
      });
      expect(screen.queryByText("Donation receipt")).toBeNull();
      expect(screen.getByText("Couldn't load workflow runs")).toBeTruthy();

      await act(async () => {
        eligibility.resolve(workflowAnswer(email));
      });
      expect(transport).toHaveBeenCalledTimes(3);
      expect(
        transport.mock.calls.some(([, init]) => init?.method === "POST"),
      ).toBe(false);
      expect(
        screen.queryByRole("region", { name: "Inbound email recovery" }),
      ).toBeNull();
      expect(screen.queryByText(email.subjectId)).toBeNull();
    },
  );

  it("accepts a newer page result after an earlier recovery refusal", async () => {
    const page = Promise.withResolvers<Response>();

    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        workflowAnswer(
          failedEmail("body"),
          "tenant-1",
          partial.summaries,
          true,
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockReturnValueOnce(page.promise);

    vi.stubGlobal("fetch", transport);
    render(<WorkflowsRoute />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry body retrieval" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Couldn't load workflow runs");
    expect(screen.queryByText("Donation receipt")).toBeNull();

    await act(async () => {
      page.resolve(
        Response.json({ summaries: partial.summaries, counts: partial.counts }),
      );
    });
    expect(screen.getByText("Donation receipt")).toBeTruthy();
    expect(screen.queryByText("Couldn't load workflow runs")).toBeNull();
  });

  it("withdraws runs on a newer page refusal even if Check retry status finishes first", async () => {
    const email = failedEmail("body");

    const answer = () =>
      workflowAnswer(email, "tenant-1", partial.summaries, true);

    const check = Promise.withResolvers<Response>();
    const page = Promise.withResolvers<Response>();

    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(answer())
      .mockResolvedValueOnce(answer())
      .mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce(answer())
      .mockReturnValueOnce(check.promise)
      .mockReturnValueOnce(page.promise);

    vi.stubGlobal("fetch", transport);
    render(<WorkflowsRoute />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry body retrieval" }),
    );
    await screen.findByText(/Couldn’t confirm the retry/);
    fireEvent.click(screen.getByRole("button", { name: "Check retry status" }));
    const retry = screen.getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);

    await act(async () => {
      check.resolve(answer());
    });
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(retry);
    expect(
      screen.queryByRole("button", { name: "Retry body retrieval" }),
    ).toBeNull();

    await act(async () => {
      page.resolve(new Response(null, { status: 403 }));
    });
    expect(screen.getByText("Couldn't load workflow runs")).toBeTruthy();
    expect(screen.queryByText("Donation receipt")).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Inbound email recovery" }),
    ).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Retry" }),
    );
  });

  it("does not post from an eligibility check superseded by a page Retry", async () => {
    const email = failedEmail("routing");
    const eligibility = Promise.withResolvers<Response>();
    const page = Promise.withResolvers<Response>();

    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        workflowAnswer(email, "tenant-1", partial.summaries, true),
      )
      .mockReturnValueOnce(eligibility.promise)
      .mockReturnValueOnce(page.promise);

    vi.stubGlobal("fetch", transport);
    render(<WorkflowsRoute />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry routing" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {
      eligibility.resolve(workflowAnswer(email));
    });
    expect(transport).toHaveBeenCalledTimes(3);
    expect(
      transport.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(false);
    await act(async () => {
      page.resolve(new Response(null, { status: 403 }));
    });
    expect(screen.getByText("Couldn't load workflow runs")).toBeTruthy();
  });

  it("keeps the page Retry button working when overlapping page and recovery reads are both refused", async () => {
    const issueA = {
      inboundEmailRowId: "20000000-0000-4000-8000-000000000001",
      failedDispatchRequestId: "10000000-0000-4000-8000-000000000001",
      kind: "routing" as const,
    };

    const recoveryRead = Promise.withResolvers<Response>();
    const pageRead = Promise.withResolvers<Response>();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          ...partial,
          inboundRecovery: { tenantId: "tenant-1", issues: [issueA] },
        }),
      )
      .mockReturnValueOnce(recoveryRead.promise)
      .mockReturnValueOnce(pageRead.promise)
      .mockResolvedValueOnce(
        Response.json({ summaries: partial.summaries, counts: partial.counts }),
      );

    vi.stubGlobal("fetch", fetchMock);
    render(<WorkflowsRoute />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Retry routing" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await act(async () => {
      pageRead.resolve(new Response(null, { status: 403 }));
    });
    await screen.findByText("Couldn't load workflow runs");

    await act(async () => {
      recoveryRead.resolve(new Response(null, { status: 403 }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText(/Showing the latest 1 run/);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("clears a stale refresh error and ignores an older in-flight page read after a newer recovery read succeeds", async () => {
    const issueA = {
      inboundEmailRowId: "20000000-0000-4000-8000-000000000001",
      failedDispatchRequestId: "10000000-0000-4000-8000-000000000001",
      kind: "routing" as const,
    };

    const stalePageRead = Promise.withResolvers<Response>();
    const recoveryRead = Promise.withResolvers<Response>();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          ...partial,
          inboundRecovery: { tenantId: "tenant-1", issues: [issueA] },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockReturnValueOnce(stalePageRead.promise)
      .mockReturnValueOnce(recoveryRead.promise);

    vi.stubGlobal("fetch", fetchMock);
    render(<WorkflowsRoute />);

    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await screen.findByText(/Refresh failed\. Showing the previous results\./);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry routing" }));

    await act(async () => {
      recoveryRead.resolve(
        Response.json({
          summaries: [run("fresh", "completed", "visible", "Fresh run")],
          counts: { urgent: 0, visible: 1 },
          inboundRecovery: { tenantId: "tenant-1", issues: [] },
        }),
      );
    });

    await screen.findByText("Fresh run");
    expect(
      screen.queryByRole("alert", { name: "Workflow run status" }),
    ).toBeNull();

    await act(async () => {
      stalePageRead.resolve(Response.json(partial));
    });

    expect(screen.getByText("Fresh run")).toBeTruthy();
    expect(
      screen.queryByRole("alert", { name: "Workflow run status" }),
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
