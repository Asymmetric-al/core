// @vitest-environment jsdom

import { toast } from "sonner";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  parseWorkflowStatusFilter,
  shortWorkflowRecordId,
  summarizeWorkflowRuns,
  workflowStateRank,
  workflowRecordHref,
  WorkflowSummariesTable,
} from "../../../../../../apps/admin/features/mission-control/components/WorkflowSummariesTable";
import type { WorkflowSummaryRow } from "../../../../../../apps/admin/features/mission-control/components/WorkflowSummariesTable";

beforeEach(() => {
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
  vi.unstubAllGlobals();
});

function summary(
  overrides: Partial<WorkflowSummaryRow> = {},
): WorkflowSummaryRow {
  return {
    dispatchRequestId: "req-1",
    productArea: "donations",
    workflowName: "donations/saga.recovery.requested",
    subjectType: "donation_saga_outbox",
    subjectId: "outbox-1",
    state: "retrying",
    attempts: 2,
    lastErrorCode: "workflow_dispatch_failed",
    createdAt: "2026-06-11T00:00:00.000Z",
    dispatchedAt: null,
    notification: {
      level: "visible",
      reason: "Routine retryable failure; automatic recovery continues.",
    },
    ...overrides,
  };
}

describe("workflow identifier labels", () => {
  it("names known workflows and keeps technical identifiers discoverable", () => {
    const view = render(<WorkflowSummariesTable summaries={[summary()]} />);
    expect(view.getByText("Gift recovery")).toBeTruthy();
    expect(view.getByText("Contributions")).toBeTruthy();
    expect(view.getByText("Could not start the workflow")).toBeTruthy();
    expect(view.getByText("workflow_dispatch_failed")).toBeTruthy();
    expect(view.getByTitle("donations/saga.recovery.requested")).toBeTruthy();
  });

  it("retains unknown workflow identifiers", () => {
    const view = render(
      <WorkflowSummariesTable
        summaries={[summary({ workflowName: "new/unknown.workflow" })]}
      />,
    );

    expect(view.getByText("new/unknown.workflow")).toBeTruthy();
  });

  it("writes the plain error reason in text type, and only the code as code", () => {
    render(<WorkflowSummariesTable summaries={[summary()]} />);
    const grid = screen.getByRole("table");
    const reason = within(grid).getByText("Could not start the workflow");
    expect(reason.closest(".font-mono")).toBeNull();
    const code = within(grid).getByText("workflow_dispatch_failed");
    expect(code.closest(".font-mono")).not.toBeNull();
  });

  it("says a retired request was skipped, without claiming another run did the work, and keeps the code", () => {
    for (const code of [
      "inbound_dispatch_superseded",
      "inbound_resume_superseded",
    ]) {
      render(
        <WorkflowSummariesTable
          summaries={[
            summary({
              productArea: "email",
              workflowName: "email/inbound-email.process.requested",
              subjectType: "email_inbound_message",
              state: "completed",
              lastErrorCode: code,
            }),
          ]}
        />,
      );
      const grid = screen.getByRole("table");
      expect(
        within(grid).getByText("Skipped: this request is no longer current"),
      ).toBeTruthy();
      expect(within(grid).queryByText(/newer run/i)).toBeNull();
      expect(within(grid).getByText(code).closest(".font-mono")).not.toBeNull();
      cleanup();
    }
  });

  it("wraps a long error code at its underscores inside its column instead of overflowing it", () => {
    const longCode =
      "inbound_email_record_attachments_provider_error_with_detail";

    for (const width of [1440, 390]) {
      vi.stubGlobal("innerWidth", width);
      render(
        <WorkflowSummariesTable
          summaries={[summary({ lastErrorCode: longCode })]}
        />,
      );
      const code = screen.getByText(longCode);
      expect(code.className).not.toContain("break-all");
      expect(code.className).toContain("break-words");
      expect(code.querySelectorAll("wbr")).toHaveLength(
        longCode.split("_").length - 1,
      );
      expect(code.textContent).toBe(longCode);
      expect(code.closest(".truncate")).toBeNull();
      cleanup();
    }
  });

  it("keeps a code it has no name for, as code", () => {
    render(
      <WorkflowSummariesTable
        summaries={[summary({ lastErrorCode: "brand_new_code" })]}
      />,
    );
    const grid = screen.getByRole("table");
    expect(
      within(grid).getByText("brand_new_code").closest(".font-mono"),
    ).not.toBeNull();
  });
});

describe("WorkflowSummariesTable record IDs on wide screens", () => {
  it("shortens a long record ID instead of clipping it, and copies it in full", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const longId = "7c1e4a52-9b3d-4f0e-8a21-5d6c7b8e9f01";
    render(
      <WorkflowSummariesTable summaries={[summary({ subjectId: longId })]} />,
    );
    const grid = screen.getByRole("table");
    expect(within(grid).getByText("7c1e4a52…9f01")).toBeTruthy();
    expect(within(grid).queryByText(longId)).toBeNull();
    fireEvent.click(
      within(grid).getByRole("button", { name: `Copy record ID ${longId}` }),
    );
    expect(writeText).toHaveBeenCalledWith(longId);
  });

  it("still finds a run by its full record ID", () => {
    const longId = "7c1e4a52-9b3d-4f0e-8a21-5d6c7b8e9f01";
    render(
      <WorkflowSummariesTable
        summaries={[
          summary({ subjectId: longId }),
          summary({ dispatchRequestId: "req-2", subjectId: "outbox-2" }),
        ]}
      />,
    );
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: longId },
    });
    const grid = screen.getByRole("table");
    expect(within(grid).getAllByRole("row")).toHaveLength(2);
    expect(within(grid).getByText("7c1e4a52…9f01")).toBeTruthy();
  });
});

describe("WorkflowSummariesTable (#298)", () => {
  it("lists every run it is given, not the first page of ten", () => {
    const runs = Array.from({ length: 15 }, (_, index) =>
      summary({
        dispatchRequestId: `req-${index + 1}`,
        subjectId: `outbox-${index + 1}`,
      }),
    );

    render(<WorkflowSummariesTable summaries={runs} />);

    const table = within(
      screen.getByRole("region", { name: "Workflow runs" }),
    ).getByRole("table");

    expect(table.querySelectorAll("tbody tr")).toHaveLength(15);
  });

  it("renders a named grid with sortable column headers", () => {
    render(<WorkflowSummariesTable summaries={[summary()]} />);

    expect(screen.getByRole("region", { name: "Workflow runs" })).toBeTruthy();
    expect(screen.getByRole("table")).toBeTruthy();

    for (const header of [
      "Workflow",
      "Record",
      "Status",
      "Attempts",
      "Requested",
      "Attention",
    ]) {
      expect(
        screen.getByRole("columnheader", { name: new RegExp(header) }),
      ).toBeTruthy();
    }
  });

  it("still renders a state the client does not know", () => {
    render(
      <WorkflowSummariesTable
        summaries={[
          summary({
            state: "paused_for_review",
          }),
        ]}
      />,
    );
    expect(screen.getByText("paused for review")).toBeTruthy();
  });

  it("shows summary states and urgent alerts without raw internals", () => {
    render(
      <WorkflowSummariesTable
        summaries={[
          summary(),
          summary({
            dispatchRequestId: "req-2",
            state: "dead_letter",
            notification: { level: "urgent", reason: "Needs staff review." },
          }),
        ]}
      />,
    );

    expect(screen.getByText("Retrying")).toBeTruthy();
    expect(screen.getByText("Stopped")).toBeTruthy();
    expect(screen.getByText("Urgent")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/sk_|signed|stack|payload/i);
  });

  it.each([1200, 390])(
    "identifies the active Support agent who can save a route at %i px",
    (width) => {
      vi.stubGlobal("innerWidth", width);
      render(
        <WorkflowSummariesTable
          summaries={[
            summary({
              dispatchRequestId: "req-3",
              productArea: "email",
              workflowName: "email/inbound-email.process.requested",
              subjectType: "email_inbound_message",
              subjectId: "in-1",
              state: "action_required",
              lastErrorCode: null,
              notification: {
                level: "urgent",
                reason: "Staff action is required (inbound routing review).",
              },
            }),
          ]}
        />,
      );

      const grid =
        width === 390
          ? screen.getByRole("list", { name: "Workflow runs" })
          : screen.getByRole("table");

      expect(within(grid).getByText("Held for routing")).toBeTruthy();
      expect(within(grid).getByText("Waiting for Support")).toBeTruthy();
      expect(grid.textContent).not.toMatch(/administrator/i);
      expect(within(grid).queryByText("Urgent")).toBeNull();
      expect(within(grid).queryByText(/Staff action is required/)).toBeNull();
      // The information stays: what it is and who resolves it.
      expect(grid.textContent).toContain("Inbound email");
      expect(
        within(grid).getByText(/active Support agent.*save a route.*API/i),
      ).toBeTruthy();
    },
  );

  it("shows an email that Support keeps as waiting for an administrator, with the reason", () => {
    const reason = "No inbox has the exact address it came to.";

    const runs = [
      summary({
        workflowName: "email/inbound-email.process.requested",
        subjectType: "email_inbound_message",
        state: "on_hold",
        lastErrorCode: null,
        notification: { level: "visible", reason },
      }),
    ];

    expect(summarizeWorkflowRuns(runs)).toMatchObject({
      waitingOnStaff: 1,
      inProgress: 0,
      stateNotKnown: 0,
    });

    render(<WorkflowSummariesTable summaries={runs} status="waitingOnStaff" />);
    const grid = screen.getByRole("table");

    expect(within(grid).getByText("On hold")).toBeTruthy();
    expect(within(grid).getByText("Waiting for an administrator")).toBeTruthy();
    expect(within(grid).getByText(reason)).toBeTruthy();
    expect(within(grid).queryByText(/No review screen yet/)).toBeNull();
  });

  it("shows an email whose time ran out as ended, with the reason", () => {
    const reason =
      "Support couldn’t deliver it within 14 days, so its text was deleted.";

    const runs = [
      summary({
        workflowName: "email/inbound-email.process.requested",
        subjectType: "email_inbound_message",
        state: "expired",
        lastErrorCode: null,
        notification: { level: "visible", reason },
      }),
    ];

    expect(summarizeWorkflowRuns(runs)).toMatchObject({
      failedOrStopped: 1,
      stateNotKnown: 0,
    });

    render(
      <WorkflowSummariesTable summaries={runs} status="failedOrStopped" />,
    );
    const grid = screen.getByRole("table");

    expect(within(grid).getByText("Expired")).toBeTruthy();
    expect(within(grid).getByText(reason)).toBeTruthy();
    expect(within(grid).queryByText("Urgent")).toBeNull();
  });

  it("counts a current hold once and keeps its unknown run attribution visible", () => {
    const runs = [
      summary({
        dispatchRequestId: "req-unknown",
        workflowName: "email/inbound-email.process.requested",
        subjectType: "email_inbound_message",
        state: "unconfirmed",
        routingReviewPending: true,
        notification: {
          level: "visible",
          reason: "The run that opened this review is unknown.",
        },
      }),
    ];

    expect(summarizeWorkflowRuns(runs)).toMatchObject({
      waitingOnStaff: 1,
      notConfirmed: 0,
    });

    const view = render(
      <WorkflowSummariesTable summaries={runs} status="waitingOnStaff" />,
    );

    expect(screen.getByText("Unconfirmed")).toBeTruthy();
    expect(screen.getByText("Waiting for Support")).toBeTruthy();
    expect(
      screen.getByText(/active Support agent.*save a route.*API/i),
    ).toBeTruthy();
    view.rerender(
      <WorkflowSummariesTable summaries={runs} status="notConfirmed" />,
    );
    expect(screen.queryByText("Unconfirmed")).toBeNull();
  });

  it("leaves held email out of the urgent filter but keeps it under its own status", () => {
    const runs = [
      summary({
        dispatchRequestId: "req-held",
        workflowName: "email/inbound-email.process.requested",
        subjectType: "email_inbound_message",
        subjectId: "in-1",
        state: "action_required",
        notification: {
          level: "urgent",
          reason: "Staff action is required (inbound routing review).",
        },
      }),
      summary({
        dispatchRequestId: "req-stopped",
        workflowName: "donations/saga.recovery.requested",
        state: "dead_letter",
        notification: { level: "urgent", reason: "Needs staff review." },
      }),
    ];

    const { rerender } = render(
      <WorkflowSummariesTable summaries={runs} status="urgent" />,
    );

    const rowNames = () =>
      Array.from(
        screen.getByRole("table").querySelectorAll("tbody tr"),
        (row) => row.textContent ?? "",
      );

    expect(rowNames()).toHaveLength(1);
    expect(rowNames()[0]).toContain("donations/saga.recovery.requested");

    rerender(
      <WorkflowSummariesTable summaries={runs} status="waitingOnStaff" />,
    );
    expect(rowNames()).toHaveLength(1);
    expect(rowNames()[0]).toContain("email/inbound-email.process.requested");
  });

  it("keeps the error code beside an urgent run's plain reason, for escalation", () => {
    render(
      <WorkflowSummariesTable
        summaries={[
          summary({
            lastErrorCode: "provider_rejected",
            state: "failed",
            notification: { level: "urgent", reason: "Provider rejected it" },
          }),
        ]}
      />,
    );
    const grid = screen.getByRole("table");
    expect(within(grid).getByText("Provider rejected it")).toBeTruthy();
    expect(within(grid).getByText("provider_rejected")).toBeTruthy();
  });

  it("shows unconfirmed retries with the current attachment facts outside the In progress filter", () => {
    const reason = "Retry outcome unknown. Attachments are available now.";

    const runs = [
      summary({
        state: "unconfirmed",
        lastErrorCode: null,
        notification: { level: "visible", reason },
      }),
      summary({
        dispatchRequestId: "req-2",
        state: "processing",
        lastErrorCode: null,
      }),
    ];

    const view = render(<WorkflowSummariesTable summaries={runs} />);
    expect(screen.getByText("Unconfirmed")).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
    expect(summarizeWorkflowRuns(runs)).toMatchObject({
      notConfirmed: 1,
      stateNotKnown: 0,
      inProgress: 1,
      completed: 0,
      failedOrStopped: 0,
    });
    view.rerender(
      <WorkflowSummariesTable summaries={runs} status="inProgress" />,
    );
    expect(screen.queryByText("Unconfirmed")).toBeNull();
    expect(screen.getByText("Running")).toBeTruthy();
    view.rerender(
      <WorkflowSummariesTable summaries={runs} status="notConfirmed" />,
    );
    expect(screen.getByText("Unconfirmed")).toBeTruthy();
    expect(screen.queryByText("Running")).toBeNull();
  });

  it("FR-146: shows a run that was not needed any more as finished, with its reason, and never as in progress or failed", () => {
    const reason =
      "The invitation was revoked or had expired before its email was sent, so no email went out.";

    const runs = [
      summary({
        workflowName: "membership/invitation.requested",
        state: "not_needed",
        lastErrorCode: null,
        notification: { level: "visible", reason },
      }),
    ];

    const view = render(<WorkflowSummariesTable summaries={runs} />);
    expect(screen.getByText("Not needed")).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
    expect(summarizeWorkflowRuns(runs)).toMatchObject({
      inProgress: 0,
      completed: 1,
      failedOrStopped: 0,
      stateNotKnown: 0,
    });
    view.rerender(
      <WorkflowSummariesTable summaries={runs} status="completed" />,
    );
    expect(screen.getByText("Not needed")).toBeTruthy();
    view.rerender(
      <WorkflowSummariesTable summaries={runs} status="inProgress" />,
    );
    expect(screen.queryByText("Not needed")).toBeNull();
    expect(workflowStateRank("not_needed")).toBeGreaterThan(
      workflowStateRank("processing"),
    );
  });

  it("takes its status filter from the page, so a link or callout can set it", () => {
    const onStatusChange = vi.fn<() => void>();
    render(
      <WorkflowSummariesTable
        status="failedOrStopped"
        onStatusChange={onStatusChange}
        summaries={[
          summary(),
          summary({
            dispatchRequestId: "req-2",
            workflowName: "receipts/send",
            state: "dead_letter",
          }),
        ]}
      />,
    );
    const grid = screen.getByRole("table");
    expect(within(grid).getAllByRole("row")).toHaveLength(2);
    expect(within(grid).getByText("receipts/send")).toBeTruthy();
  });

  it("links a run to its record where staff have a page for it", () => {
    expect(workflowRecordHref("donation", "don_1")).toBe(
      "/contributions?gift=don_1",
    );
    expect(workflowRecordHref("donor", "d 2")).toBe("/crm?donor=d%202");
    expect(workflowRecordHref("support_conversation_move", "c-3")).toBe(
      "/support?id=c-3",
    );
    // Internal records (outbox rows, raw provider events) have no page.
    expect(workflowRecordHref("donation_saga_outbox", "outbox-1")).toBeNull();
    expect(workflowRecordHref("stripe_raw_event", "evt_1")).toBeNull();
  });

  it("lets staff open the record behind an urgent run from the row", () => {
    render(
      <WorkflowSummariesTable
        summaries={[
          summary({
            subjectType: "donation",
            subjectId: "don_4200",
            notification: { level: "urgent", reason: "Provider rejected it" },
          }),
        ]}
      />,
    );
    const grid = screen.getByRole("table");
    const link = within(grid).getByRole("link", { name: /Donation/ });
    expect(link.getAttribute("href")).toBe("/contributions?gift=don_4200");
  });

  it("renders a quiet empty state", () => {
    render(<WorkflowSummariesTable summaries={[]} />);

    expect(screen.getByText("No workflow runs yet")).toBeTruthy();
  });

  it("filters runs by status, so failed or stopped runs can be listed alone", () => {
    render(
      <WorkflowSummariesTable
        summaries={[
          summary(),
          summary({
            dispatchRequestId: "req-2",
            workflowName: "receipts/send",
            state: "dead_letter",
          }),
        ]}
      />,
    );
    const grid = screen.getByRole("table");
    expect(within(grid).getAllByRole("row")).toHaveLength(3);
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search workflow runs" }),
      {
        target: { value: "receipts" },
      },
    );
    expect(within(grid).getAllByRole("row")).toHaveLength(2);
    expect(within(grid).getByText("receipts/send")).toBeTruthy();
  });

  it("shows status and urgency on phone cards, not only on wide screens", () => {
    vi.stubGlobal("innerWidth", 390);
    render(
      <WorkflowSummariesTable
        summaries={[
          summary({
            state: "dead_letter",
            notification: { level: "urgent", reason: "Needs staff review." },
          }),
        ]}
      />,
    );
    expect(screen.queryByRole("table")).toBeNull();
    const card = screen.getByRole("list", { name: "Workflow runs" });
    expect(within(card).getByText("Stopped")).toBeTruthy();
    expect(within(card).getByText("Urgent")).toBeTruthy();
    expect(within(card).getByText("Needs staff review.")).toBeTruthy();
    // The record the run acts on stays visible on phones.
    expect(within(card).getByText("outbox-1")).toBeTruthy();
  });
});

describe("WorkflowSummariesTable on phones", () => {
  it("shortens a long record ID to both ends so IDs that share a prefix differ", () => {
    expect(shortWorkflowRecordId("8f14e45f-ceea-467a-9575-1e2b3c4d5e6f")).toBe(
      "8f14e45f…5e6f",
    );
    // Prefixed IDs keep the part that tells them apart.
    expect(shortWorkflowRecordId("donation_saga_outbox_4200")).toBe(
      "donation…4200",
    );
    expect(shortWorkflowRecordId("donation_saga_outbox_4205")).toBe(
      "donation…4205",
    );
    // IDs short enough to read are shown whole.
    expect(shortWorkflowRecordId("donation_4200")).toBe("donation_4200");
    expect(shortWorkflowRecordId("donation_4205")).toBe("donation_4205");
    expect(shortWorkflowRecordId("outbox-1")).toBe("outbox-1");
    // Shortening has to pay for the ellipsis and the copy step: an ID only
    // a few characters longer than the short form stays whole.
    expect(shortWorkflowRecordId("donation_420015")).toBe("donation_420015");
    expect(shortWorkflowRecordId("donation_outbox_4200")).toBe(
      "donation_outbox_4200",
    );
    expect(shortWorkflowRecordId("donation_outbox_42001")).toBe(
      "donation…2001",
    );
  });

  it("lets touch users copy a shortened record ID in full", async () => {
    const toastStart = toast.getHistory().length;
    const notificationId: unknown = expect.any(Number);
    vi.stubGlobal("innerWidth", 390);
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const longId = "8f14e45f-ceea-467a-9575-1e2b3c4d5e6f";
    render(
      <WorkflowSummariesTable summaries={[summary({ subjectId: longId })]} />,
    );
    const card = screen.getByRole("list", { name: "Workflow runs" });
    const id = within(card).getByText("8f14e45f…5e6f");
    expect(id.className).not.toContain("break-all");

    // A button touch can reach carries the full value, not only a title.
    const copy = within(card).getByRole("button", {
      name: `Copy record ID ${longId}`,
    });

    fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith(longId);
    await vi.waitFor(() =>
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "success",
        title: "Record ID copied",
        dismissible: true,
        id: notificationId,
      }),
    );
  });

  it("says the copy failed when the clipboard refuses the record ID", async () => {
    const toastStart = toast.getHistory().length;
    const notificationId: unknown = expect.any(Number);
    vi.stubGlobal("innerWidth", 390);
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const longId = "8f14e45f-ceea-467a-9575-1e2b3c4d5e6f";
    render(
      <WorkflowSummariesTable summaries={[summary({ subjectId: longId })]} />,
    );
    const card = screen.getByRole("list", { name: "Workflow runs" });

    fireEvent.click(
      within(card).getByRole("button", { name: `Copy record ID ${longId}` }),
    );
    await vi.waitFor(() =>
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "error",
        title: "Couldn't copy to the clipboard.",
        dismissible: true,
        id: notificationId,
      }),
    );
    expect(toast.getHistory().slice(toastStart)).not.toContainEqual({
      type: "success",
      title: "Record ID copied",
      dismissible: true,
      id: notificationId,
    });
  });

  it("does not offer to copy a record ID shown in full", () => {
    vi.stubGlobal("innerWidth", 390);
    render(<WorkflowSummariesTable summaries={[summary()]} />);
    const card = screen.getByRole("list", { name: "Workflow runs" });
    expect(within(card).getByText("outbox-1")).toBeTruthy();
    expect(
      within(card).queryByRole("button", { name: /copy record id/i }),
    ).toBeNull();
  });

  it("keeps the status badge on the name's line instead of wrapping it", () => {
    vi.stubGlobal("innerWidth", 390);
    render(<WorkflowSummariesTable summaries={[summary()]} />);
    const card = screen.getByRole("list", { name: "Workflow runs" });
    const row = within(card).getByText("Retrying").parentElement;
    assert.isNotNull(row);
    expect(row.className).not.toContain("flex-wrap");
  });

  it("offers a sort control where the cards have no column headers", () => {
    vi.stubGlobal("innerWidth", 390);
    render(<WorkflowSummariesTable summaries={[summary()]} />);
    expect(
      screen.getByRole("combobox", { name: "Sort workflow runs" }),
    ).toBeTruthy();
  });

  it("gives the desktop search room for its whole placeholder", () => {
    render(<WorkflowSummariesTable summaries={[summary()]} />);

    const search = screen.getByRole("searchbox", {
      name: "Search workflow runs",
    });

    expect(search.getAttribute("placeholder")).toBe(
      "Search by workflow or record…",
    );
    // The shared default (sm:w-64) cut the placeholder off at desktop
    // widths; the wrapper is the search's outermost element.
    const group = search.closest("[data-slot=input-group]");
    assert.isNotNull(group);
    const wrapper = group.parentElement;
    assert.isNotNull(wrapper);
    expect(wrapper.className).toContain("sm:w-80");
    expect(wrapper.className).not.toContain("sm:w-64");
  });

  it("has no extra sort control beside the sortable headers on wide screens", () => {
    render(<WorkflowSummariesTable summaries={[summary()]} />);
    expect(
      screen.queryByRole("combobox", { name: "Sort workflow runs" }),
    ).toBeNull();
  });
});

describe("WorkflowSummariesTable, runs Core only handed off", () => {
  const invitation = summary({
    dispatchRequestId: "req-invitation",
    productArea: "identity",
    workflowName: "membership/invitation.requested",
    subjectType: "membership_invitation",
    subjectId: "invitation-1",
    state: "handed_off",
    attempts: 1,
    lastErrorCode: null,
  });

  const resend = summary({
    dispatchRequestId: "req-resend",
    productArea: "contributions",
    workflowName: "contributions/receipt-resend.requested",
    subjectType: "staged_gift",
    subjectId: "gift-1",
    state: "handed_off",
    attempts: 1,
    lastErrorCode: null,
  });

  const recovery = summary({ state: "processing" });

  it.each([
    ["invitation", invitation, "Member invitation", "Members", "Invitation"],
    ["receipt resend", resend, "Receipt resend", "Contributions", "Gift"],
  ])(
    "says a dispatched %s was handed off, in plain words, and never that it is running",
    (_label, run, workflow, area, record) => {
      render(<WorkflowSummariesTable summaries={[run]} />);
      const row = within(screen.getByRole("table"));

      expect(row.getByText("Handed off")).toBeTruthy();
      expect(row.queryByText("Running")).toBeNull();
      expect(row.getByText(workflow)).toBeTruthy();
      expect(row.getByText(area)).toBeTruthy();
      expect(row.getByText(record)).toBeTruthy();
    },
  );

  it("lists handed-off runs under their own filter and only running work under In progress", () => {
    const runs = [invitation, resend, recovery];

    const names = () =>
      Array.from(
        screen.getByRole("table").querySelectorAll("tbody tr"),
        (row) => row.querySelector("[title]")?.getAttribute("title"),
      );

    const view = render(
      <WorkflowSummariesTable summaries={runs} status="handedOff" />,
    );

    expect(names()).toHaveLength(2);
    expect(new Set(names())).toEqual(
      new Set([
        "contributions/receipt-resend.requested",
        "membership/invitation.requested",
      ]),
    );
    view.rerender(
      <WorkflowSummariesTable summaries={runs} status="inProgress" />,
    );
    expect(names()).toEqual(["donations/saga.recovery.requested"]);
    view.rerender(
      <WorkflowSummariesTable summaries={runs} status="completed" />,
    );
    expect(screen.getByText("No runs match")).toBeTruthy();
  });

  it("offers Handed off as a filter a link can open", () => {
    expect(parseWorkflowStatusFilter("handedOff")).toBe("handedOff");
  });
});

describe("workflowStateRank", () => {
  it("sorts statuses by how much they need staff, not by their raw keys", () => {
    const states = [
      "completed",
      "handed_off",
      "dispatching",
      "processing",
      "retrying",
      "expired",
      "on_hold",
      "action_required",
      "dead_letter",
      "failed",
    ];

    expect(
      [...states].sort((a, b) => workflowStateRank(a) - workflowStateRank(b)),
    ).toEqual([
      "failed",
      "dead_letter",
      "action_required",
      "on_hold",
      "retrying",
      "processing",
      "dispatching",
      "handed_off",
      "completed",
      "expired",
    ]);
    // A state the client does not know sorts after the known ones.
    expect(workflowStateRank("paused_for_review")).toBeGreaterThan(
      workflowStateRank("completed"),
    );
  });
});

describe("summarizeWorkflowRuns", () => {
  it("puts every run in exactly one state bucket", () => {
    const counts = summarizeWorkflowRuns([
      summary({ state: "dispatching" }),
      summary({ state: "processing" }),
      summary({ state: "retrying" }),
      summary({ state: "action_required" }),
      summary({ state: "handed_off" }),
      summary({ state: "completed" }),
      summary({ state: "failed" }),
      summary({ state: "dead_letter" }),
      summary({ state: "needs_attention" }),
      summary({ state: "stopped" }),
      summary({ state: "unconfirmed" }),
    ]);

    expect(counts).toEqual({
      inProgress: 3,
      waitingOnStaff: 1,
      handedOff: 1,
      completed: 1,
      failedOrStopped: 3,
      needsAttention: 1,
      notConfirmed: 1,
      stateNotKnown: 0,
    });
  });

  it("counts a run in a state the page does not know as not known, in no other bucket", () => {
    expect(
      summarizeWorkflowRuns([
        summary({ state: "paused_by_operator" }),
        summary({ state: "constructor" }),
        summary({ state: "completed" }),
      ]),
    ).toEqual({
      inProgress: 0,
      waitingOnStaff: 0,
      handedOff: 0,
      completed: 1,
      failedOrStopped: 0,
      needsAttention: 0,
      notConfirmed: 0,
      stateNotKnown: 2,
    });
  });
});

describe("parseWorkflowStatusFilter", () => {
  it("reads only the filters the page offers and lists every run otherwise", () => {
    expect(parseWorkflowStatusFilter("failedOrStopped")).toBe(
      "failedOrStopped",
    );
    expect(parseWorkflowStatusFilter("urgent")).toBe("urgent");

    for (const value of [
      null,
      undefined,
      "",
      "nonsense",
      // Inherited object keys: an `in` check would accept these and the
      // list would then crash on them.
      "constructor",
      "toString",
      "__proto__",
      "hasOwnProperty",
    ]) {
      expect(parseWorkflowStatusFilter(value), String(value)).toBe("all");
    }
  });

  it("lists runs instead of crashing when the URL names an inherited key", () => {
    expect(() =>
      render(
        <WorkflowSummariesTable
          summaries={[summary()]}
          status={parseWorkflowStatusFilter("constructor")}
        />,
      ),
    ).not.toThrow();
    expect(screen.getByRole("table")).toBeTruthy();
  });
});
