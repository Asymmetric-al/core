// @vitest-environment jsdom
import { fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  REFUND_REASONS,
  REFUND_RELEASE_BLOCKED,
} from "../../../../../packages/api/src/admin/accounting/refund-releases-answer";
import { ENTITY } from "./accounting-chart-fixture";
import {
  CHOOSING,
  CHOSEN,
  NEXT,
  NOTHING_LEFT,
  REVIEW,
  START,
  choose,
  click,
  createRefundReleasesHarness,
  idOf,
  itemsOf,
  json,
  line,
  lost,
  pick,
  refund,
  reviewed,
  says,
  toStepTwo,
  waiting,
} from "./accounting-refund-releases-harness";
import type { ReviewedRefund } from "../../../../../packages/api/src/admin/accounting/refund-releases-answer";
import type { RefundReleasesHarness } from "./accounting-refund-releases-harness";

let harness: RefundReleasesHarness;
let answers: RefundReleasesHarness["answers"];
let asked: RefundReleasesHarness["asked"];
let sent: RefundReleasesHarness["sent"];
let mount: RefundReleasesHarness["mount"];
let show: RefundReleasesHarness["show"];
let refresh: RefundReleasesHarness["refresh"];

beforeEach(() => {
  harness = createRefundReleasesHarness();
  ({ answers, asked, sent, mount, show, refresh } = harness);
});

afterEach(() => {
  harness.end();
});

describe("AL-1091: the review of refunds", () => {
  it("says for each refund what happened, when, and what it lowers", async () => {
    answers.review = reviewed({
      refunds: [
        refund(1, 2500, {
          recorded: [
            {
              accountRole: "conditional_gift_liability",
              fundId: "fund-one",
              amount: 1500,
            },
            { accountRole: "refund", fundId: "fund-one", amount: 600 },
            { accountRole: "refund", fundId: "fund-two", amount: 400 },
          ],
        }),
        refund(2, 900, { event: "refund_returned" }),
      ],
    });
    const view = await show();
    const [first, second] = itemsOf(view).map((item) => item.textContent);
    expect(first).toBe(
      "Refund of $25.00In this releaseFrom the gift of January 5, 2026. The money went back February 10, 2026. Asym recorded it February 11, 2026.It goes into your books on February 10, 2026. It lowers what you owe on gifts with a condition by $15.00, then contribution income, on the line for refunds by $10.00.",
    );
    expect(second).toContain("Failed refund of $9.00");
    expect(second).toContain("The money came back February 10, 2026.");
    expect(second).toContain("It raises again contribution income by $9.00.");
    expect(says(view)).toContain(
      "In this release, into February 2026: 1 refund, $25.00 out; 1 failed refund, $9.00 back.",
    );
    expect(
      view.container.querySelector('a[href$="/contributions/gift-1"]'),
    ).toBeTruthy();
  });

  it("has true words for every reason a refund waits", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: REFUND_REASONS.map((reason, place) => waiting(place, reason)),
    });
    const view = await show();
    expect(itemsOf(view)).toHaveLength(REFUND_REASONS.length);
    expect(says(view)).not.toMatch(/[a-z]_[a-z]|undefined/u);
    expect(says(view)).toContain(
      "None of these refunds and disputes can be released now.",
    );
    expect(view.queryByRole("button", { name: NEXT })).toBeNull();
  });

  it("leads a refund of money already passed on to where finance decides it, with no advice", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "nothing_left")],
    });
    const view = await show();
    const [item] = itemsOf(view);
    expect(item?.textContent).toContain(
      "Your books hold too little of this gift. Finance staff say what it was, below under “Waiting for your decision”.",
    );
    expect(item?.textContent).not.toMatch(/by hand|enter|accountant/iu);
    expect(
      within(view.container).queryAllByRole("button", { hidden: true }),
    ).toEqual([]);
    expect(view.queryByRole("combobox")).toBeNull();
  });

  it("names the entry by hand that has to go before Asym books the refund itself", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [
        waiting(1, "booked_by_hand", {
          inTheWay: { entryId: "entry-one", entryDate: "2026-02-12" },
        }),
      ],
    });
    const [item] = itemsOf(await show());
    expect(item?.textContent).toContain(
      "Booked by hand on February 12, 2026. Take that entry back below, under “Decided so far”. Then Asym books this.",
    );
    expect(item?.textContent).not.toContain("Its gift");
  });

  it("asks for nothing when a refund failed that the books never took", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [
        waiting(1, "refund_not_in_the_books", { event: "refund_returned" }),
      ],
    });
    const [item] = itemsOf(await show());
    expect(item?.textContent).toContain(
      "The refund it returns isn’t in your books, so there is nothing to put back. Nothing for your team to do.",
    );
  });

  it("says why a refund of restricted money from before the books waits, and asks nobody for anything", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "opening_restriction_unknown")],
    });
    const view = await show();
    const [item] = itemsOf(view);
    expect(item?.textContent).toContain(
      "Its gift is in your opening balances, under a donor restriction. Asym doesn’t know which one, and never guesses. So this waits for a decision.",
    );
    expect(
      within(view.container).queryAllByRole("button", { hidden: true }),
    ).toEqual([]);
  });

  it("asks nobody to release the change a refund waits for, because that one can wait too", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [
        waiting(1, "gift_correction"),
        waiting(2, "another_refund_first", { event: "refund_returned" }),
      ],
    });
    const [, item] = itemsOf(await show());
    expect(item?.textContent).toContain(
      "Another change to this gift comes first. The other refund or dispute of this gift goes in first. While that one waits, this one waits with it.",
    );
    expect(item?.textContent).not.toMatch(/release the|release that/iu);
  });

  it("never says “yet” of a refund whose gift never goes into the books", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "test_payment", { state: "excluded" })],
    });
    const [item] = itemsOf(await show());
    expect(item?.textContent).toContain("Its gift never goes into these books");
    expect(item?.textContent).not.toContain("yet");
  });

  it("says what to do about a refund of a gift that a person may have recorded from another system", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [
        waiting(1, "gift_recorded_outside_asym", { state: "excluded" }),
      ],
    });
    const [item] = itemsOf(await show());
    expect(item?.textContent).toContain(
      "Its gift was recorded outside Asym first. No release takes it. If you recorded the gift under “Entries”, reverse that entry, then record what is left of the gift.",
    );
    expect(item?.textContent).not.toContain("never goes into");
  });

  it("says that a refund waits for a gift the books never held", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "gift_not_in_the_books")],
    });
    const [item] = itemsOf(await show());
    expect(item?.textContent).toContain(
      "This gift reached Asym after your books opened. This waits until the gift itself is in your books.",
    );
  });

  it("sends a refund for the accountant to the month and the rules, and one from before the books to the rules alone", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [
        waiting(1, "policy_names_no_treatment"),
        waiting(2, "policy_names_no_treatment", { happenedOn: "2025-12-20" }),
      ],
    });
    const view = await show();
    const [first, second] = itemsOf(view).map((item) => item.textContent);
    expect(first).toContain(
      "Then reopen its month under “Periods”, or confirm other rules",
    );
    expect(second).toContain("The money moved before your books opened.");
    expect(second).toContain("then confirm other rules");
    expect(second).not.toContain("reopen");
    expect(says(view)).not.toMatch(/by hand/u);
  });

  it("names what holds every refund back, in the words for refunds", async () => {
    answers.review = reviewed({
      refunds: [refund(1, 2500, { state: "held" })],
      blocks: [
        {
          cause: "policy",
          reason: "event_date_not_covered",
          accountRole: null,
        },
        { cause: "account", reason: "account_unknown", accountRole: "refund" },
      ],
      reviewSha256: null,
    });
    const view = await show();
    expect(says(view)).toContain(REFUND_RELEASE_BLOCKED.event_date_not_covered);
    expect(says(view)).toContain(
      `For refunds: ${REFUND_RELEASE_BLOCKED.account_unknown}`,
    );
    expect(says(view)).toContain("They come in once those are settled.");
    expect(view.queryByRole("button", { name: NEXT })).toBeNull();
  });

  it.each(["restore_check_due", "restore_check_failed"] as const)(
    "says once that the books wait for their check, and points each refund there (%s)",
    async (reason) => {
      answers.review = reviewed({
        ...NOTHING_LEFT,
        refunds: [waiting(1, reason), waiting(2, reason)],
        blocks: [{ cause: "period", reason, accountRole: null }],
      });
      const view = await show();
      expect(view.getAllByText(REFUND_RELEASE_BLOCKED[reason])).toHaveLength(1);
      expect(REFUND_RELEASE_BLOCKED[reason]).toContain("“Check these books”");

      for (const { textContent } of itemsOf(view)) {
        expect(textContent).toContain("Wait for the points above.");
      }

      expect(view.queryByRole("button", { name: NEXT })).toBeNull();
    },
  );

  it("lets a person choose where a refund goes, asks the server again and keeps the focus", async () => {
    answers.review = reviewed(CHOOSING);
    const view = await show();
    expect(itemsOf(view)[0]?.textContent).toContain("Choose first");
    answers.review = reviewed(CHOSEN);
    await choose(view, "The first open month, March 2026");
    await view.findByRole("button", { name: NEXT });
    expect(asked.mock.lastCall?.[0]).toEqual({
      legalEntityId: ENTITY,
      periodStart: null,
      after: null,
      refunds: [{ refundId: idOf(1), treatment: "first_open_month" }],
    });
    expect(itemsOf(view)[0]?.textContent).toContain(
      "It goes into your books on March 1, 2026, the first day of the first open month.",
    );
    expect(
      view.getByRole("combobox", { name: "Where does it go in your books?" })
        .textContent,
    ).toContain("The first open month, March 2026");
    await toStepTwo(view);
    click(view, START);
    fireEvent.change(
      view.getByLabelText(
        "What did you check, and why do they go into this month?",
      ),
      { target: { value: "Agreed." } },
    );
    click(view, "Release and post");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[0]).toMatchObject({
      refunds: [{ refundId: idOf(1), treatment: "first_open_month" }],
      reason: "Agreed.",
    });
  });

  it("takes a choice back", async () => {
    answers.review = reviewed(CHOOSING);
    const view = await show();
    answers.review = reviewed(CHOSEN);
    await choose(view, "The first open month, March 2026");
    await view.findByRole("button", { name: NEXT });
    answers.review = reviewed(CHOOSING);
    await choose(view, "Not chosen yet");
    await waitFor(() => {
      expect(view.queryByRole("button", { name: NEXT })).toBeNull();
    });
    expect(itemsOf(view)[0]?.textContent).toContain("Choose first");
  });

  it("goes nowhere while the server still answers a choice", async () => {
    answers.review = reviewed({
      ...REVIEW,
      refunds: [refund(3, 100), ...(CHOOSING.refunds ?? [])],
    });
    const view = await show();

    const { promise: held, resolve: answer } =
      Promise.withResolvers<undefined>();

    answers.review = async () => {
      await held;

      return await reviewed(CHOSEN)();
    };

    await choose(view, "Its own month, once a person reopens it");
    click(view, "Checking…");
    expect(view.getByRole("heading", { name: /^Step 1 of 2/u })).toBeTruthy();
    answer(undefined);
    await view.findByRole("button", { name: NEXT });
  });

  it("offers no choice to a person who may not make it, and says who can", async () => {
    answers.review = reviewed({ ...CHOOSING, mayChoose: false });
    const view = await show();
    expect(view.queryByRole("combobox")).toBeNull();
    expect(says(view)).toContain(
      "Someone who may post to closed months chooses where it goes.",
    );
  });

  it("asks for one month at a time", async () => {
    answers.review = reviewed({
      months: [
        { periodStart: "2026-02-01", state: "open", refunds: 1 },
        { periodStart: "2026-03-01", state: "soft_closed", refunds: 2 },
      ],
    });
    const view = await show();
    await pick(
      view,
      "Month in your books",
      "March 2026, soft closed: 2 to release",
    );
    await waitFor(() => {
      expect(asked.mock.lastCall?.[0]).toMatchObject({
        periodStart: "2026-03-01",
      });
    });
  });

  it("walks through more refunds than one release holds", async () => {
    answers.review = reviewed({ stoppedBy: "refunds", nextAfter: idOf(2) });
    const view = await show();
    expect(says(view)).toContain(
      "One release takes up to 100 refunds and disputes, so this part stops there. A month counts only what is in this part. Other parts can hold more for the same month.",
    );
    answers.review = reviewed();
    click(view, "Next part");
    await view.findByRole("button", { name: "First part" });
    expect(asked.mock.lastCall?.[0]).toMatchObject({ after: idOf(2) });
    await view.findByText(/^This is the last part\./u);
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Refunds and disputes");
    });
    click(view, "First part");
    fireEvent.focus(document.body);
    await waitFor(() => {
      expect(view.queryByRole("button", { name: "First part" })).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Refunds and disputes");
    });
  });

  it("says so when no refund of a part goes into a month yet", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "gift_not_released")],
      stoppedBy: "refunds",
      nextAfter: idOf(1),
    });
    expect(says(await show())).toContain(
      "None of these goes into a month yet. Other parts can hold some that do.",
    );
  });

  it("keeps the last review and the month when another month can’t be read", async () => {
    answers.review = reviewed({
      months: [
        { periodStart: "2026-02-01", state: "open", refunds: 1 },
        { periodStart: "2026-03-01", state: "open", refunds: 2 },
      ],
    });
    const view = await show();
    answers.review = lost;
    await pick(view, "Month in your books", "March 2026: 2 to release");
    const error = await view.findByRole("alert");
    expect(error.textContent).toContain(
      "That couldn’t load. This is what you saw before",
    );
    expect(itemsOf(view)).toHaveLength(2);
    expect(
      view.getByRole("combobox", { name: "Month in your books" }).textContent,
    ).toContain("February 2026");
  });

  it("warns about a restricted fund that falls short, and still lets a person release", async () => {
    answers.review = reviewed({
      shortfalls: [
        { fundId: "fund-one", fundName: "Water wells", amount: 700 },
        { fundId: "fund-two", fundName: null, amount: 100 },
      ],
    });
    const view = await show();
    await toStepTwo(view);
    expect(
      view
        .getByText("This leaves a donor restriction short")
        .closest('[class*="line-clamp"]'),
    ).toBeNull();
    expect(says(view)).toContain(
      "More goes back than is left of the gifts with the same donor restriction in:",
    );
    expect(says(view)).toContain("Water wells: $7.00 short");
    expect(says(view)).toContain("A missionary’s fund: $1.00 short");
    expect(view.getByRole("button", { name: START })).toBeTruthy();
  });

  it("warns about the same donor restriction when 40.00 goes back while another restriction in the Fund holds 50.00", async () => {
    answers.review = reviewed({
      refunds: [refund(1, 4000)],
      recorded: [
        line("debit", 4000, { fundName: "Field work in Asia" }),
        line("credit", 4000, { fundName: "Field work in Asia" }),
      ],
      shortfalls: [
        { fundId: "fund-one", fundName: "Field work in Asia", amount: 4000 },
      ],
    });
    const view = await show();
    await toStepTwo(view);
    const text = says(view);
    expect(text).toContain("This leaves a donor restriction short");
    expect(text).toContain(
      "More goes back than is left of the gifts with the same donor restriction in:",
    );
    expect(text).toContain("Field work in Asia: $40.00 short");
    expect(text).not.toContain("gifts with donor restrictions in:");
    expect(text).not.toContain("restricted fund short");
  });

  it("shows both sides of the entry in words for money that goes back", async () => {
    const view = await show();
    await toStepTwo(view);

    const rows = within(
      view.getByRole("table", { name: "Fund: Water wells" }),
    ).getAllByRole("row");

    expect(rows[1]?.textContent).toMatch(
      /^4000 ContributionsLess from gifts with donor restrictions1 refund or dispute.*\$25\.00$/u,
    );
    expect(rows[2]?.textContent).toMatch(
      /^1100 ClearingMoney going back through the payment processor.*\$25\.00$/u,
    );
    expect(says(view)).toContain(
      "By version 4 of your rules for gifts, version 2 of your rules under “When something changes later” and version 3 of the funds",
    );
  });

  it("says that there is nothing to release, and what the opening holds already", async () => {
    answers.review = reviewed({ ...NOTHING_LEFT, inTheOpening: 2 });
    const view = mount();
    await view.findByText("No refunds or disputes to release.");
    expect(says(view)).toContain(
      "2 refunds from before your books opened are already in your opening balances, so they aren’t released here.",
    );
  });

  it("shows that it loads, that it failed, and nothing for books that never started", async () => {
    answers.review = lost;
    const view = mount();
    expect(
      view.getByRole("status", {
        name: "Loading the refunds and disputes to release",
      }),
    ).toBeTruthy();
    await view.findByText("Your refunds and disputes couldn’t load");
    answers.review = json({ state: "books_not_started" });
    click(view, "Try again");
    await waitFor(() => {
      expect(
        view.queryByRole("heading", { name: "Refunds and disputes" }),
      ).toBeNull();
    });
  });

  it("keeps the last review when a refresh fails, and says it may be old", async () => {
    const view = await show();
    answers.review = lost;
    await refresh();
    await view.findByText("These refunds and disputes may be old");
    expect(itemsOf(view)).toHaveLength(2);
  });
});

const held = (
  event: ReviewedRefund["event"],
  place: number,
  amount: number,
  extra: Partial<ReviewedRefund> = {},
) =>
  refund(place, amount, {
    event,
    dispute: { id: "dispute-one", step: 1, disputed: amount, aboveTheGift: 0 },
    recorded: [
      {
        accountRole: "processor_dispute_receivable",
        fundId: "fund-one",
        amount,
      },
    ],
    ...extra,
  });

describe("AL-3702: the steps of a dispute in the same review", () => {
  it("says for each step what happened, when, and what it does to the books", async () => {
    answers.review = reviewed({
      refunds: [
        held("dispute_opened", 1, 10_000),
        held("dispute_won", 2, 10_000),
        held("dispute_called_off", 3, 10_000),
        held("dispute_lost", 4, 10_000, {
          recorded: [
            { accountRole: "dispute", fundId: "fund-one", amount: 10_000 },
          ],
        }),
        held("dispute_won_after_loss", 5, 10_000, {
          recorded: [
            { accountRole: "dispute", fundId: "fund-one", amount: 10_000 },
          ],
        }),
        held("dispute_lost_more", 6, 2500, {
          recorded: [
            { accountRole: "dispute", fundId: "fund-one", amount: 2500 },
          ],
        }),
      ],
    });
    const view = await show();
    const items = itemsOf(view).map((item) => item.textContent);
    const from = "In this releaseFrom the gift of January 5, 2026.";

    const recorded =
      "Asym recorded it February 11, 2026.It goes into your books on February 10, 2026.";

    const back =
      "The payment processor gives $100.00 back, so your books no longer show it as owed. Income stays as it was.";

    expect(items).toStrictEqual([
      `New dispute of $100.00${from} The dispute opened February 10, 2026. ${recorded} Until the dispute is decided, your books show $100.00 as owed by the payment processor. Income stays as it was.`,
      `Won dispute of $100.00${from} You won it February 10, 2026. ${recorded} ${back}`,
      `Called-off dispute of $100.00${from} It was called off February 10, 2026. ${recorded} ${back}`,
      `Lost dispute of $100.00${from} You lost it February 10, 2026. ${recorded} It lowers contribution income, on the line for lost disputes by $100.00.`,
      `Won-back dispute of $100.00${from} You won it back February 10, 2026. ${recorded} It raises again contribution income, on the line for lost disputes by $100.00.`,
      `Later part of a lost dispute of $25.00${from} It took money that came back February 10, 2026. ${recorded} It lowers contribution income, on the line for lost disputes by $25.00.`,
    ]);
  });

  it("says when a won dispute takes money to the gift's own Fund, and names no Fund of one missionary", async () => {
    answers.review = reviewed({
      refunds: [
        held("dispute_won", 1, 10_000, {
          dispute: {
            id: "dispute-one",
            step: 2,
            disputed: 10_000,
            aboveTheGift: 0,
            moves: [
              {
                fromFundId: "fund-one",
                fromFundName: "Field",
                fundId: "fund-two",
                fundName: "Relief",
                amount: 4000,
              },
              {
                fromFundId: "fund-one",
                fromFundName: "Field",
                fundId: "fund-three",
                fundName: null,
                amount: 1000,
              },
            ],
          },
        }),
        held("dispute_won", 2, 10_000),
      ],
    });
    const items = itemsOf(await show()).map((item) => item.textContent);
    expect(items[0]).toContain(
      "This gift belongs to another fund now than the one in your opening balances. So $40.00 goes from Field to Relief, and $10.00 from Field to a missionary’s fund.",
    );
    expect(items[1]).not.toContain("another fund");
  });

  it("counts each kind of step apart, after the refunds", async () => {
    answers.review = reviewed({
      refunds: [
        refund(1, 2500),
        held("dispute_opened", 2, 4000),
        held("dispute_opened", 3, 1000),
        held("dispute_lost", 4, 4000),
      ],
    });
    const view = await show();
    expect(says(view)).toContain(
      "In this release, into February 2026: 1 refund, $25.00; 2 new disputes, $50.00; 1 lost dispute, $40.00.",
    );
  });

  it("says what of a dispute is above its gift", async () => {
    const above = {
      id: "dispute-one",
      step: 1,
      disputed: 10_000,
      aboveTheGift: 4000,
    };

    answers.review = reviewed({
      refunds: [
        held("dispute_opened", 1, 6000, { dispute: above }),
        held("dispute_opened", 2, 6000),
        waiting(3, "dispute_above_the_gift", {
          event: "dispute_opened",
          state: "excluded",
          amount: 0,
          dispute: { ...above, aboveTheGift: 10_000 },
        }),
      ],
    });
    const items = itemsOf(await show()).map((item) => item.textContent);
    expect(items[0]).toContain("New dispute of $60.00");
    expect(items[0]).toContain(
      "$40.00 of this dispute was above what was left of this gift. If you lose it, finance staff say what that part was, under “Waiting for your decision”.",
    );
    expect(items[1]).not.toContain("above what was left");
    expect(items[2]).toContain(
      "None of it falls on what was left of this gift.",
    );
    expect(items[2]).toContain(
      "$100.00 of this dispute was above what was left of this gift.",
    );
  });

  it.each([
    [
      "dispute_lost",
      {},
      "Finance staff say what that part was, under “Waiting for your decision”.",
    ],
    ["dispute_won", {}, "It came back too, so your books need nothing for it."],
    [
      "dispute_won_after_loss",
      {},
      "It came back too, so your books need nothing for it.",
    ],
    [
      "dispute_won_after_loss",
      { comesBack: { moneyId: idOf(9), amount: 4000 } },
      "Your team had decided what that part was. This release undoes that entry of $40.00 as well.",
    ],
  ] as const)(
    "says for %s what happens with the part above the gift",
    async (event, back, words) => {
      const above = {
        disputed: 10_000,
        aboveTheGift: 4000,
        id: "one",
        step: 2,
      };

      answers.review = reviewed({
        refunds: [held(event, 1, 6000, { dispute: { ...above, ...back } })],
      });
      const [item] = itemsOf(await show());
      expect(item?.textContent).toContain(
        `$40.00 of this dispute was above what was left of this gift. ${words}`,
      );
    },
  );

  it("says that a step is done when finance decided what it was", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "settled_by_hand", { state: "excluded" })],
    });
    const [item] = itemsOf(await show());
    expect(item?.textContent).toContain(
      "Your team decided what this was. Nothing to release: its entry is in your books, below under “Decided so far”.",
    );
  });

  it("says that a loss lowers nothing when refunds took the gift while it was open", async () => {
    answers.review = reviewed({
      refunds: [
        held("dispute_lost", 1, 0, {
          recorded: [],
          dispute: { id: "one", step: 2, disputed: 2500, aboveTheGift: 0 },
        }),
      ],
    });
    const [item] = itemsOf(await show());
    expect(item?.textContent).toContain(
      "Refunds already took what was left of this gift, so it lowers nothing.",
    );
    expect(item?.textContent).not.toMatch(/It lowers/u);
  });

  it.each([
    [
      "dispute_rules_not_confirmed",
      "Your rules don’t cover disputes yet. Your team confirms the newest rules under “How your books record gifts”.",
    ],
    [
      "dispute_step_first",
      "What happened before in this dispute comes first. While that waits, this one waits with it.",
    ],
    [
      "dispute_before_the_gift",
      "No record of which part of the gift was held back. Asym never guesses it. If you lose the dispute, the loss comes in here.",
    ],
    [
      "dispute_loss_not_recorded",
      "Asym has no record that you lost this dispute first. So there is nothing to put back. Nothing for your team to do.",
    ],
  ] as const)("says why a step waits (%s)", async (reason, words) => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, reason, { event: "dispute_won" })],
    });
    const [item] = itemsOf(await show());
    expect(item?.textContent).toContain(words);
  });

  it("shows what the payment processor owes on its own line of the entry", async () => {
    const receivable = {
      accountRole: "processor_dispute_receivable" as const,
      account: { accountId: "six", number: "1150", name: "Disputed money" },
      donorRestriction: null,
      purpose: null,
    };

    answers.review = reviewed({
      refunds: [held("dispute_opened", 1, 2500), held("dispute_lost", 2, 900)],
      recorded: [
        line("debit", 2500, receivable),
        line("credit", 900, { ...receivable, gifts: [idOf(2)] }),
        line("debit", 900, {
          accountRole: "dispute",
          account: { accountId: "five", number: "4910", name: "Disputes" },
          gifts: [idOf(2)],
        }),
        line("credit", 2500),
      ],
    });
    const view = await show();
    await toStepTwo(view);

    const rows = within(view.getByRole("table"))
      .getAllByRole("row")
      .map((row) => row.textContent);

    expect(rows).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^1150 Disputed moneyOwed by the payment processor for a dispute1 refund or dispute/u,
        ),
        expect.stringMatching(
          /^1150 Disputed moneyNo longer owed by the payment processor for a dispute/u,
        ),
        expect.stringMatching(
          /^4910 DisputesLost disputes, shown under contribution income/u,
        ),
      ]),
    );
  });
});
