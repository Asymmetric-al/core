// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RecurringChangePreviewRow } from "../../../../packages/api/src/donate/recurring-contract";
import { MonthlyGifts } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/recurring-controls";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const groupId = "6f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a10";
const fundLine = "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e";
const workerLine = "1b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e";
const waterFund = "2b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e";

type Line = {
  line_id: string;
  label: string;
  amount_cents: number;
  is_fee_cover: boolean;
  last_date: string | null;
};

const fund: Line = {
  line_id: fundLine,
  label: "General fund",
  amount_cents: 4000,
  is_fee_cover: false,
  last_date: null,
};

const worker: Line = {
  line_id: workerLine,
  label: "Ruth Example",
  amount_cents: 3500,
  is_fee_cover: false,
  last_date: null,
};

const gift = {
  group_id: groupId,
  status: "active",
  revision: 4,
  ctrl_state: "managed",
  amount_cents: 7500,
  currency: "usd",
  lines: [fund, worker],
  giving_tz: "UTC",
  anchor_date: "2026-11-10",
  anchor_day: 10,
  final_date: null as string | null,
  next_date: "2027-03-10",
  following_date: "2027-04-10",
  date_change: null as { date: string; state: string } | null,
  skip: null,
  skipped_dates: [],
  pause: null,
  can_skip: true,
  can_pause: true,
  can_resume: false,
  can_change_lines: true,
  can_change_date: true,
  invoice_status: "paid",
  cover_fees: false,
  pm_brand: "visa",
  pm_last4: "4242",
  pm_exp_month: 5,
  pm_exp_year: 2031,
};

type GiftRow = Partial<typeof gift>;

const plan: RecurringChangePreviewRow = {
  action: "end",
  revision: 4,
  next_date: "2027-03-10",
  next_dates: ["2027-03-10", "2027-04-10", "2027-05-10"],
  line: {
    line_id: fundLine,
    label: "General fund",
    amount_cents: 4000,
    last_date: null,
  },
  target_label: null,
  last_date: "2027-02-15",
  final_date: null,
  today_goes_through: false,
  rest_cents: 3500,
};

const send = vi.fn<typeof fetch>();

const list = (row: GiftRow) =>
  Response.json({ commitments: [{ ...gift, ...row }], nextCursor: null });

async function open(row: GiftRow = {}, wallet = false) {
  send.mockResolvedValueOnce(list(row));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MonthlyGifts donorId="donor" hasLegacy={false} wallet={wallet}>
        <p>Earlier page</p>
      </MonthlyGifts>
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: /a month$/ });
}

function press(name: string | RegExp) {
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
}

const choose = (name: string) =>
  fireEvent.click(screen.getByRole("radio", { name }));

const buttons = () =>
  screen.getAllByRole("button").map((button) => button.textContent);

const radios = () =>
  screen
    .getAllByRole("radio")
    .map((radio) => radio.closest('[data-slot="field"]')?.textContent);

const editLine = (label = "General fund") =>
  press(`Destination and last day for ${label}`);

const isDisabled = (name: string) =>
  screen.getByRole("button", { name }).hasAttribute("disabled");

function review(confirm: string) {
  const id = screen
    .getByRole("button", { name: confirm })
    .getAttribute("aria-describedby");

  return [...document.querySelectorAll(`[id="${id}"] p`)].map(
    (line) => line.textContent,
  );
}

async function sentBody(call: number) {
  const body: unknown = await new Response(
    send.mock.calls[call]?.[1]?.body,
  ).json();

  return body;
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["Date"],
    now: new Date("2027-02-15T12:00:00Z"),
  });
  send.mockReset().mockImplementation(async (input) => {
    throw new Error(
      `Unexpected request to ${input instanceof Request ? input.url : String(input)}`,
    );
  });
  vi.stubGlobal("fetch", send);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("ending one part of a monthly gift", () => {
  it("asks first, with nothing chosen and nothing sent", async () => {
    await open();
    editLine();

    expect(document.activeElement?.textContent).toBe(
      "What should change for General fund?",
    );
    expect(radios()).toEqual([
      "Give to another destination",
      "Give it a last day",
      "End this part of my gift",
    ]);
    expect(
      screen
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-checked")),
    ).toEqual(["false", "false", "false"]);
    expect(isDisabled("Save change")).toBe(true);

    press("Back");
    expect(document.activeElement?.textContent).toBe(
      "Destination and last day for General fund",
    );
    expect(send).toHaveBeenCalledOnce();
  });

  it("shows the effect, then sends exactly what was reviewed", async () => {
    await open();
    editLine();
    send.mockResolvedValueOnce(Response.json(plan));
    choose("End this part of my gift");

    await waitFor(() => {
      expect(review("End this part")).toEqual([
        "End your $40.00 a month to General fund.",
        "No more gifts go there.",
        "From Mar 10, 2027, your monthly total is $35.00.",
        "The rest of your gift stays the same. Nothing is charged or refunded now.",
      ]);
    });
    expect(send.mock.calls[1]?.[0]).toBe(
      `/api/donor/recurring/${groupId}/end-line?lineId=${fundLine}`,
    );

    send
      .mockResolvedValueOnce(Response.json({ revision: 5 }, { status: 202 }))
      .mockResolvedValueOnce(
        list({
          revision: 5,
          lines: [{ ...fund, last_date: "2027-02-15" }, worker],
        }),
      );
    press("End this part");

    await screen.findByText("Ending. No gifts after Feb 15, 2027.");
    expect(send.mock.calls[2]?.[0]).toBe(
      `/api/donor/recurring/${groupId}/end-line`,
    );
    const requestKey: unknown = expect.stringMatching(/^[0-9a-f-]{36}$/);
    await expect(sentBody(2)).resolves.toEqual({
      revision: 4,
      key: requestKey,
      lineId: fundLine,
      nextDate: "2027-03-10",
    });
    expect(screen.getByText(/once the payment provider confirms/)).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("$75.00 a month");
  });

  it("does not offer to end the only part, and names the full stop", async () => {
    await open({ lines: [fund], amount_cents: 4000 });
    editLine();

    expect(radios()).toEqual([
      "Give to another destination",
      "Give it a last day",
    ]);
    expect(
      screen.getByText(
        "To end this gift now, go back and choose “Stop monthly gift”.",
      ),
    ).toBeTruthy();
    press("Back");
    expect(buttons()).toContain("Stop monthly gift");
  });

  it("does not count a part that is ending already as the rest", async () => {
    await open({ lines: [{ ...fund, last_date: "2027-02-14" }, worker] });
    editLine("Ruth Example");
    expect(radios()).not.toContain("End this part of my gift");

    press("Back");
    editLine();
    expect(radios()).toEqual([
      "Change its last day",
      "Keep giving, with no last day",
    ]);
  });

  it("keeps the panel open when the outcome is unknown, and repeats the same key", async () => {
    await open();
    editLine();
    send.mockResolvedValueOnce(Response.json(plan));
    choose("End this part of my gift");
    await waitFor(() => expect(isDisabled("End this part")).toBe(false));

    send.mockRejectedValueOnce(new TypeError("offline"));
    press("End this part");
    await screen.findByText(
      "We couldn’t confirm this change. Reload your gift before trying again.",
    );

    send
      .mockResolvedValueOnce(Response.json({ revision: 5 }, { status: 202 }))
      .mockResolvedValueOnce(list({ revision: 5 }));
    press("End this part");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(5));
    await expect(sentBody(3)).resolves.toEqual(await sentBody(2));
  });

  it("shows why a change was refused, with the current gift", async () => {
    await open();
    editLine();
    send.mockResolvedValueOnce(Response.json(plan));
    choose("End this part of my gift");
    await waitFor(() => expect(isDisabled("End this part")).toBe(false));

    send
      .mockResolvedValueOnce(
        Response.json(
          { error: "This is the only part of your gift that goes on." },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(list({ revision: 5 }));
    press("End this part");
    await expect(
      screen.findByText("This is the only part of your gift that goes on."),
    ).resolves.toBeTruthy();
  });

  it("does not confirm a review of a gift that has changed", async () => {
    await open();
    editLine();
    send.mockResolvedValueOnce(Response.json({ ...plan, revision: 5 }));
    choose("End this part of my gift");

    await screen.findByText(
      "This gift has changed since you opened it, so nothing was changed here.",
    );
    expect(isDisabled("End this part")).toBe(true);
  });
});

describe("the last day of one part", () => {
  const ending: RecurringChangePreviewRow = {
    ...plan,
    action: "last_date",
    last_date: "2027-04-10",
    next_dates: ["2027-03-10", "2027-04-10"],
  };

  it("offers days from the next gift on, and sends the reviewed day", async () => {
    await open();
    editLine();
    choose("Give it a last day");
    expect(isDisabled("Save last day")).toBe(true);
    press(/next month/i);
    expect(isDisabled("Tuesday, March 9, 2027")).toBe(true);
    press(/next month/i);

    send.mockResolvedValueOnce(Response.json(ending));
    press("Saturday, April 10, 2027");
    await waitFor(() => {
      expect(review("Save last day")).toEqual([
        "Your $40.00 a month to General fund ends after Apr 10, 2027. A gift on that day is given.",
        "Next gifts to General fund: Mar 10, 2027, then Apr 10, 2027.",
        "After that, your monthly total is $35.00.",
        "Nothing is charged or refunded now.",
      ]);
    });

    send
      .mockResolvedValueOnce(Response.json({ revision: 5 }, { status: 202 }))
      .mockResolvedValueOnce(
        list({
          revision: 5,
          lines: [{ ...fund, last_date: "2027-04-10" }, worker],
        }),
      );
    press("Save last day");
    await screen.findByText("Last day Apr 10, 2027");
    await expect(sentBody(2)).resolves.toMatchObject({
      lineId: fundLine,
      lastDate: "2027-04-10",
      nextDate: "2027-03-10",
    });
  });

  it("says when the whole gift then stops", async () => {
    await open({ lines: [fund], amount_cents: 4000 });
    editLine();
    choose("Give it a last day");
    press(/next month/i);
    press(/next month/i);
    send.mockResolvedValueOnce(
      Response.json({ ...ending, final_date: "2027-04-10", rest_cents: null }),
    );
    press("Saturday, April 10, 2027");

    await expect(
      screen.findByText(/the whole gift stops after Apr 10, 2027/),
    ).resolves.toBeTruthy();
  });

  it("clears a last day", async () => {
    await open({ lines: [{ ...fund, last_date: "2027-04-10" }, worker] });
    editLine();
    send.mockResolvedValueOnce(
      Response.json({ ...ending, last_date: null, rest_cents: null }),
    );
    choose("Keep giving, with no last day");
    await screen.findByText(
      "Your $40.00 a month to General fund goes on without a last day.",
    );

    send
      .mockResolvedValueOnce(Response.json({ revision: 5 }, { status: 202 }))
      .mockResolvedValueOnce(list({ revision: 5 }));
    press("Keep giving");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(4));
    await expect(sentBody(2)).resolves.toMatchObject({ lastDate: null });
  });

  it("shows no gift date after the last day of the whole gift", async () => {
    await open({ final_date: "2027-04-20" });

    expect(
      screen.getByText(/Mar 10, 2027, Apr 10, 2027$/).textContent,
    ).not.toContain("May");
  });
});

describe("a new destination", () => {
  const water = {
    fund_id: waterFund,
    missionary_id: null,
    label: "Clean Water",
  };

  const moving: RecurringChangePreviewRow = {
    ...plan,
    action: "destination",
    target_label: "Clean Water",
    last_date: null,
    rest_cents: null,
  };

  it("finds an open destination, reviews it, and sends it", async () => {
    await open();
    editLine();
    send.mockResolvedValueOnce(Response.json({ destinations: [] }));
    choose("Give to another destination");
    await screen.findByText("No open destination matches.");

    send.mockResolvedValueOnce(Response.json({ destinations: [water] }));
    fireEvent.change(screen.getByLabelText("Find a destination"), {
      target: { value: "clean" },
    });
    press("Search");
    await screen.findByRole("radio", { name: "Clean Water" });
    expect(send.mock.calls[2]?.[0]).toBe(
      `/api/donor/recurring/${groupId}/destinations?search=clean`,
    );

    send.mockResolvedValueOnce(Response.json(moving));
    choose("Clean Water");
    await waitFor(() => {
      expect(review("Change destination")).toEqual([
        "From Mar 10, 2027, $40.00 a month goes to Clean Water instead of General fund.",
        "Gifts you already gave stay with General fund.",
        "The amount, your gift dates and the rest of your gift stay the same. Nothing is charged or refunded now.",
      ]);
    });

    send
      .mockResolvedValueOnce(Response.json({ revision: 5 }, { status: 202 }))
      .mockResolvedValueOnce(
        list({
          revision: 5,
          lines: [{ ...fund, label: "Clean Water" }, worker],
        }),
      );
    press("Change destination");
    await screen.findByText("New destination saved for your future gifts.");
    await expect(sentBody(4)).resolves.toMatchObject({
      lineId: fundLine,
      fundId: waterFund,
      missionaryId: null,
      nextDate: "2027-03-10",
    });
  });

  it("offers to try again when the destinations do not load", async () => {
    await open();
    editLine();
    send.mockRejectedValueOnce(new TypeError("offline"));
    choose("Give to another destination");
    await screen.findByText("We couldn’t load the destinations. Try again.");

    send.mockResolvedValueOnce(Response.json({ destinations: [water] }));
    press("Try again");
    await expect(
      screen.findByRole("radio", { name: "Clean Water" }),
    ).resolves.toBeTruthy();
  });
});

describe("the next gift date", () => {
  const moved: RecurringChangePreviewRow = {
    ...plan,
    action: "next_date",
    line: null,
    last_date: null,
    rest_cents: null,
    next_dates: ["2027-03-17", "2027-04-17", "2027-05-17"],
  };

  it("reviews the whole gift and waits for the provider", async () => {
    await open();
    press("Change next gift date");
    expect(document.activeElement?.textContent).toBe(
      "When should your next gift be?",
    );
    expect(isDisabled("Tuesday, February 16, 2027")).toBe(true);
    expect(isDisabled("Wednesday, February 17, 2027")).toBe(false);
    press(/next month/i);
    expect(isDisabled("Wednesday, March 10, 2027")).toBe(true);

    send.mockResolvedValueOnce(Response.json(moved));
    press("Wednesday, March 17, 2027");
    await waitFor(() => {
      expect(review("Change next gift date")).toEqual([
        "Your next gift moves from Mar 10, 2027 to Mar 17, 2027.",
        "After that: Apr 17, 2027, then May 17, 2027, and so on.",
        "This moves your whole monthly gift of $75.00: General fund ($40.00) and Ruth Example ($35.00).",
        "Your gift keeps its current date until the payment provider confirms the new one. Nothing is charged now.",
      ]);
    });

    send
      .mockResolvedValueOnce(Response.json({ revision: 5 }, { status: 202 }))
      .mockResolvedValueOnce(
        list({
          revision: 5,
          date_change: { date: "2027-03-17", state: "requested" },
          can_change_lines: false,
          can_change_date: false,
        }),
      );
    press("Change next gift date");
    await screen.findByText(
      "New date requested: Mar 17, 2027. We’ll show it here when it is set.",
    );
    expect(screen.getByText(/Mar 10, 2027, Apr 10, 2027/)).toBeTruthy();
    expect(buttons()).toEqual(["Change card", "Stop monthly gift"]);
    await expect(sentBody(2)).resolves.toMatchObject({
      revision: 4,
      date: "2027-03-17",
      nextDate: "2027-03-10",
    });
  });

  it("uses the day of the moved schedule for the dates it lists", async () => {
    await open({ anchor_day: 31, next_date: "2027-03-31" });

    expect(
      screen.getByText(/Mar 31, 2027, Apr 30, 2027, May 31, 2027/),
    ).toBeTruthy();
    expect(screen.getByText("Started Nov 10, 2026")).toBeTruthy();
  });

  it.each([
    ["failed", /We couldn’t move your gift to Mar 17, 2027/, true],
    ["uncertain", /may be charged on the old or the new date/, false],
  ])("says honestly that the new date %s", async (state, words, offered) => {
    await open({ date_change: { date: "2027-03-17", state } });

    expect(screen.getByText(words)).toBeTruthy();
    expect(buttons().includes("Change next gift date")).toBe(offered);
    expect(
      buttons().includes("Destination and last day for General fund"),
    ).toBe(offered);
  });
});

describe("when nothing may be changed", () => {
  const offers = () =>
    buttons().filter((name) =>
      /^(?:Destination and last day|Change next gift date)/.test(name ?? ""),
    );

  it("hides the controls that the server does not allow", async () => {
    await open({ can_change_date: false });
    expect(offers()).toHaveLength(2);
    cleanup();
    await open({ can_change_date: false, can_change_lines: false });
    expect(offers()).toEqual([]);
    cleanup();
    await open({ status: "stop_pending" });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers none of them in the wallet", async () => {
    await open({}, true);
    expect(offers()).toEqual([]);
  });

  it("offers none of them for a gift that is not verified yet", async () => {
    const unverified = {
      group_id: groupId,
      status: "active",
      revision: 4,
      ctrl_state: "managed",
      unverified: true,
      can_request_stop: true,
      stop_failed: false,
    };

    send.mockResolvedValueOnce(
      Response.json({ commitments: [unverified], nextCursor: null }),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MonthlyGifts donorId="donor" hasLegacy={false}>
          <p>Earlier page</p>
        </MonthlyGifts>
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { name: "Unverified monthly gift" });
    expect(offers()).toEqual([]);
  });

  it("keeps the amount as it is while a part is ending", async () => {
    await open({ lines: [{ ...fund, last_date: "2027-02-14" }, worker] });
    expect(buttons().some((name) => name?.startsWith("Change amount"))).toBe(
      false,
    );
  });
});
