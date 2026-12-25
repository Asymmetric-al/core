// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import type {
  RecurringPause,
  RecurringPausePreviewRow,
} from "../../../../packages/api/src/donate/recurring-contract";
import { RecurringCommitmentsPanel } from "../../../../apps/admin/app/(app)/contributions/recurring-commitments-panel";
import { MonthlyGifts } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/recurring-controls";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const groupId = "6f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a10";

const gift = {
  group_id: groupId,
  status: "active",
  revision: 4,
  ctrl_state: "managed",
  amount_cents: 7500,
  currency: "usd",
  lines: [
    {
      line_id: "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e",
      label: "General fund",
      amount_cents: 4000,
      is_fee_cover: false,
    },
    {
      line_id: "1b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e",
      label: "Ruth Example",
      amount_cents: 3500,
      is_fee_cover: false,
    },
  ],
  giving_tz: "UTC",
  anchor_date: "2026-11-10",
  next_date: "2027-03-10",
  following_date: "2027-04-10",
  skip: null,
  skipped_dates: [],
  pause: null,
  can_skip: true,
  can_pause: true,
  can_resume: false,
  invoice_status: "paid",
  cover_fees: false,
  pm_brand: "visa",
  pm_last4: "4242",
  pm_exp_month: 5,
  pm_exp_year: 2031,
};

type GiftRow = Omit<Partial<typeof gift>, "pause" | "next_date" | "skip"> & {
  pause?: RecurringPause | null;
  skip?: { date: string; state: "confirmed" } | null;
  paused_dates?: string[];
  next_date?: string | null;
  can_edit?: boolean;
  can_request_stop?: boolean;
};

const paused = (over: Partial<RecurringPause> = {}): RecurringPause => ({
  state: "paused",
  starts_on: "2027-02-15",
  resumes_on: "2027-09-01",
  ...over,
});

const pausedGift = (
  over: Partial<RecurringPause> = {},
  row: GiftRow = {},
): GiftRow => ({
  ...gift,
  revision: 5,
  can_skip: false,
  can_resume: true,
  next_date: "2027-09-10",
  pause: paused(over),
  ...row,
});

const plan: RecurringPausePreviewRow = {
  action: "pause",
  revision: 4,
  starts_on: "2027-02-15",
  resumes_on: "2027-04-20",
  ends_on: null,
  today_goes_through: false,
  today_stays_paused: false,
  first_paused: "2027-03-10",
  paused_count: 2,
  paused_dates: ["2027-03-10", "2027-04-10"],
  next_dates: ["2027-05-10", "2027-06-10", "2027-07-10"],
  final_date: null,
};

const indefinite: RecurringPausePreviewRow = {
  ...plan,
  resumes_on: null,
  paused_count: null,
  paused_dates: [],
  next_dates: [],
};

const resumePlan: RecurringPausePreviewRow = {
  ...plan,
  action: "resume",
  revision: 5,
  starts_on: null,
  resumes_on: null,
  ends_on: "2027-02-15",
  first_paused: null,
  paused_count: null,
  paused_dates: [],
  next_dates: ["2027-03-10", "2027-04-10", "2027-05-10"],
};

const send = vi.fn<typeof fetch>();

const list = (row: GiftRow) =>
  Response.json({ commitments: [row], nextCursor: null });

async function open(row: GiftRow = gift, wallet = false) {
  const client = new QueryClient();
  send.mockResolvedValueOnce(list(row));
  render(
    <QueryClientProvider client={client}>
      <MonthlyGifts donorId="donor" hasLegacy={false} wallet={wallet}>
        <p>Earlier page</p>
      </MonthlyGifts>
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "$75.00 a month" });

  return client;
}

function press(name: string) {
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
}

const buttons = () =>
  screen.getAllByRole("button").map((button) => button.textContent);

const confirmButton = (name: string) => screen.getByRole("button", { name });

function choose(name: string) {
  fireEvent.click(screen.getByRole("radio", { name }));
}

function review() {
  const confirm = screen.getByRole("button", {
    name: /^(?:Pause giving|Save pause changes|Confirm)/,
  });

  const id = confirm.getAttribute("aria-describedby");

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

test("asks when the gift starts again, with neither answer chosen and nothing sent", async () => {
  await open();
  press("Pause monthly gift");

  const question = screen.getByRole("radiogroup", {
    name: "When should your gift start again?",
  });

  expect(
    within(question)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-checked")),
  ).toEqual(["false", "false"]);
  expect(document.activeElement?.textContent).toBe(
    "When should your gift start again?",
  );
  expect(confirmButton("Pause giving").hasAttribute("disabled")).toBe(true);
  expect(screen.queryByRole("grid")).toBeNull();
  expect(send).toHaveBeenCalledOnce();
});

test("moving through the calendar chooses nothing, choosing a day shows the whole review", async () => {
  await open();
  press("Pause monthly gift");
  choose("Resume on a date");

  const first = screen.getByRole("button", { name: /February 16, 2027/ });
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowRight" });
  fireEvent.click(screen.getByRole("button", { name: /next month/i }));
  fireEvent.click(screen.getByRole("button", { name: /next month/i }));
  expect(send).toHaveBeenCalledOnce();
  expect(confirmButton("Pause giving").hasAttribute("disabled")).toBe(true);

  send.mockResolvedValueOnce(Response.json(plan));
  fireEvent.click(screen.getByRole("button", { name: /April 20, 2027/ }));

  await waitFor(() => {
    expect(review()).toEqual([
      "Pause your monthly gift of $75.00: General fund ($40.00) and Ruth Example ($35.00).",
      "These gifts will not be taken: Mar 10, 2027 and Apr 10, 2027.",
      "You won’t owe the paused gifts later.",
      "Your gift resumes on Apr 20, 2027. First gift after the pause: May 10, 2027, then Jun 10, 2027 and Jul 10, 2027.",
    ]);
  });
  expect(send.mock.calls[1]?.[0]).toBe(
    `/api/donor/recurring/${groupId}/pause?resumesOn=2027-04-20`,
  );
  expect(send.mock.calls[1]?.[1]?.method ?? "GET").toBe("GET");
});

test("shows no review of an earlier amount, and the changed gift on request", async () => {
  const changed: GiftRow = {
    ...gift,
    revision: 5,
    amount_cents: 9000,
    lines: gift.lines.map((line, index) =>
      index === 0 ? { ...line, amount_cents: 5500 } : line,
    ),
  };

  await open();
  press("Pause monthly gift");
  send.mockResolvedValueOnce(Response.json({ ...indefinite, revision: 5 }));
  choose("I’ll resume it myself");

  await waitFor(() => {
    expect(screen.getByRole("alert").textContent).toBe(
      "This gift has changed since you opened it, so nothing was changed here.",
    );
  });
  expect(review()).toEqual([]);
  expect(confirmButton("Pause giving").hasAttribute("disabled")).toBe(true);

  send.mockResolvedValueOnce(list(changed));
  press("Show its current details");

  const heading = await screen.findByRole("heading", {
    name: "$90.00 a month",
  });

  expect(document.activeElement).toBe(heading);
  expect(screen.queryByRole("alert")).toBeNull();

  press("Pause monthly gift");
  send.mockResolvedValueOnce(Response.json({ ...indefinite, revision: 5 }));
  choose("I’ll resume it myself");

  await waitFor(() => {
    expect(review()[0]).toBe(
      "Pause your monthly gift of $90.00: General fund ($55.00) and Ruth Example ($35.00).",
    );
  });
  expect(confirmButton("Pause giving").hasAttribute("disabled")).toBe(false);
});

test("offers no day that is over", async () => {
  await open();
  press("Pause monthly gift");
  choose("Resume on a date");

  expect(
    screen
      .getByRole("button", { name: /February 15, 2027/ })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen
      .getByRole("button", { name: /February 16, 2027/ })
      .hasAttribute("disabled"),
  ).toBe(false);
});

test.each([
  ["a pause that would start tomorrow", {}, true],
  [
    "a gift the provider still holds from an earlier pause",
    {
      pause: paused({
        state: "resume_blocked",
        starts_on: null,
        resumes_on: null,
      }),
    },
    false,
  ],
])("on a gift date, offers tomorrow only when %s", async (_n, row, closed) => {
  await open({ ...gift, anchor_date: "2026-11-15", ...row });
  press("Pause monthly gift");
  choose("Resume on a date");

  expect(
    screen
      .getByRole("button", { name: /February 16, 2027/ })
      .hasAttribute("disabled"),
  ).toBe(closed);
  expect(
    screen
      .getByRole("button", { name: /February 17, 2027/ })
      .hasAttribute("disabled"),
  ).toBe(false);
});

test("changing a pause that starts tomorrow offers the day after it first", async () => {
  await open(pausedGift({ state: "requested", starts_on: "2027-02-16" }));
  send.mockResolvedValueOnce(
    Response.json({ ...plan, revision: 5, resumes_on: "2027-09-01" }),
  );
  press("Change pause");

  for (let month = 0; month < 7; month += 1) {
    fireEvent.click(screen.getByRole("button", { name: /previous month/i }));
  }

  expect(
    screen
      .getByRole("button", { name: /February 16, 2027/ })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen
      .getByRole("button", { name: /February 17, 2027/ })
      .hasAttribute("disabled"),
  ).toBe(false);
});

test("starts empty when the last pause is over but the gift could not start again", async () => {
  await open(
    pausedGift(
      {
        state: "resume_blocked",
        reason: "card_missing",
        starts_on: null,
        resumes_on: null,
      },
      { next_date: null },
    ),
  );
  press("Pause monthly gift");

  expect(
    screen
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-checked")),
  ).toEqual(["false", "false"]);
  send.mockResolvedValueOnce(Response.json({ ...indefinite, revision: 5 }));
  choose("I’ll resume it myself");
  await screen.findByText("Your gift stays paused until you resume it here.");
  expect(screen.queryByText("This is how your pause is set now.")).toBeNull();
  expect(confirmButton("Pause giving").hasAttribute("disabled")).toBe(false);

  choose("Resume on a date");
  send.mockResolvedValueOnce(Response.json({ ...plan, revision: 5 }));
  fireEvent.click(screen.getByRole("button", { name: /February 20, 2027/ }));
  await screen.findByText(/^These gifts will not be taken/);
  expect(confirmButton("Pause giving").hasAttribute("disabled")).toBe(false);
});

test("does not call an unfinished choice the present pause", async () => {
  await open(pausedGift({ resumes_on: null }, { next_date: null }));
  send.mockResolvedValueOnce(Response.json(indefinite));
  press("Change pause");
  await screen.findByText("This is how your pause is set now.");
  choose("Resume on a date");

  expect(screen.queryByText("This is how your pause is set now.")).toBeNull();
});

test("says that a skipped gift of today stays skipped", async () => {
  await open({
    ...gift,
    skip: { date: "2027-02-15", state: "confirmed" },
  });
  press("Pause monthly gift");
  send.mockResolvedValueOnce(
    Response.json({ ...indefinite, starts_on: "2027-02-16" }),
  );
  choose("I’ll resume it myself");

  await screen.findByText(
    "Today’s gift stays skipped. The pause starts tomorrow, Feb 16, 2027.",
  );
  expect(screen.queryByText(/Today’s gift goes through/)).toBeNull();
});

test("lists the gifts that were not taken while paused", async () => {
  await open({ ...gift, paused_dates: ["2027-01-10", "2026-12-10"] });

  expect(
    screen.getByText("Not taken while paused · Jan 10, 2027, Dec 10, 2026"),
  ).toBeTruthy();
});

test("sends the dates the donor read, then says the pause is being confirmed", async () => {
  await open();
  press("Pause monthly gift");
  send.mockResolvedValueOnce(Response.json(indefinite));
  choose("I’ll resume it myself");
  await screen.findByText("Your gift stays paused until you resume it here.");
  expect(review()).toContain(
    "No gifts will be taken from Mar 10, 2027 until you resume.",
  );
  send
    .mockResolvedValueOnce(Response.json({ revision: 5 }, { status: 202 }))
    .mockResolvedValueOnce(
      list(pausedGift({ state: "requested", resumes_on: null })),
    );
  press("Pause giving");

  const said = await screen.findByText("Pause requested — being confirmed.");
  expect(said.closest("[role='status']")).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "$75.00 a month" }),
  );
  expect(send.mock.calls[2]?.[0]).toBe(`/api/donor/recurring/${groupId}/pause`);
  expect(
    z
      .strictObject({
        key: z.uuid(),
        revision: z.literal(4),
        startsOn: z.literal("2027-02-15"),
        resumesOn: z.null(),
      })
      .safeParse(await sentBody(2)).success,
  ).toBe(true);
  expect(screen.queryByText(/^Paused/)).toBeNull();
});

test.each([
  [
    "today's gift goes through",
    { today_goes_through: true, starts_on: "2027-02-16" },
    "Today’s gift goes through. The pause starts tomorrow, Feb 16, 2027.",
  ],
  [
    "no gift is affected",
    { paused_count: 0, paused_dates: [], first_paused: null },
    "No gift falls in this pause, so none is affected.",
  ],
  [
    "one gift is not taken",
    { paused_count: 1, paused_dates: ["2027-03-10"] },
    "This gift will not be taken: Mar 10, 2027.",
  ],
  [
    "many gifts are not taken",
    { paused_count: 14 },
    "14 gifts will not be taken, the first on Mar 10, 2027.",
  ],
  [
    "the pause reaches the last gift date",
    { next_dates: [], final_date: "2027-04-10" },
    "No gift follows, because your last gift date is Apr 10, 2027.",
  ],
])("says before confirming that %s", async (_name, change, words) => {
  await open();
  press("Pause monthly gift");
  choose("Resume on a date");
  send.mockResolvedValueOnce(Response.json({ ...plan, ...change }));
  fireEvent.click(screen.getByRole("button", { name: /February 20, 2027/ }));

  await expect(screen.findByText(words)).resolves.toBeTruthy();
  expect(review().includes("You won’t owe the paused gifts later.")).toBe(
    !("paused_count" in change && change.paused_count === 0),
  );
});

test("keeps an unpaid gift apart from the pause", async () => {
  await open({ ...gift, status: "past_due", invoice_status: "payment_failed" });
  press("Pause monthly gift");
  send.mockResolvedValueOnce(Response.json(indefinite));
  choose("I’ll resume it myself");

  await expect(
    screen.findByText(
      "Your unpaid gift stays unpaid. Pausing doesn’t collect it or cancel it.",
    ),
  ).resolves.toBeTruthy();
});

test("shows why a review failed and asks again on request", async () => {
  await open();
  press("Pause monthly gift");
  send.mockResolvedValueOnce(
    Response.json({ error: "Down." }, { status: 503 }),
  );
  choose("I’ll resume it myself");
  expect((await screen.findByRole("alert")).textContent).toBe(
    "We couldn’t load the details of this change. Try again.",
  );
  expect(confirmButton("Pause giving").hasAttribute("disabled")).toBe(true);

  send.mockResolvedValueOnce(Response.json(indefinite));
  press("Try again");
  await screen.findByText("Your gift stays paused until you resume it here.");
  expect(confirmButton("Pause giving").hasAttribute("disabled")).toBe(false);
});

test("goes back without a change and returns focus to the button", async () => {
  await open();
  press("Pause monthly gift");
  press("Back");

  expect(document.activeElement?.textContent).toBe("Pause monthly gift");
  expect(send).toHaveBeenCalledOnce();
});

test("closes the panel when another change is still being confirmed", async () => {
  const words =
    "An earlier change to this gift is still being confirmed, so nothing was changed. Try again later.";

  await open();
  press("Pause monthly gift");
  send.mockResolvedValueOnce(Response.json(indefinite));
  choose("I’ll resume it myself");
  await screen.findByText("Your gift stays paused until you resume it here.");
  send
    .mockResolvedValueOnce(Response.json({ error: words }, { status: 409 }))
    .mockResolvedValueOnce(list(gift));
  press("Pause giving");

  await screen.findByText(words);
  expect(screen.queryByRole("button", { name: "Pause giving" })).toBeNull();
  expect(screen.queryByText(/Pause requested/)).toBeNull();
  expect(send).toHaveBeenCalledTimes(4);
});

test("repeats the same request after a lost answer, and a new one after another choice", async () => {
  await open();
  press("Pause monthly gift");
  send.mockResolvedValueOnce(Response.json(indefinite));
  choose("I’ll resume it myself");
  await screen.findByText("Your gift stays paused until you resume it here.");
  send
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("offline"));
  press("Pause giving");
  await screen.findByRole("alert");
  press("Pause giving");
  await waitFor(() => {
    expect(send).toHaveBeenCalledTimes(4);
  });
  expect(send.mock.calls[3]?.[1]?.body).toBe(send.mock.calls[2]?.[1]?.body);

  await waitFor(() => {
    expect(confirmButton("Pause giving").hasAttribute("disabled")).toBe(false);
  });
  choose("Resume on a date");
  send.mockResolvedValueOnce(Response.json(plan));
  fireEvent.click(screen.getByRole("button", { name: /February 20, 2027/ }));
  await screen.findByText(/^These gifts will not be taken/);
  send
    .mockResolvedValueOnce(Response.json({ revision: 5 }, { status: 202 }))
    .mockResolvedValueOnce(list(pausedGift()));
  press("Pause giving");
  await screen.findByText(/^Paused — Resumes/);

  const key = z.object({ key: z.uuid() });
  expect(key.parse(await sentBody(5)).key).not.toBe(
    key.parse(await sentBody(2)).key,
  );
});

test("starts a change from the present pause and sends nothing that is already so", async () => {
  await open(pausedGift());
  send.mockResolvedValueOnce(
    Response.json({ ...plan, revision: 5, resumes_on: "2027-09-01" }),
  );
  press("Change pause");

  expect(
    screen
      .getByRole("radio", { name: "Resume on a date" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    screen.getByRole("button", { name: /September 1, 2027/ }),
  ).toBeTruthy();
  await screen.findByText("This is how your pause is set now.");
  await screen.findByText(/^These gifts will not be taken/);
  expect(confirmButton("Save pause changes").hasAttribute("disabled")).toBe(
    true,
  );

  send.mockResolvedValueOnce(Response.json({ ...indefinite, revision: 5 }));
  choose("I’ll resume it myself");
  await screen.findByText("Your gift stays paused until you resume it here.");
  expect(confirmButton("Save pause changes").hasAttribute("disabled")).toBe(
    false,
  );
});

test("reviews a resume with the next gift, the card and that nothing is charged now", async () => {
  await open(pausedGift({ resumes_on: null }, { next_date: null }));
  send.mockResolvedValueOnce(
    Response.json({ ...resumePlan, today_stays_paused: true }),
  );
  press("Resume monthly gift");
  expect(document.activeElement?.textContent).toBe("Resume your monthly gift");

  await waitFor(() => {
    expect(review()).toEqual([
      "Next gift: $75.00 from visa ending in 4242 on Mar 10, 2027, then Apr 10, 2027 and May 10, 2027.",
      "Destinations: General fund ($40.00) and Ruth Example ($35.00).",
      "Today’s gift stays paused.",
      "Nothing is charged now.",
    ]);
  });
  send
    .mockResolvedValueOnce(Response.json({ revision: 6 }, { status: 202 }))
    .mockResolvedValueOnce(
      list({
        ...pausedGift({
          state: "resume_requested",
          starts_on: null,
          resumes_on: null,
        }),
        revision: 6,
        can_resume: false,
        next_date: "2027-03-10",
      }),
    );
  press("Confirm resume");

  await screen.findByText("Resume requested, being confirmed.");
  expect(send.mock.calls[2]?.[0]).toBe(
    `/api/donor/recurring/${groupId}/resume`,
  );
  await expect(sentBody(2)).resolves.toMatchObject({
    revision: 5,
    endsOn: "2027-02-15",
  });
});

test("says that today's gift goes through when a resume lets it", async () => {
  await open(pausedGift({ resumes_on: null }, { next_date: null }));
  send.mockResolvedValueOnce(
    Response.json({ ...resumePlan, today_goes_through: true }),
  );
  press("Resume monthly gift");

  await waitFor(() => {
    expect(review()).toEqual([
      "Today’s gift of $75.00 goes through.",
      "Next gift: $75.00 from visa ending in 4242 on Mar 10, 2027, then Apr 10, 2027 and May 10, 2027.",
      "Destinations: General fund ($40.00) and Ruth Example ($35.00).",
    ]);
  });
});

test.each(["card_missing", "card_expired"])(
  "names no card in the review of a resume that was refused for %s",
  async (reason) => {
    await open(
      pausedGift({
        state: "resume_blocked",
        reason,
        starts_on: null,
        resumes_on: null,
      }),
    );
    send.mockResolvedValueOnce(Response.json(resumePlan));
    press("Resume monthly gift");

    await waitFor(() => {
      expect(review()).toEqual([
        "Next gift: $75.00 on Mar 10, 2027, then Apr 10, 2027 and May 10, 2027.",
        "Destinations: General fund ($40.00) and Ruth Example ($35.00).",
        "When we last checked, this gift had no card we can charge. Change the card first, or your next gift may fail.",
        "Nothing is charged now.",
      ]);
    });
  },
);

test.each([
  [paused(), "Paused — Resumes on Sep 1, 2027. Next gift Sep 10, 2027."],
  [
    paused({ resumes_on: null }),
    "Paused indefinitely. Your gift stays paused until you resume it.",
  ],
  [
    paused({ starts_on: "2027-02-16" }),
    "Your pause starts on Feb 16, 2027. Resumes on Sep 1, 2027. Next gift Sep 10, 2027.",
  ],
  [
    paused({ starts_on: "2027-02-16", resumes_on: null }),
    "Your pause starts on Feb 16, 2027 and lasts until you resume it.",
  ],
  [paused({ state: "requested" }), "Pause requested — being confirmed."],
  [
    paused({ state: "uncertain" }),
    "We couldn’t confirm that your gift is paused. It may still be charged. Contact the organization before trying again.",
  ],
  [
    paused({ state: "failed", first_date: "2027-03-10" }),
    "We couldn’t pause your gift, so it is not paused. Your gift on Mar 10, 2027 may be charged.",
  ],
  [
    paused({ state: "resume_uncertain" }),
    "We couldn’t confirm that your gift has started again. Contact the organization before trying again.",
  ],
  [
    paused({ state: "requested", first_date: "2027-02-10" }),
    "Pause requested — being confirmed. Your gift on Feb 10, 2027 may be charged.",
  ],
  [
    paused({ state: "requested", first_date: "2027-03-10" }),
    "Pause requested — being confirmed.",
  ],
  [
    paused({ state: "resume_blocked", reason: "card_expired" }),
    "Paused — Resumes on Sep 1, 2027. Your gift is still paused because its card has expired. Change the card to start it again.",
  ],
  [
    paused({
      state: "resume_blocked",
      reason: "card_expired",
      starts_on: null,
      resumes_on: null,
    }),
    "Your gift is still paused because its card has expired. Change the card to start it again.",
  ],
  [
    paused({
      state: "resume_blocked",
      reason: "subscription_inactive",
      starts_on: null,
      resumes_on: null,
    }),
    "Your gift is still paused because we couldn’t start it again. Contact the organization.",
  ],
  [
    paused({ state: "changed" }),
    "Your gift was changed at the payment provider. Contact the organization to find out whether it will be charged.",
  ],
  [
    paused({ state: "changed", provider_paused: false }),
    "Your gift was changed at the payment provider. Contact the organization to find out whether it will be charged.",
  ],
])("says plainly how the pause stands %j", async (pause, words) => {
  await open(pausedGift(pause));

  expect(screen.getByText(words).closest("[role='status']")).toBeTruthy();
  expect(screen.queryAllByText(/^Paused/).length > 0).toBe(
    pause.state === "paused" || pause.state === "resume_blocked",
  );
});

const badge = () => document.querySelector('[data-slot="badge"]')?.textContent;

const standings: [RecurringPause | null, string][] = [
  [null, "Active"],
  [paused({ state: "requested" }), "Active"],
  [paused({ state: "failed" }), "Active"],
  [paused(), "Paused"],
  [paused({ state: "resume_blocked" }), "Paused"],
  [paused({ state: "resume_requested" }), "Paused"],
  [paused({ state: "changed", provider_paused: true }), "Paused"],
  [paused({ state: "changed", provider_paused: false }), "Unconfirmed"],
  [paused({ state: "changed" }), "Unconfirmed"],
  [paused({ state: "uncertain" }), "Unconfirmed"],
  [paused({ state: "resume_uncertain" }), "Unconfirmed"],
];

test.each(standings)(
  "calls the donor's gift active only while nothing says otherwise %j",
  async (pause, words) => {
    await open(pausedGift({}, { pause }));

    expect(badge()).toBe(words);
  },
);

test("tells the donor that the payment provider paused the gift, with no next date and no way to resume it here", async () => {
  await open(
    pausedGift(
      {
        state: "changed",
        provider_paused: true,
        starts_on: null,
        resumes_on: null,
      },
      { next_date: null, can_pause: false, can_resume: false },
    ),
  );

  expect(
    screen
      .getByText(
        "Your gift is paused at the payment provider. It isn’t charged while it is paused. Contact the organization to start it again.",
      )
      .closest("[role='status']"),
  ).toBeTruthy();
  expect(screen.queryByText(/^Next gift/)).toBeNull();
  expect(screen.queryByRole("button", { name: /pause|resume/i })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Stop monthly gift" }),
  ).toBeTruthy();
});

test("keeps the past due badge of a gift that is paused at the payment provider", async () => {
  await open(
    pausedGift(
      { state: "changed", provider_paused: true },
      { status: "past_due", next_date: null },
    ),
  );

  expect(badge()).toBe("Past due");
});

test("shows a recorded stop, not the pause, once the donor stops a gift that is paused at the payment provider", async () => {
  const row = pausedGift(
    { state: "changed", provider_paused: true },
    {
      ctrl_state: "control_lost",
      next_date: null,
      can_pause: false,
      can_request_stop: true,
    },
  );

  await open(row);
  expect(badge()).toBe("Paused");
  press("Stop monthly gift");
  send
    .mockResolvedValueOnce(
      Response.json(
        { revision: 5, status: "stop_pending", outcome: "parked" },
        { status: 202 },
      ),
    )
    .mockResolvedValueOnce(list(row));
  press("Record stop request");

  await waitFor(() => expect(badge()).toBe("Stop pending"));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  expect(badge()).toBe("Stop pending");
});

test("keeps amount and card changes, and never offers a skip, while paused", async () => {
  await open(pausedGift({ resumes_on: null }, { next_date: null }));

  expect(buttons()).toEqual([
    "Change amount for General fund",
    "Change amount for Ruth Example",
    "Change card",
    "Resume monthly gift",
    "Change pause",
    "Stop monthly gift",
  ]);
  press("Change amount for General fund");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "50" } });
  expect(screen.getByText(/^Request \$50\.00/).textContent).toContain(
    "from the next gift after your pause.",
  );
});

test.each([
  ["requested", "uncertain"],
  ["resume_requested", "resume_uncertain"],
] as const)(
  "closes an open form when a pause that was %s becomes %s",
  async (before, after) => {
    const client = await open(pausedGift({ state: before }));
    press("Change card");
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    send.mockResolvedValueOnce(list(pausedGift({ state: after })));
    await client.invalidateQueries();

    await waitFor(() => {
      expect(buttons()).toEqual(["Stop monthly gift"]);
    });
  },
);

test.each(["uncertain", "resume_uncertain"] as const)(
  "offers only the stop while a pause is %s",
  async (state) => {
    await open(pausedGift({ state }));

    expect(buttons()).toEqual(["Stop monthly gift"]);
  },
);

test.each([
  ["a suspended organization", { can_edit: false }, false],
  ["no permission to pause", { can_pause: false }, false],
  ["the wallet", {}, true],
])("offers no pause for %s", async (_name, change, wallet) => {
  await open({ ...gift, ...change }, wallet);

  expect(screen.queryByRole("button", { name: /pause/i })).toBeNull();
});

test("shows staff the gifts that were not taken while paused", async () => {
  send.mockResolvedValueOnce(
    Response.json({
      commitments: [
        {
          ...pausedGift(),
          paused_dates: ["2027-01-10"],
          donor_id: null,
          needs_proof: false,
          cases: [],
        },
      ],
      canCancel: true,
      canAdopt: false,
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecurringCommitmentsPanel />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

  await expect(
    screen.findByText("Not taken while paused · January 10, 2027"),
  ).resolves.toBeTruthy();
});

test.each([
  [
    paused({ state: "requested" }),
    "The donor asked to pause this gift. It is not set at the payment provider yet.",
  ],
  [
    paused(),
    "Paused by the donor from February 15, 2027. Resumes on September 1, 2027.",
  ],
  [
    paused({ resumes_on: null }),
    "Paused by the donor from February 15, 2027, until the donor resumes it.",
  ],
  [
    paused({ state: "uncertain" }),
    "The donor asked to pause this gift. We could not confirm it. Check the subscription with the payment provider.",
  ],
  [
    paused({ state: "failed" }),
    "The donor asked to pause this gift, but the pause failed. The next gift is still planned.",
  ],
  [
    paused({ state: "resume_requested" }),
    "The gift is about to start again. It is not confirmed at the payment provider yet.",
  ],
  [
    paused({ state: "resume_uncertain" }),
    "The gift should have started again. We could not confirm it. Check the subscription with the payment provider.",
  ],
  [
    paused({ state: "resume_blocked", reason: "card_missing" }),
    "Paused by the donor. Resumes on September 1, 2027, but it cannot start again yet: the subscription has no card.",
  ],
  [
    paused({
      state: "resume_blocked",
      reason: "card_missing",
      starts_on: null,
      resumes_on: null,
    }),
    "The pause is over, but the gift is still paused: the subscription has no card.",
  ],
  [
    paused({ state: "changed" }),
    "The subscription was changed at the payment provider, outside this system. Check whether it collects gifts.",
  ],
  [
    paused({ state: "changed", provider_paused: true }),
    "This gift is paused at the payment provider, outside this system. No gifts are collected while it is paused.",
  ],
])("tells staff in plain words about a pause %j", async (pause, words) => {
  send.mockResolvedValueOnce(
    Response.json({
      commitments: [
        { ...pausedGift(pause), donor_id: null, needs_proof: false, cases: [] },
      ],
      canCancel: true,
      canAdopt: false,
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecurringCommitmentsPanel />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

  await expect(screen.findByText(words)).resolves.toBeTruthy();
  expect(screen.queryByText(/payment failed|past due|lapsed/i)).toBeNull();
  expect(screen.queryByRole("button", { name: /pause|resume/i })).toBeNull();
});

async function openForStaff(row: GiftRow) {
  send.mockResolvedValueOnce(
    Response.json({
      commitments: [{ ...row, donor_id: null, needs_proof: false, cases: [] }],
      canCancel: true,
      canAdopt: false,
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecurringCommitmentsPanel />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
  await screen.findByText(/^Commitment /);
}

test.each(standings)(
  "shows staff a gift as active only while nothing says otherwise %j",
  async (pause, words) => {
    await openForStaff(pausedGift({}, { pause }));

    expect(badge()).toBe(words);
  },
);

test("keeps the past due badge for staff of a gift that is paused at the payment provider", async () => {
  await openForStaff(
    pausedGift(
      { state: "changed", provider_paused: true },
      { status: "past_due", next_date: null },
    ),
  );

  expect(badge()).toBe("Past due");
});
