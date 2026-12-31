// @vitest-environment jsdom
import { DocumentScopeProvider } from "@asym/database/document-scope";
import type { JsonObject } from "@asym/database/types";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  createLocaleFormatters,
  LocaleFormatProvider,
} from "@asym/lib/hooks/use-locale-format";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { ParkedWorkQueue } from "../../../../../apps/admin/app/(app)/contributions/parked-work-queue";

const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

const formatters = createLocaleFormatters(
  { locale: "en-US", timeZone: "UTC" },
  true,
);

const scope = {
  tenantId: "tenant",
  userId: "staff",
  assignmentId: "assignment",
  addressPrefix: "/tenant",
};

beforeEach(() => {
  window.history.replaceState(null, "", "/tenant/contributions");
  vi.stubGlobal("fetch", request);
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const seen = "a".repeat(64);
const gift = "00000000-0000-4000-8000-000000000900";

const stopped = {
  what: "refund",
  told: "succeeded",
  toldAt: "2026-12-04T12:00:00Z",
  testMode: false,
  cause: "other_currency",
  canRetry: true,
  canIdentify: false,
  amount: 4000,
  currency: "usd",
  seen,
};

const row = (message: JsonObject) => ({
  id: "00000000-0000-4000-8000-000000000301",
  kind: "event",
  state: "deferred",
  eventType: "refund",
  generation: 2,
  createdAt: "2026-12-07T00:00:00Z",
  message: { ...stopped, ...message },
});

function show() {
  return render(
    <QueryProvider>
      <DocumentScopeProvider scope={scope}>
        <LocaleFormatProvider value={formatters}>
          <ParkedWorkQueue />
        </LocaleFormatProvider>
      </DocumentScopeProvider>
    </QueryProvider>,
  );
}

function answer(items: JsonObject[], post: () => Response, later = items) {
  const sent: unknown[] = [];
  request.mockImplementation(async (_, init) => {
    if (init?.method === "POST") {
      sent.push(JSON.parse(z.string().parse(init.body)));

      return post();
    }

    return Response.json({
      items: sent.length > 0 ? later : items,
      next: null,
    });
  });

  return sent;
}

async function decide(ui: ReturnType<typeof show>, name: string) {
  fireEvent.click(await ui.findByRole("button", { name }));
  const reason = ui.getByLabelText("Decision reason");

  expect(document.activeElement).toBe(reason);
  fireEvent.change(reason, { target: { value: "Checked with the provider" } });
  fireEvent.click(ui.getByRole("checkbox"));
  fireEvent.click(ui.getByRole("button", { name: "Save decision" }));
}

test("says in words what was told, what stopped it, what Core holds and what to do", async () => {
  request.mockResolvedValue(
    Response.json({
      items: [
        row({
          what: "refund",
          told: "succeeded",
          cause: "above_balance",
          giftLowered: true,
          amount: 8000,
          giftAmount: 10_000,
          giftCurrency: "usd",
          contributionId: gift,
          testMode: true,
        }),
      ],
      next: null,
    }),
  );
  const ui = show();
  const item = await ui.findByRole("listitem");
  const text = item.textContent ?? "";

  expect(text).toContain("Refund of $80.00");
  expect(text).toContain("December 4, 2026");
  expect(text).toContain("Test payment");
  expect(text).toContain("The money was paid back.");
  expect(text).toContain("The amount is more than what is left of the gift.");
  expect(text).toContain("Core holds nothing of it.");
  expect(text).toContain("$100.00 was paid for the gift.");
  expect(text).toContain(
    "The gift was corrected to less than was paid. Correct it to what was really paid first, then try again.",
  );
  expect(
    within(item).getByRole("link", { name: "Open the gift" }),
  ).toHaveProperty("pathname", `/tenant/contributions/${gift}`);
  expect(
    within(item).getByRole("button", { name: "Try message again" }),
  ).toBeTruthy();
  expect(
    within(item).queryByRole("button", { name: "Settle without a change" }),
  ).toBeNull();
});

test("offers to try a dispute again that Core once refused for its amount", async () => {
  request.mockResolvedValue(
    Response.json({
      items: [
        row({
          what: "dispute",
          told: "lost",
          cause: "ready",
          canRetry: true,
          contributionId: gift,
        }),
      ],
      next: null,
    }),
  );
  const ui = show();
  const text = (await ui.findByRole("listitem")).textContent ?? "";

  expect(text).toContain("Try it again. Giving then records it itself.");
  expect(text).not.toContain("Core can't record this yet");
  expect(ui.getByRole("button", { name: "Try message again" })).toBeTruthy();
});

test("keeps the list readable when a message offers a decision this page doesn't know", async () => {
  request.mockResolvedValue(
    Response.json({
      items: [
        row({ settle: "something_new" }),
        {
          ...row({ settle: "outside_core" }),
          id: "00000000-0000-4000-8000-000000000302",
        },
      ],
      next: null,
    }),
  );
  const [unknown, known] = await show().findAllByRole("listitem");
  const settling = { name: "Settle without a change" };

  if (!unknown || !known) {
    throw new Error("The list doesn't show both messages");
  }

  expect(unknown.textContent).toContain("Refund of $40.00");
  expect(within(unknown).queryByRole("button", settling)).toBeNull();
  expect(within(known).getByRole("button", settling)).toBeTruthy();
});

test("gives a cause it doesn't know its own sentence", async () => {
  request.mockResolvedValue(
    Response.json({ items: [row({ cause: "something_new" })], next: null }),
  );
  const ui = show();
  const text = (await ui.findByRole("listitem")).textContent ?? "";

  expect(text).toContain("Core can't say what stopped this message.");
  expect(text).toContain("Support has to look at it.");
  expect(text).not.toContain("something_new");
});

test.each([
  [
    "a payment that may still turn out to be Core's",
    { cause: "no_gift", canRetry: false, requestOpen: true },
    "Core asked for a payment on this account and doesn't know yet how that ended.",
  ],
  [
    "a failed refund Giving can record",
    { told: "failed", cause: "ready" },
    "Try it again. Giving then records it itself.",
  ],
  [
    "a message Giving couldn't read",
    { told: "failed", cause: "not_read" },
    "Once Giving can read the message, it records it itself.",
  ],
  [
    "a refund whose payment isn't recorded",
    { told: "failed", cause: "payment_not_recorded", canRetry: false },
    "Giving takes this message up by itself once the payment is recorded.",
  ],
  [
    "a total with a refund a person settled",
    { what: "refund_total", cause: "settled_otherwise" },
    "A person settled a later message that already told how one of these refunds ended.",
  ],
])("says why %s can't be settled", async (_, message, words) => {
  request.mockResolvedValue(
    Response.json({ items: [row(message)], next: null }),
  );
  const ui = show();
  const item = await ui.findByRole("listitem");

  expect(item.textContent).toContain(words);
  expect(item.textContent).not.toContain("Settle it");
  expect(
    within(item).queryByRole("button", { name: "Settle without a change" }),
  ).toBeNull();
});

test.each([
  [
    "outside_core",
    "no_gift",
    "Should the payment be recorded later, Core takes the message up again.",
  ],
  [
    "no_money_moved",
    "other_currency",
    "an older message about the same case that arrives later doesn't change it either.",
  ],
])("says what follows from settling as %s", async (settle, cause, words) => {
  request.mockResolvedValue(
    Response.json({ items: [row({ settle, cause })], next: null }),
  );
  const ui = show();

  expect((await ui.findByRole("listitem")).textContent).toContain(words);
});

test("tries a message again, says that it runs in the background, and moves the focus there", async () => {
  const sent = answer(
    [row({})],
    () => Response.json({ outcome: "retried", replayed: false }),
    [],
  );

  const ui = show();
  await decide(ui, "Try message again");

  const notice = await ui.findByText(
    "Giving tries this message again in the background. If it stops again, it comes back here with its reason.",
  );

  expect(document.activeElement).toBe(notice);
  expect(sent).toEqual([
    {
      kind: "event",
      id: "00000000-0000-4000-8000-000000000301",
      generation: 2,
      action: "retry",
      reason: "Checked with the provider",
      confirmed: true,
      message: { seen },
    },
  ]);
});

test("settles a payment taken outside Core only after a person says so", async () => {
  const sent = answer(
    [row({ cause: "no_gift", settle: "outside_core", canRetry: false })],
    () => Response.json({ outcome: "abandoned", replayed: false }),
    [],
  );

  const ui = show();

  fireEvent.click(
    await ui.findByRole("button", { name: "Settle without a change" }),
  );
  expect(
    ui.getByRole("checkbox", {
      name: "I checked that this payment was taken outside Core",
    }),
  ).toBeTruthy();
  expect(ui.queryByRole("button", { name: "Try message again" })).toBeNull();
  fireEvent.click(ui.getByRole("button", { name: "Cancel" }));
  const settle = ui.getByRole("button", { name: "Settle without a change" });

  expect(document.activeElement).toBe(settle);
  await decide(ui, "Settle without a change");
  await ui.findByText("Message settled. No gift was changed.");
  expect(sent).toMatchObject([
    { action: "abandon", message: { seen, as: "outside_core" } },
  ]);
});

test("lets a person say that a refund is the one the gift shows", async () => {
  const sent = answer(
    [
      row({
        cause: "refund_unidentified",
        canIdentify: true,
        contributionId: gift,
        core: { state: "unidentified", amount: 4000, currency: "usd" },
      }),
    ],
    () => Response.json({ outcome: "retried", replayed: false }),
    [],
  );

  const ui = show();
  const text = (await ui.findByRole("listitem")).textContent ?? "";

  expect(text).toContain(
    "The gift shows $40.00 paid back without the provider's reference.",
  );
  await decide(ui, "This is that refund");
  await ui.findByText(/Giving tries this message again in the background/);
  expect(sent).toMatchObject([
    { action: "retry", message: { seen, identify: true } },
  ]);
});

test("says that a refund of a total failed later, before a person settles the total", async () => {
  request.mockResolvedValue(
    Response.json({
      items: [
        row({
          what: "refund_total",
          told: "succeeded",
          cause: "already_recorded",
          settle: "already_recorded",
          core: { state: "failed", amount: 0, currency: "usd", sameGift: true },
        }),
      ],
      next: null,
    }),
  );
  const text = (await show().findByRole("listitem")).textContent ?? "";

  expect(text).toContain(
    "Core holds these refunds. One of them failed or was canceled after this message. Still paid back today: $0.00.",
  );
  expect(text).not.toContain("Core holds nothing of it");
});

const withAmount = (told: JsonObject, amount: number | undefined) =>
  amount === undefined ? told : { ...told, amount };

const failedOn = (day: string, amount?: number) =>
  withAmount({ failedAt: `2026-03-${day}T12:00:00Z` }, amount);

const known = (day: string, state: string, amount?: number) =>
  withAmount({ on: `2026-03-${day}T12:00:00Z`, state }, amount);

const only =
  "I checked in Stripe that each refund matches and found no refund besides the ones named here";

test.each([
  [
    { countedRefunds: [known("03", "failed", 4000)] },
    "This total fits the refund of $40.00 on March 3, 2026 (failed or canceled).",
  ],
  [
    {
      amount: 4026,
      countedRefunds: [
        known("03", "failed", 2012),
        known("03", "failed", 2014),
      ],
    },
    "This total fits the refunds of $20.12 on March 3, 2026 (failed or canceled) and of $20.14 on March 3, 2026 (failed or canceled).",
  ],
  [
    {
      amount: 5500,
      countedRefunds: [
        known("03", "confirmed", 1000),
        known("04", "failed", 4000),
        known("05", "pending", 500),
      ],
    },
    "This total fits the refunds of $10.00 on March 3, 2026 (paid back), of $40.00 on March 4, 2026 (failed or canceled) and of $5.00 on March 5, 2026 (on its way). Check in Stripe",
  ],
  [
    {
      countedRefunds: [known("03", "failed", 4000)],
      otherRefunds: [known("06", "confirmed", 2500)],
    },
    "This total fits the refund of $40.00 on March 3, 2026 (failed or canceled). Core also knows the refund of $25.00 on March 6, 2026 (paid back), which this total doesn't count. Check in Stripe",
  ],
])(
  "settles a total that some of the known refunds fit only after a look at Stripe",
  async (refunds, sentence) => {
    const sent = answer(
      [
        row({
          what: "refund_total",
          cause: "total_incomplete",
          settle: "refunds_fit",
          ...refunds,
        }),
      ],
      () => Response.json({ outcome: "abandoned", replayed: false }),
      [],
    );

    const ui = show();
    const item = await ui.findByRole("listitem");

    expect(item.textContent).toContain(sentence);
    expect(item.textContent).toContain(
      "Check in Stripe that each refund on this payment matches exactly one shown here by amount and status. Compare the dates where shown. Settle only if both lists match in full. Nothing changes on the gift.",
    );
    fireEvent.click(
      ui.getByRole("button", { name: "Settle without a change" }),
    );
    fireEvent.change(ui.getByLabelText("Decision reason"), {
      target: { value: "Checked with the provider" },
    });
    const save = ui.getByRole("button", { name: "Save decision" });

    expect(save).toHaveProperty("disabled", true);
    fireEvent.click(save);
    expect(sent).toEqual([]);
    fireEvent.click(ui.getByRole("checkbox", { name: only }));
    expect(save).toHaveProperty("disabled", false);
    fireEvent.click(save);
    await ui.findByText("Message settled. No gift was changed.");
    expect(sent).toMatchObject([
      { action: "abandon", message: { seen, as: "refunds_fit" } },
    ]);
  },
);

test("shows both same-day refunds without offering settlement when amounts are hidden", async () => {
  request.mockResolvedValue(
    Response.json({
      items: [
        row({
          what: "refund_total",
          cause: "total_incomplete",
          contributionId: gift,
          amount: undefined,
          countedRefunds: [known("03", "failed")],
          otherRefunds: [known("03", "failed")],
        }),
      ],
      next: null,
    }),
  );

  const ui = show();
  const item = await ui.findByRole("listitem");

  expect(item.textContent).not.toContain("$");
  expect(
    item.textContent?.match(/on March 3, 2026 \(failed or canceled\)/g),
  ).toHaveLength(2);
  expect(
    within(item).getByRole("link", { name: "Open the gift" }),
  ).toHaveProperty("pathname", `/tenant/contributions/${gift}`);
  expect(ui.queryByRole("button", { name: "This is that refund" })).toBeNull();
  expect(item.textContent).toContain(
    "You need the amounts and currency to check this total. Leave this message open and ask support to review it.",
  );
  expect(item.textContent).not.toContain("This total fits");
  expect(
    ui.queryByRole("button", { name: "Settle without a change" }),
  ).toBeNull();
  expect(ui.queryByRole("checkbox", { name: only })).toBeNull();
});

test("keeps the dates and states together when the currency is hidden", async () => {
  request.mockResolvedValue(
    Response.json({
      items: [
        row({
          what: "refund_total",
          cause: "total_incomplete",
          currency: undefined,
          countedRefunds: [known("03", "failed", 4000)],
          otherRefunds: [
            known("06", "confirmed", 2500),
            known("07", "failed", 1000),
          ],
        }),
      ],
      next: null,
    }),
  );
  const item = await show().findByRole("listitem");

  expect(item.textContent).toContain(
    "Core knows the refunds on March 3, 2026 (failed or canceled), on March 6, 2026 (paid back) and on March 7, 2026 (failed or canceled). You need the amounts and currency to check this total.",
  );
  expect(item.textContent).not.toMatch(/4000|2500|1000|\$/);
  expect(
    within(item).queryByRole("button", { name: "Settle without a change" }),
  ).toBeNull();
});

const NOT_ENOUGH =
  "The refunds Core holds that were paid back by then don't add up to this total.";

test.each([
  [
    failedOn("03", 4000),
    `A refund of $40.00 failed or was canceled on March 3, 2026. ${NOT_ENOUGH}`,
  ],
  [
    failedOn("03"),
    `A refund failed or was canceled on March 3, 2026. ${NOT_ENOUGH}`,
  ],
  [
    { amount: 4000 },
    `A refund of $40.00 failed or was canceled. ${NOT_ENOUGH}`,
  ],
])(
  "says why a total that had ended is on the list again",
  async (returnedBy, sentence) => {
    request.mockResolvedValue(
      Response.json({
        items: [
          row({ what: "refund_total", cause: "total_incomplete", returnedBy }),
        ],
        next: null,
      }),
    );
    const item = await show().findByRole("listitem");

    expect(item.textContent).toContain(sentence);
  },
);

test("shows a row that leaves out its days beside the other rows", async () => {
  request.mockResolvedValue(
    Response.json({
      items: [
        row({
          what: "refund_total",
          cause: "total_incomplete",
          settle: "refunds_fit",
          countedRefunds: [{ amount: 4000, state: "failed" }],
          otherRefunds: [{ amount: 1000, state: "confirmed" }],
          returnedBy: {},
        }),
        { ...row({}), id: "00000000-0000-4000-8000-000000000302" },
      ],
      next: null,
    }),
  );
  const [unusual, healthy] = await show().findAllByRole("listitem");

  expect(unusual?.textContent).toContain(
    `A refund failed or was canceled. ${NOT_ENOUGH}`,
  );
  expect(unusual?.textContent).toContain(
    "This total fits the refund of $40.00 (failed or canceled). Core also knows the refund of $10.00 (paid back), which this total doesn't count.",
  );
  expect(healthy?.textContent).toContain(
    "The currency is another one than the gift's.",
  );
});

test.each([
  [
    { state: "confirmed", amount: 4000, currency: "usd", sameGift: true },
    "Core holds as paid back for this payment today: $40.00.",
  ],
  [
    { state: "confirmed", sameGift: true },
    "Core holds refunds of this payment as paid back today.",
  ],
  [
    undefined,
    "None of the refunds Core recorded for this payment counts as paid back.",
  ],
])("says what Core holds for a total that doesn't fit", async (core, words) => {
  const message = { what: "refund_total", cause: "total_incomplete" };
  request.mockResolvedValue(
    Response.json({
      items: [row(core ? { ...message, core } : message)],
      next: null,
    }),
  );
  const item = await show().findByRole("listitem");
  const text = item.textContent ?? "";

  expect(text).toContain(NOT_ENOUGH);
  expect(text).toContain(words);
  expect(text).toContain(
    "Compare the gift with Stripe. If a refund is missing, wait for Core to record it. If none is missing or you can't tell which refunds make up this total, ask support to review it.",
  );
  expect(
    within(item).queryByRole("button", { name: "Settle without a change" }),
  ).toBeNull();
  expect(text).not.toContain("Core holds nothing of it");
});

test("says that a refund Core holds failed or was canceled", async () => {
  request.mockResolvedValue(
    Response.json({
      items: [
        row({
          cause: "refund_differs",
          core: { state: "failed", amount: 2500, currency: "usd" },
        }),
      ],
      next: null,
    }),
  );

  expect((await show().findByRole("listitem")).textContent).toContain(
    "Core holds this refund as failed or canceled: $25.00.",
  );
});

test("shows both sides when Core holds another amount, and offers no settling", async () => {
  request.mockResolvedValue(
    Response.json({
      items: [
        row({
          what: "dispute",
          told: "open",
          cause: "dispute_differs",
          amount: 2600,
          core: {
            state: "open",
            amount: 2500,
            currency: "usd",
            sameGift: true,
          },
        }),
      ],
      next: null,
    }),
  );
  const ui = show();
  const item = await ui.findByRole("listitem");

  expect(item.textContent).toContain("Dispute of $26.00");
  expect(item.textContent).toContain(
    "Core holds this dispute as open: $25.00.",
  );
  expect(item.textContent).toContain("Support has to look at it.");
  expect(
    within(item).queryByRole("button", { name: "Settle without a change" }),
  ).toBeNull();
});

test("doesn't offer a settled message again when the list can't reload", async () => {
  let posted = false;
  request.mockImplementation(async (_, init) => {
    if (init?.method === "POST") {
      posted = true;

      return Response.json({ outcome: "abandoned", replayed: false });
    }

    return posted
      ? Response.json({ error: "down" }, { status: 503 })
      : Response.json({
          items: [
            row({ cause: "already_recorded", settle: "already_recorded" }),
          ],
          next: null,
        });
  });
  const ui = show();
  await decide(ui, "Settle without a change");
  await ui.findByText("Message settled. No gift was changed.");
  await ui.findByText(/Could not load parked payments/);
  expect(
    ui.queryByRole("button", { name: "Settle without a change" }),
  ).toBeNull();
  expect(ui.queryByRole("button", { name: "Try message again" })).toBeNull();
});

test.each([
  [
    "PARKED_GENERATION_CHANGED",
    "This payment changed. Review its latest details before deciding.",
  ],
  [
    "PARKED_ALREADY_DECIDED",
    "Someone already decided on this message. The list shows its latest state.",
  ],
])(
  "after %s loads the list again and offers what is now true",
  async (code, notice) => {
    answer(
      [row({ settle: "no_money_moved", told: "failed" })],
      () => Response.json({ code, error: "No" }, { status: 409 }),
      [row({ seen: "b".repeat(64) })],
    );
    const ui = show();
    await decide(ui, "Settle without a change");
    await ui.findByText(notice);
    await waitFor(() =>
      expect(
        ui.queryByRole("button", { name: "Settle without a change" }),
      ).toBeNull(),
    );
    expect(
      ui.getByRole("button", { name: "Try message again" }),
    ).toHaveProperty("disabled", false);
  },
);

test("keeps the reason a person wrote when the decision is refused", async () => {
  answer([row({ settle: "no_money_moved", told: "failed" })], () =>
    Response.json(
      { error: "This message may name money that Core doesn't hold." },
      { status: 409 },
    ),
  );
  const ui = show();
  await decide(ui, "Settle without a change");
  expect((await ui.findByRole("alert")).textContent).toContain(
    "This message may name money that Core doesn't hold.",
  );
  expect(ui.getByLabelText("Decision reason")).toHaveProperty(
    "value",
    "Checked with the provider",
  );
});
