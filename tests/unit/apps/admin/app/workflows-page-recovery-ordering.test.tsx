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
  renderWorkflowActivity,
  run,
  setupWorkflowPageDom,
  workflowAnswer,
  WorkflowsRoute,
} from "./workflows-page-fixture";

setupWorkflowPageDom();

describe("Inbound recovery request ordering from Workflow runs", () => {
  const partial = {
    summaries: [run("a", "completed", "visible", "Donation receipt")],
    counts: { urgent: 0, visible: 1 },
    routingUnavailable: true,
  };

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
