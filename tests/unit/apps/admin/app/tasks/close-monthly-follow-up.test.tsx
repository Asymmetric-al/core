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

const READ = "2026-11-01T00:00:00.123456+00:00";
const OPENED_AGAIN = "2026-11-02T09:30:00.654321+00:00";

const CHANGED =
  "This follow-up changed after you opened it, so nothing was recorded. Check it again before you answer.";

const CARD_CHANGE = "The payment provider has not confirmed a card change.";

const scrolled = vi.fn<(this: Element, options: unknown) => void>();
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
    answers: ["in_place", "not_in_place", "dismissed"],
    firstSeenAt: "2026-11-01T00:00:00Z",
    lastSeenAt: READ,
    ...change,
  };
}

function listed(items: MissionControlNeedsAttentionItem[]) {
  return { items, groups: [] };
}

function Page() {
  return (
    <QueryClientProvider client={client}>
      <LocaleFormatProvider
        value={createLocaleFormatters(
          { locale: "en-US", timeZone: "UTC" },
          true,
        )}
      >
        <TasksPageContent />
      </LocaleFormatProvider>
    </QueryClientProvider>
  );
}

function show(items: MissionControlNeedsAttentionItem[]) {
  client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, listed(items));
  reload.mockImplementation(async () => Response.json(listed(items)));
  render(<Page />);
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

function refuse(error: string) {
  request.mockResolvedValueOnce(Response.json({ error }, { status: 409 }));
}

function unavailable() {
  reload.mockImplementation(async () =>
    Response.json({ error: "Service unavailable" }, { status: 503 }),
  );
}

const heading = () => screen.getByRole("heading", { name: "Needs attention" });

async function sent(call = 0) {
  const [url, init] = request.mock.calls[call] ?? [];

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
  scrolled.mockReset();
  Element.prototype.scrollIntoView = scrolled;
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
        answers: ["dismissed"],
        summary: "A monthly gift was charged on a skipped date.",
      }),
      followUp({
        id: "receipt",
        issueType: "receipt_failed",
        issueLabel: "Receipt",
        answers: [],
      }),
      followUp({
        id: "older",
        issueType: "recurring_gift_issue",
        issueLabel: "Recurring gift",
        answers: undefined,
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
        body: {
          lastSeenAt: READ,
          outcome,
          reason: "Checked in the dashboard",
        },
      });
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(said);
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
      });
    },
  );

  it("offers only the answers the server names", () => {
    show([followUp({ answers: ["in_place", "dismissed"] })]);
    const dialog = openDialog();

    expect(dialog.getAllByRole("radio")).toHaveLength(2);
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
        answers: ["dismissed"],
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

  describe("when the follow-up opened again after it was read", () => {
    const again = followUp({
      summary: "The payment provider has not confirmed a second card change.",
      lastSeenAt: OPENED_AGAIN,
    });

    const reasonIn = (dialog: ReturnType<typeof openDialog>) =>
      dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Reason" })
        .value;

    it("shows it as it is now, keeps the reason and asks for the answer again", async () => {
      show([followUp()]);
      const dialog = openDialog();
      refuse(CHANGED);
      reloadsWith([again]);
      fireEvent.click(dialog.getByRole("radio", { name: IN_PLACE }));
      giveReason(dialog, "Checked in the dashboard");
      fireEvent.click(dialog.getByRole("button", { name: "Close follow-up" }));

      await dialog.findByText(CHANGED);
      expect(dialog.getByText(again.summary)).toBeTruthy();
      expect(
        dialog.getByText(
          "This is the follow-up as of Nov 2, 2026, 9:30 AM. Your reason is kept.",
        ),
      ).toBeTruthy();
      expect(reasonIn(dialog)).toBe("Checked in the dashboard");
      expect(
        dialog
          .getAllByRole("radio")
          .filter((radio) => radio.getAttribute("aria-checked") === "true"),
      ).toEqual([]);
      expect(dialog.queryByText("Choose an answer.")).toBeNull();

      request.mockResolvedValueOnce(answer("settled"));
      reloadsWith([]);
      fireEvent.click(dialog.getByRole("button", { name: "Close follow-up" }));
      expect(dialog.getByText("Choose an answer.")).toBeTruthy();
      expect(request).toHaveBeenCalledOnce();
      fireEvent.click(dialog.getByRole("radio", { name: IN_PLACE }));
      fireEvent.click(dialog.getByRole("button", { name: "Close follow-up" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await expect(sent(0)).resolves.toMatchObject({
        body: { lastSeenAt: READ },
      });
      await expect(sent(1)).resolves.toMatchObject({
        body: {
          lastSeenAt: OPENED_AGAIN,
          outcome: "in_place",
          reason: "Checked in the dashboard",
        },
      });
    });

    it("sends what was read, also when the list was loaded again meanwhile", async () => {
      show([followUp({ answers: ["dismissed"] })]);
      const dialog = openDialog();
      client.setQueryData(
        MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
        listed([{ ...again, answers: ["dismissed"] }]),
      );
      await screen.findByText(again.summary);
      expect(dialog.getByText(CARD_CHANGE)).toBeTruthy();

      refuse(CHANGED);
      reloadsWith([{ ...again, answers: ["dismissed"] }]);
      giveReason(dialog, "Checked");
      fireEvent.click(
        dialog.getByRole("button", { name: "Dismiss follow-up" }),
      );

      await dialog.findByText(again.summary);
      await expect(sent()).resolves.toMatchObject({
        body: { lastSeenAt: READ },
      });
    });

    it("offers Retry in the dialog when the list cannot be loaded again, and keeps the reason", async () => {
      show([followUp()]);
      const dialog = openDialog();
      refuse(CHANGED);
      unavailable();
      fireEvent.click(dialog.getByRole("radio", { name: IN_PLACE }));
      giveReason(dialog, "Checked in the dashboard");
      fireEvent.click(dialog.getByRole("button", { name: "Close follow-up" }));

      const retry = await dialog.findByRole("button", { name: "Retry" });
      expect(dialog.getByText(CHANGED)).toBeTruthy();
      expect(dialog.getByText("Couldn’t refresh follow-ups")).toBeTruthy();
      expect(dialog.getByText(CARD_CHANGE)).toBeTruthy();
      expect(reasonIn(dialog)).toBe("Checked in the dashboard");
      expect(screen.getByText("1 listed")).toBeTruthy();

      retry.focus();
      fireEvent.click(retry);
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
      expect(document.activeElement).toBe(retry);

      reloadsWith([again]);
      fireEvent.click(retry);

      await dialog.findByText(again.summary);
      await waitFor(() =>
        expect(dialog.queryByRole("button", { name: "Retry" })).toBeNull(),
      );
      expect(reasonIn(dialog)).toBe("Checked in the dashboard");
      expect(document.activeElement).toBe(screen.getByRole("dialog"));
    });
  });

  describe("where the focus goes", () => {
    const first = followUp({ id: "first", summary: "First." });
    const second = followUp({ id: "second", summary: "Second." });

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
      expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
      expect(scrolled.mock.contexts.at(-1)).toBe(closeButton("Second."));
    });

    it("goes to the heading of the list after the last one", async () => {
      show([first, second]);
      await closes("Second.", [first]);

      expect(document.activeElement).toBe(heading());
      expect(scrolled.mock.contexts.at(-1)).toBe(heading());
    });

    describe.each([
      ["cards", true],
      ["a table", false],
    ])("when the answer was lost and the row is gone, in %s", (_, narrow) => {
      const third = followUp({ id: "third", summary: "Third." });
      const fourth = followUp({ id: "fourth", summary: "Fourth." });

      beforeEach(() => {
        vi.stubGlobal("matchMedia", (media: string) => ({
          media,
          matches: narrow,
          addEventListener() {},
          removeEventListener() {},
        }));
      });

      async function closesAtTheSecondTry(
        summary: string,
        left: (typeof first)[],
      ) {
        show([first, second, third, fourth]);
        const dialog = openDialog(summary);
        request.mockRejectedValueOnce(new TypeError("network"));
        reloadsWith(left);
        fireEvent.click(dialog.getByRole("radio", { name: DISMISS }));
        giveReason(dialog, "Checked");
        fireEvent.click(
          dialog.getByRole("button", { name: "Close follow-up" }),
        );
        await dialog.findByRole("alert");
        await screen.findByText(`${left.length} listed`);

        request.mockResolvedValueOnce(answer("already_closed"));
        fireEvent.click(
          dialog.getByRole("button", { name: "Close follow-up" }),
        );
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      }

      it("goes to the follow-up after it", async () => {
        await closesAtTheSecondTry("Second.", [first, third, fourth]);

        expect(document.activeElement).toBe(closeButton("Third."));
      });

      it("goes to the next one that is still open", async () => {
        await closesAtTheSecondTry("Second.", [first, fourth]);

        expect(document.activeElement).toBe(closeButton("Fourth."));
      });

      it("goes to the heading after the last one", async () => {
        await closesAtTheSecondTry("Fourth.", [first, second, third]);

        expect(document.activeElement).toBe(heading());
      });
    });

    it("goes to the dialog when the pressed button comes back with a refusal", async () => {
      show([first]);
      const dialog = openDialog("First.");
      await waitFor(() =>
        expect(document.activeElement).toBe(dialog.getAllByRole("radio")[0]),
      );
      refuse(CHANGED);
      fireEvent.click(dialog.getByRole("radio", { name: DISMISS }));
      giveReason(dialog, "Checked");
      const submit = dialog.getByRole("button", { name: "Close follow-up" });
      submit.focus();
      fireEvent.click(submit);

      await dialog.findByText(CHANGED);
      expect(document.activeElement).toBe(screen.getByRole("dialog"));
    });

    it("goes to the heading once the list could be loaded again", async () => {
      show([first]);
      unavailable();
      await client.invalidateQueries({
        queryKey: MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
      });
      const retry = await screen.findByRole("button", { name: "Retry" });
      reloadsWith([first]);
      retry.focus();
      fireEvent.click(retry);

      await waitFor(() => expect(document.activeElement).toBe(heading()));
      expect(screen.queryByText("Couldn’t refresh follow-ups")).toBeNull();
    });

    it("goes to the heading when the first load is tried again and fails again", async () => {
      unavailable();
      render(<Page />);
      const retry = await screen.findByRole("button", { name: "Retry" });
      const loading = Promise.withResolvers<Response>();
      reload.mockReturnValueOnce(loading.promise);
      retry.focus();
      fireEvent.click(retry);
      await screen.findByRole("status", { name: "Loading follow-ups" });
      loading.resolve(Response.json({ error: "Down" }, { status: 503 }));

      await screen.findByRole("button", { name: "Retry" });
      await waitFor(() => expect(document.activeElement).toBe(heading()));
    });

    it("stays where the person went while the list was loading", async () => {
      show([first]);
      unavailable();
      await client.invalidateQueries({
        queryKey: MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
      });
      const retry = await screen.findByRole("button", { name: "Retry" });
      reloadsWith([first]);
      retry.focus();
      fireEvent.click(retry);
      const search = screen.getByRole("searchbox");
      search.focus();

      await waitFor(() =>
        expect(screen.queryByText("Couldn’t refresh follow-ups")).toBeNull(),
      );
      expect(document.activeElement).toBe(search);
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
