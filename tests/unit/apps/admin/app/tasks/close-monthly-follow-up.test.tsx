// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FollowUpsGrid } from "../../../../../../apps/admin/app/(app)/tasks/follow-ups-grid";

import { MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY } from "@asym/database/hooks";
import type { MissionControlNeedsAttentionItem } from "@asym/database/hooks";
import {
  LocaleFormatProvider,
  createLocaleFormatters,
} from "@asym/lib/hooks/use-locale-format";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const ITEM = "80000000-0000-4000-8000-000000000001";
const TASK = "90000000-0000-4000-8000-000000000001";
const IN_PLACE = "What was asked for is in place";
const NOT_IN_PLACE = "What was asked for is not in place";
const DISMISS = "Nobody needs to act on this";

const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
let client: QueryClient;

function followUp(
  change: Partial<MissionControlNeedsAttentionItem> = {},
): MissionControlNeedsAttentionItem {
  return {
    id: ITEM,
    taskId: TASK,
    issueType: "recurring_request_unconfirmed",
    issueLabel: "Monthly gift request",
    urgency: "high",
    status: "open",
    summary: "The payment provider has not confirmed a card change.",
    contributionId: null,
    donorId: null,
    destination: "monthly_gifts",
    firstSeenAt: "2026-11-01T00:00:00Z",
    lastSeenAt: "2026-11-01T00:00:00Z",
    ...change,
  };
}

function show(items: MissionControlNeedsAttentionItem[]) {
  const page = (listed: MissionControlNeedsAttentionItem[]) => (
    <QueryClientProvider client={client}>
      <LocaleFormatProvider
        value={createLocaleFormatters(
          { locale: "en-US", timeZone: "UTC" },
          true,
        )}
      >
        <FollowUpsGrid items={listed} />
      </LocaleFormatProvider>
    </QueryClientProvider>
  );

  const view = render(page(items));

  return {
    list: (listed: MissionControlNeedsAttentionItem[]) =>
      view.rerender(page(listed)),
  };
}

function openDialog(label = "Monthly gift request") {
  fireEvent.click(
    screen.getByRole("button", { name: `Close follow-up: ${label}` }),
  );

  return within(screen.getByRole("dialog"));
}

function answer(outcome: string) {
  return Response.json({
    result: { outcome, item_id: ITEM, task_id: TASK },
    requestId: "request",
  });
}

async function sent() {
  const [url, init] = request.mock.calls[0] ?? [];

  const body: unknown = await new Response(init?.body).json();

  return { url, method: init?.method, body };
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
  request.mockReset();
  vi.stubGlobal("fetch", request);
  vi.spyOn(toast, "success").mockReturnValue("toast");
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("closing a monthly gift follow-up", () => {
  it("offers it only on the monthly gift follow-ups", () => {
    show([
      followUp(),
      followUp({
        id: "payment",
        issueType: "recurring_skip_paid",
        issueLabel: "Paid on a skipped date",
      }),
      followUp({
        id: "receipt",
        issueType: "receipt_failed",
        issueLabel: "Receipt",
      }),
      followUp({
        id: "older",
        issueType: "recurring_gift_issue",
        issueLabel: "Recurring gift",
      }),
    ]);

    expect(
      screen
        .getAllByRole("button", { name: /^Close follow-up/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Close follow-up: Monthly gift request",
      "Close follow-up: Paid on a skipped date",
    ]);
    expect(
      screen.getAllByRole("link", { name: "Open monthly gifts" }),
    ).toHaveLength(4);
  });

  it("says what closing does not do before staff answer", () => {
    show([followUp()]);
    const dialog = openDialog();

    expect(
      dialog.getByText("The payment provider has not confirmed a card change."),
    ).toBeTruthy();
    expect(
      dialog.getByText(
        "Your answer is kept in the audit log. Nothing is sent to the payment provider, and the monthly gift does not change. The request stays unconfirmed until the payment provider confirms it.",
      ),
    ).toBeTruthy();
  });

  it.each([
    [IN_PLACE, "in_place", "settled", "Answer recorded. Follow-up closed."],
    [
      NOT_IN_PLACE,
      "not_in_place",
      "settled",
      "Answer recorded. Follow-up closed.",
    ],
    [DISMISS, "dismissed", "dismissed", "Follow-up dismissed."],
    [
      IN_PLACE,
      "in_place",
      "already_closed",
      "This follow-up was already closed. Nothing more was recorded.",
    ],
  ])(
    "sends %s once with the reason and reads the list again",
    async (choice, outcome, answered, said) => {
      request.mockResolvedValue(answer(answered));
      const invalidate = vi.spyOn(client, "invalidateQueries");
      show([followUp()]);
      const dialog = openDialog();

      fireEvent.click(dialog.getByRole("radio", { name: choice }));
      fireEvent.change(dialog.getByRole("textbox", { name: "Reason" }), {
        target: { value: "  Checked in the dashboard  " },
      });
      const submit = dialog.getByRole("button", { name: "Close follow-up" });
      fireEvent.click(submit);
      fireEvent.click(submit);

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(request).toHaveBeenCalledOnce();
      await expect(sent()).resolves.toEqual({
        url: `/api/admin/recurring/follow-ups/${ITEM}/close`,
        method: "POST",
        body: { outcome, reason: "Checked in the dashboard" },
      });
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(said);
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
      });
    },
  );

  it("does not offer 'not in place' for a stop, because the donor can still be charged", () => {
    show([followUp({ destination: "stopping_monthly_gifts" })]);
    const dialog = openDialog();

    expect(
      dialog.getAllByRole("radio").map((radio) => radio.getAttribute("value")),
    ).toHaveLength(2);
    expect(dialog.queryByRole("radio", { name: NOT_IN_PLACE })).toBeNull();
    expect(dialog.getByRole("radio", { name: IN_PLACE })).toBeTruthy();
    expect(dialog.getByRole("radio", { name: DISMISS })).toBeTruthy();
  });

  it("asks for an answer and a reason before it sends anything", () => {
    show([followUp()]);
    const dialog = openDialog();
    fireEvent.click(dialog.getByRole("button", { name: "Close follow-up" }));

    expect(dialog.getByText("Choose an answer.")).toBeTruthy();
    expect(
      dialog.getByText("Give a reason of at least 3 characters."),
    ).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it("only dismisses a follow-up that is not about a request", async () => {
    request.mockResolvedValue(answer("dismissed"));
    show([
      followUp({
        issueType: "recurring_reconciliation",
        issueLabel: "Monthly payment review",
      }),
    ]);
    const dialog = openDialog("Monthly payment review");

    expect(dialog.queryByRole("radio")).toBeNull();
    expect(
      dialog.getByText(
        "Your reason is kept in the audit log. Nothing is sent to the payment provider, and no gift or payment changes.",
      ),
    ).toBeTruthy();
    fireEvent.change(dialog.getByRole("textbox", { name: "Reason" }), {
      target: { value: "Refunded by the bank" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Dismiss follow-up" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await expect(sent()).resolves.toMatchObject({
      body: { outcome: "dismissed", reason: "Refunded by the bank" },
    });
  });

  it("keeps the dialog and the reason when the server refuses", async () => {
    request.mockResolvedValue(
      Response.json(
        {
          error: "This follow-up changed. Reload the follow-ups and try again.",
        },
        { status: 409 },
      ),
    );
    const invalidate = vi.spyOn(client, "invalidateQueries");
    show([followUp()]);
    const dialog = openDialog();
    fireEvent.click(dialog.getByRole("radio", { name: IN_PLACE }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Reason" }), {
      target: { value: "Checked" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Close follow-up" }));

    const alert = await dialog.findByRole("alert");
    expect(alert.textContent).toContain(
      "This follow-up changed. Reload the follow-ups and try again.",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
    });
    expect(
      dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Reason" })
        .value,
    ).toBe("Checked");
  });

  it("does not claim success or failure when no answer came back, even after the row is gone", async () => {
    request.mockRejectedValue(new TypeError("network"));
    const view = show([followUp()]);
    const dialog = openDialog();
    fireEvent.click(dialog.getByRole("radio", { name: DISMISS }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Reason" }), {
      target: { value: "Checked" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Close follow-up" }));

    await dialog.findByRole("alert");
    view.list([]);
    expect(within(screen.getByRole("dialog")).getByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "The change may have been made",
    );
    expect(toast.success).not.toHaveBeenCalled();
  });
});
