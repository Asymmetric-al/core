// @vitest-environment jsdom

import { markRouteRefusal } from "@asym/database/request-scope-headers";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  failedEmail,
  renderWorkflowActivity,
  run,
  setupWorkflowPageDom,
  workflowAnswer,
  WorkflowsRoute,
} from "./workflows-page-fixture";

setupWorkflowPageDom();

describe("Inbound recovery retry receipts from Workflow runs", () => {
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
});
