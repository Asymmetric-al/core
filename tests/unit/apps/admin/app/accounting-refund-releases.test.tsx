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
    expect(says(view)).toContain("None of these refunds can be released now.");
    expect(view.queryByRole("button", { name: NEXT })).toBeNull();
  });

  it("only says that a refund of money already passed on waits, with nothing to do and no advice", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "nothing_left")],
    });
    const view = await show();
    const [item] = itemsOf(view);
    expect(item?.textContent).toContain(
      "Your books hold too little of this gift. This refund waits for a decision. Asym can’t book it yet.",
    );
    expect(item?.textContent).not.toMatch(/by hand|enter|accountant/iu);
    expect(
      within(view.container).queryAllByRole("button", { hidden: true }),
    ).toEqual([]);
    expect(view.queryByRole("combobox")).toBeNull();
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
      "Its gift is in your opening balances, under a donor restriction. Asym doesn’t know which one, and never guesses. So this refund waits for a decision.",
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
      "Another change to this gift comes first. The other refund or failed refund of this gift goes in first. While that one waits, this one waits with it.",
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

  it("says that a refund waits for a gift the books never held", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "gift_not_in_the_books")],
    });
    const [item] = itemsOf(await show());
    expect(item?.textContent).toContain(
      "This gift reached Asym after your books opened. Its refund waits until the gift itself is in your books.",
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
      "One release takes up to 100 refunds, so this part stops there. A month counts only the refunds of this part. Other parts can hold more for the same month.",
    );
    answers.review = reviewed();
    click(view, "Next refunds");
    await view.findByRole("button", { name: "First refunds" });
    expect(asked.mock.lastCall?.[0]).toMatchObject({ after: idOf(2) });
    await view.findByText(/^These are the last refunds\./u);
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Refunds");
    });
    click(view, "First refunds");
    fireEvent.focus(document.body);
    await waitFor(() => {
      expect(view.queryByRole("button", { name: "First refunds" })).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Refunds");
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
      /^4000 ContributionsLess from gifts with donor restrictions1 refund or failed refund.*\$25\.00$/u,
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
    await view.findByText("No refunds to release.");
    expect(says(view)).toContain(
      "2 refunds from before your books opened are already in your opening balances, so they aren’t released here.",
    );
  });

  it("shows that it loads, that it failed, and nothing for books that never started", async () => {
    answers.review = lost;
    const view = mount();
    expect(
      view.getByRole("status", { name: "Loading the refunds to release" }),
    ).toBeTruthy();
    await view.findByText("Your refunds couldn’t load");
    answers.review = json({ state: "books_not_started" });
    click(view, "Try again");
    await waitFor(() => {
      expect(view.queryByRole("heading", { name: "Refunds" })).toBeNull();
    });
  });

  it("keeps the last review when a refresh fails, and says it may be old", async () => {
    const view = await show();
    answers.review = lost;
    await refresh();
    await view.findByText("These refunds may be old");
    expect(itemsOf(view)).toHaveLength(2);
  });
});
