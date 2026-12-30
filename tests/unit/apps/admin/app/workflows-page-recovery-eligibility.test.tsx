// @vitest-environment jsdom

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
  navigation,
  renderWorkflowActivity,
  respond,
  run,
  setupWorkflowPageDom,
  workflowAnswer,
  WorkflowsRoute,
} from "./workflows-page-fixture";

setupWorkflowPageDom();

describe("Inbound recovery eligibility from Workflow runs", () => {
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
