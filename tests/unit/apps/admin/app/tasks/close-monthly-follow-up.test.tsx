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

import { TasksPageContent } from "../../../../../../apps/admin/app/(app)/tasks/tasks-content";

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

const LIST = "/api/admin/mission-control/needs-attention";

const CARD_CHANGE = "The payment provider has not confirmed a card change.";

const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const reload = vi.fn<() => Promise<Response>>();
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
    summary: CARD_CHANGE,
    contributionId: null,
    donorId: null,
    destination: "monthly_gifts",
    firstSeenAt: "2026-11-01T00:00:00Z",
    lastSeenAt: "2026-11-01T00:00:00Z",
    ...change,
  };
}

function listed(items: MissionControlNeedsAttentionItem[]) {
  return { items, groups: [] };
}

function show(items: MissionControlNeedsAttentionItem[]) {
  client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, listed(items));
  reload.mockImplementation(async () => Response.json(listed(items)));
  render(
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

function reloadsWith(items: MissionControlNeedsAttentionItem[]) {
  reload.mockImplementation(async () => Response.json(listed(items)));
}

const closeButton = (summary: string) =>
  screen.getByRole("button", { name: `Close follow-up: ${summary}` });

function openDialog(summary = CARD_CHANGE) {
  const button = closeButton(summary);
  button.focus();
  fireEvent.click(button);

  return within(screen.getByRole("dialog"));
}

function giveReason(dialog: ReturnType<typeof openDialog>, reason: string) {
  fireEvent.change(dialog.getByRole("textbox", { name: "Reason" }), {
    target: { value: reason },
  });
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
  reload.mockReset();
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url === LIST ? reload() : request(url, init),
  );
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
        summary: "A monthly gift was charged on a skipped date.",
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
      `Close follow-up: ${CARD_CHANGE}`,
      "Close follow-up: A monthly gift was charged on a skipped date.",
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
    const dialog = openDialog();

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
    show([followUp()]);
    reloadsWith([]);
    const dialog = openDialog();
    fireEvent.click(dialog.getByRole("radio", { name: DISMISS }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Reason" }), {
      target: { value: "Checked" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Close follow-up" }));

    await dialog.findByRole("alert");
    await screen.findByText("Nothing needs follow-up");
    expect(within(screen.getByRole("dialog")).getByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "The change may have been made",
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("gives every button its own name, also for two follow-ups that read the same", () => {
    show([
      followUp({ id: "first" }),
      followUp({ id: "second" }),
      followUp({ id: "third", summary: "Another gift." }),
      followUp({ id: "fourth" }),
    ]);

    const buttons = screen.getAllByRole("button", { name: /^Close follow-up/ });

    expect(buttons.map((button) => button.textContent)).toEqual(
      buttons.map(() => "Close follow-up"),
    );
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      `Close follow-up: ${CARD_CHANGE}`,
      `Close follow-up: ${CARD_CHANGE} (2)`,
      "Close follow-up: Another gift.",
      `Close follow-up: ${CARD_CHANGE} (3)`,
    ]);
  });

  it("keeps the dialog, the reason and the list when the list cannot be loaded again", async () => {
    request.mockResolvedValue(
      Response.json({ error: "Try again." }, { status: 409 }),
    );
    show([followUp()]);
    reload.mockImplementation(async () =>
      Response.json({ error: "Service unavailable" }, { status: 503 }),
    );
    const dialog = openDialog();
    fireEvent.click(dialog.getByRole("radio", { name: IN_PLACE }));
    giveReason(dialog, "Checked in the dashboard");
    fireEvent.click(dialog.getByRole("button", { name: "Close follow-up" }));

    await dialog.findByRole("alert");
    await screen.findByText("Couldn’t refresh follow-ups");
    expect(
      within(screen.getByRole("dialog")).getByRole<HTMLTextAreaElement>(
        "textbox",
        { name: "Reason" },
      ).value,
    ).toBe("Checked in the dashboard");
    expect(screen.getByText("1 listed")).toBeTruthy();

    reloadsWith([followUp()]);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry", hidden: true }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Couldn’t refresh follow-ups")).toBeNull(),
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  describe("where the focus goes", () => {
    const first = followUp({ id: "first", summary: "First." });
    const second = followUp({ id: "second", summary: "Second." });

    const heading = () =>
      screen.getByRole("heading", { name: "Needs attention" });

    async function closes(summary: string, left: (typeof first)[]) {
      request.mockResolvedValue(answer("dismissed"));
      const dialog = openDialog(summary);
      reloadsWith(left);
      fireEvent.click(dialog.getByRole("radio", { name: DISMISS }));
      giveReason(dialog, "Checked");
      fireEvent.click(dialog.getByRole("button", { name: "Close follow-up" }));
      await screen.findByText(`${left.length} listed`);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }

    it("goes to the next follow-up once one is closed", async () => {
      show([first, second]);
      await closes("First.", [second]);

      expect(document.activeElement).toBe(closeButton("Second."));
    });

    it("goes to the heading of the list after the last one", async () => {
      show([first, second]);
      await closes("Second.", [first]);

      expect(document.activeElement).toBe(heading());
    });

    it("goes back to the button when nothing was closed", async () => {
      show([first, second]);
      const dialog = openDialog("First.");
      fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));

      await waitFor(() =>
        expect(document.activeElement).toBe(closeButton("First.")),
      );
    });

    it("goes to the heading when the follow-up is gone by then", async () => {
      request.mockRejectedValue(new TypeError("network"));
      show([first]);
      const dialog = openDialog("First.");
      reloadsWith([]);
      fireEvent.click(dialog.getByRole("radio", { name: DISMISS }));
      giveReason(dialog, "Checked");
      fireEvent.click(dialog.getByRole("button", { name: "Close follow-up" }));
      await dialog.findByRole("alert");
      await screen.findByText("Nothing needs follow-up");
      fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));

      await waitFor(() => expect(document.activeElement).toBe(heading()));
    });
  });
});
