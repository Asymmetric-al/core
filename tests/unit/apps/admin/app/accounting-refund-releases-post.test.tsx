// @vitest-environment jsdom
import { fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Releases } from "../../../../../apps/admin/app/(app)/accounting/releases";
import { QueryClientProvider } from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { REFUNDS_CHANGED } from "../../../../../packages/api/src/admin/accounting/refund-releases-answer";
import type {
  RefundReview,
  ReviewedRefund,
} from "../../../../../packages/api/src/admin/accounting/refund-releases-answer";
import type { ReleaseSummary } from "../../../../../packages/api/src/admin/accounting/releases-answer";
import { ENTITY } from "./accounting-chart-fixture";
import {
  CHECKED,
  CHOOSING,
  CHOSEN,
  DETAIL,
  MADE,
  NOTHING_LEFT,
  OTHER_SHA,
  SHA,
  START,
  applied,
  choose,
  click,
  createRefundReleasesHarness,
  idOf,
  listed,
  lost,
  pick,
  refund,
  reviewed,
  says,
  toStepTwo,
  waiting,
} from "./accounting-refund-releases-harness";
import type {
  RefundReleasesHarness,
  View,
} from "./accounting-refund-releases-harness";

let harness: RefundReleasesHarness;
let answers: RefundReleasesHarness["answers"];
let asked: RefundReleasesHarness["asked"];
let sent: RefundReleasesHarness["sent"];
let client: RefundReleasesHarness["client"];
let show: RefundReleasesHarness["show"];
let refresh: RefundReleasesHarness["refresh"];
let writing: RefundReleasesHarness["writing"];
let refuse: RefundReleasesHarness["refuse"];

beforeEach(() => {
  harness = createRefundReleasesHarness();
  ({ answers, asked, sent, client, show, refresh, writing, refuse } = harness);
});

afterEach(() => {
  harness.end();
});

describe("AL-1091: the release of refunds", () => {
  it("sends exactly the reviewed refunds and digest, then starts over", async () => {
    const view = await writing("All\n checked.");
    expect(view.getByRole("form").textContent).toContain(
      "Release and post into February 2026: 1 refund, $25.00?",
    );
    answers.review = reviewed(NOTHING_LEFT);
    answers.list = listed(MADE);
    click(view, "Release and post");
    await view.findByText("No refunds or disputes to release.");
    expect(sent.mock.calls).toEqual([
      [
        {
          legalEntityId: ENTITY,
          refunds: [{ refundId: idOf(1), treatment: "own_date" }],
          reviewSha256: SHA,
          reason: "All checked.",
          commandId: sent.mock.calls[0]?.[0].commandId,
        },
      ],
    ]);
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Refunds and disputes");
    });
    expect(view.getByText("The refunds and disputes are posted")).toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("says that the refunds were released when the page can’t load it", async () => {
    const view = await writing();
    answers.review = lost;
    answers.list = lost;
    click(view, "Release and post");
    await view.findByText("The refunds and disputes are posted");
    expect(view.getByText(/couldn’t load the change/u)).toBeTruthy();
  });

  const changedNotice = async (view: View) => {
    await view.findByText("Changed since you looked");
    const [notice, ...others] = view.getAllByRole("alert");
    expect(others).toEqual([]);

    return notice?.textContent;
  };

  it.each([
    [
      "other figures",
      { reviewSha256: OTHER_SHA },
      "Step 1 of 2: What happened",
    ],
    ["no refund at all", NOTHING_LEFT, "No refunds or disputes to release."],
  ] as const)(
    "keeps what a person wrote when the review changed to %s, asks them to look again and sends nothing",
    async (_, extra, place) => {
      const view = await writing("Agreed with the bank.");
      answers.review = reviewed(extra);
      await refresh();
      await changedNotice(view);
      expect(document.activeElement?.textContent).toBe("Review again");
      expect(view.getByLabelText(CHECKED)).toHaveProperty(
        "value",
        "Agreed with the bank.",
      );
      expect(view.queryByRole("button", { name: /^Release/u })).toBeNull();
      fireEvent.submit(view.getByRole("form"));
      expect(sent).not.toHaveBeenCalled();
      click(view, "Review again");
      await waitFor(() => {
        expect(document.activeElement?.textContent).toBe(place);
      });
      answers.review = reviewed({ reviewSha256: OTHER_SHA });
      await refresh();
      await toStepTwo(view);
      click(view, START);
      expect(view.getByLabelText(CHECKED)).toHaveProperty(
        "value",
        "Agreed with the bank.",
      );
      click(view, "Release and post");
      await waitFor(() => {
        expect(sent).toHaveBeenCalledOnce();
      });
      expect(sent.mock.calls[0]?.[0]).toMatchObject({
        reviewSha256: OTHER_SHA,
        reason: "Agreed with the bank.",
      });
    },
  );

  it("doesn’t take a cancelled form for a new look", async () => {
    const view = await writing();
    answers.review = reviewed({ reviewSha256: OTHER_SHA });
    await refresh();
    await changedNotice(view);
    click(view, "Cancel");
    expect(view.queryByRole("form")).toBeNull();
    expect(view.getByText("Changed since you looked")).toBeTruthy();
    expect(view.queryByRole("button", { name: START })).toBeNull();
  });

  it("says which refunds dropped out, which are new, and which go elsewhere or have other figures", async () => {
    answers.review = reviewed({
      refunds: [refund(1, 100), refund(2, 200), refund(3, 300), refund(4, 400)],
    });
    const view = await show();
    await toStepTwo(view);
    answers.review = reviewed({
      refunds: [
        waiting(2, "refund_in_another_month", {
          accountingDate: "2026-03-01",
        }),
        refund(3, 300, { accountingDate: "2026-02-01" }),
        refund(4, 400),
        refund(5, 500, { event: "refund_returned" }),
        refund(6, 600),
      ],
      reviewSha256: OTHER_SHA,
    });
    await refresh();
    const notice = await changedNotice(view);

    for (const words of [
      "No longer in this release: 1 refund, $1.00.",
      "Now goes into another month: 1 refund, $2.00.",
      "New in this release: 1 refund, $6.00 out; 1 failed refund, $5.00 back.",
      "Now with other figures or another date: 1 refund, $3.00.",
    ]) {
      expect(notice).toContain(words);
    }

    expect(notice).not.toContain("$4.00");
  });

  it.each([
    ["amount", { amount: 900 }],
    [
      "recorded lines",
      {
        recorded: [{ accountRole: "refund", fundId: "fund-one", amount: 700 }],
      },
    ],
  ] satisfies [string, Partial<ReviewedRefund>][])(
    "names a refund with the same date and another %s",
    async (_, extra) => {
      answers.review = reviewed({ refunds: [refund(1, 700)] });
      const view = await show();
      await toStepTwo(view);
      answers.review = reviewed({
        refunds: [refund(1, 700, extra)],
        reviewSha256: OTHER_SHA,
      });
      await refresh();
      await expect(changedNotice(view)).resolves.toContain(
        "Now with other figures or another date: 1 refund",
      );
    },
  );

  const EARLIER: Partial<RefundReview> = {
    months: [
      { periodStart: "2026-01-01", state: "open", refunds: 1 },
      { periodStart: "2026-02-01", state: "open", refunds: 1 },
    ],
    periodStart: "2026-01-01",
    refunds: [
      refund(3, 900, { accountingDate: "2026-01-25" }),
      waiting(1, "refund_in_another_month", {
        amount: 2500,
        accountingDate: "2026-02-10",
      }),
    ],
    reviewSha256: OTHER_SHA,
  };

  it("stays in the month a person is in when an earlier one appears, and keeps what they wrote", async () => {
    const view = await writing("Agreed with the bank.");
    await waitFor(() => {
      expect(asked.mock.lastCall?.[0]).toMatchObject({
        periodStart: "2026-02-01",
      });
    });
    answers.review = async () =>
      await reviewed(
        asked.mock.lastCall?.[0].periodStart === "2026-02-01"
          ? { months: EARLIER.months }
          : EARLIER,
      )();
    await refresh();
    await view.findByRole("combobox", { name: "Month in your books" });
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.getByLabelText(CHECKED)).toHaveProperty(
      "value",
      "Agreed with the bank.",
    );
    click(view, "Release and post");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
  });

  it("never says that a refund goes elsewhere when its date is the same", async () => {
    const view = await show();
    await toStepTwo(view);
    answers.review = reviewed(EARLIER);
    await refresh();
    const notice = await changedNotice(view);
    expect(notice).toContain("No longer in this release: 1 refund, $25.00.");
    expect(notice).not.toContain("another month");
  });

  it("starts at the first step when a person takes another month, also from the second", async () => {
    const months: RefundReview["months"] = [
      { periodStart: "2026-02-01", state: "open", refunds: 1 },
      { periodStart: "2026-03-01", state: "open", refunds: 1 },
    ];

    answers.review = reviewed({ months });
    const view = await show();
    await toStepTwo(view);
    answers.review = reviewed({
      months,
      periodStart: "2026-03-01",
      reviewSha256: OTHER_SHA,
    });
    await pick(view, "Month in your books", "March 2026: 1 to release");
    await view.findByRole("heading", { name: /^Step 1 of 2/u });
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("shows what was sent while it is being posted, whatever the review says by then", async () => {
    const view = await writing();

    const { promise: held, resolve: answer } =
      Promise.withResolvers<undefined>();

    answers.write = async () => {
      await held;

      return await applied();
    };

    click(view, "Release and post");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    answers.review = reviewed({
      refunds: [refund(1, 9900)],
      inTheOpening: 1,
      reviewSha256: OTHER_SHA,
    });
    await refresh();
    await view.findByText(/^1 refund from before your books opened/u);
    expect(view.getByRole("form").textContent).toContain(
      "Release and post into February 2026: 1 refund, $25.00?",
    );
    expect(says(view)).not.toContain("$99.00");
    expect(view.queryByText("Changed since you looked")).toBeNull();
    answer(undefined);
    await view.findByText("The refunds and disputes are posted");
  });

  it("forgets the choices of a person after their release", async () => {
    answers.review = reviewed(CHOOSING);
    const view = await show();
    answers.review = reviewed(CHOSEN);
    await choose(view, "The first open month, March 2026");
    await toStepTwo(view);
    click(view, START);
    fireEvent.change(
      view.getByLabelText(
        "What did you check, and why do they go into this month?",
      ),
      { target: { value: "Agreed." } },
    );
    answers.review = reviewed(NOTHING_LEFT);
    answers.list = listed(MADE);
    click(view, "Release and post");
    await view.findByText("No refunds or disputes to release.");
    await waitFor(() => {
      expect(asked.mock.lastCall?.[0]).toMatchObject({ refunds: [] });
    });
  });

  it("says that nothing was released when something changed first", async () => {
    const view = await writing();
    refuse();
    answers.review = reviewed({ reviewSha256: OTHER_SHA });
    click(view, "Release and post");
    await view.findByText("Nothing was posted");
    expect(view.getByText(REFUNDS_CHANGED)).toBeTruthy();
    expect(view.getByText("Changed since you looked")).toBeTruthy();
    expect(view.getAllByRole("alert")).toHaveLength(1);
  });

  it("repeats a lost request with the same command, and stops once the page shows it", async () => {
    const view = await writing();
    answers.write = lost;
    click(view, "Release and post");
    await view.findByText("The release isn’t confirmed");
    expect(says(view)).toContain("they won’t be posted twice");
    click(view, "Release and post");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(2);
    });
    const [first, second] = sent.mock.calls.map(([body]) => body.commandId);
    expect(second).toBe(first);
    answers.review = reviewed(NOTHING_LEFT);
    answers.list = listed(MADE);
    await refresh();
    await view.findByText("The refunds and disputes are posted");
    expect(view.queryByRole("form")).toBeNull();
  });

  it("offers no release to a person who may only look, and closes the form when the right goes away", async () => {
    const view = await writing();
    answers.review = reviewed({ mayRelease: false });
    await refresh();
    await waitFor(() => {
      expect(view.queryByRole("form")).toBeNull();
    });
    expect(document.activeElement).toBe(
      view.getByRole("heading", { name: /^Step 2 of 2/u }),
    );
    expect(says(view)).toContain(
      "You can’t release refunds and disputes any more. Finance staff and administrators of this organization can.",
    );
  });

  it("says that a month is soft closed before they release", async () => {
    answers.review = reviewed({ periodState: "soft_closed" });
    const view = await writing();
    expect(view.getByLabelText(CHECKED).hasAttribute("required")).toBe(true);
    expect(view.getByRole("form").textContent).toContain(
      "February 2026 is soft closed. You may still release refunds and disputes into it.",
    );
  });
});

describe("AL-1091: a release of refunds in the list", () => {
  it("never shows one sum of refunds and failed refunds", async () => {
    answers.list = listed({
      ...MADE,
      giftCount: 3,
      amount: 8000,
      refundTotals: {
        refunded: { refunds: 2, amount: 5000 },
        returned: { refunds: 1, amount: 3000 },
        disputes: [],
      },
    });

    const view = render(
      <QueryClientProvider client={client}>
        <Releases legalEntityId={ENTITY} />
      </QueryClientProvider>,
    );

    await view.findByText(
      /2 refunds, \$50\.00 out; 1 failed refund, \$30\.00 back/u,
    );
    expect(says(view)).not.toContain("$80.00");
  });

  it("shows its refunds with both dates, and what it left short", async () => {
    answers.list = listed(MADE);

    const view = render(
      <QueryClientProvider client={client}>
        <Releases legalEntityId={ENTITY} />
      </QueryClientProvider>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: "Show release 2" }),
    );
    await view.findByText(/^1 entry, one for each refund or dispute$/u);
    expect(says(view)).toContain("February 2026: 1 refund, $25.00Released");
    expect(says(view)).toContain("In this release: 1 refund, $25.00.");
    expect(says(view)).toContain(
      "Refund of $25.00, from the gift of January 5, 2026: went back January 20, 2026, in the books February 1, 2026",
    );
    expect(says(view)).toContain("This release left a donor restriction short");
    expect(says(view)).toContain(
      "More goes back than is left of the gifts with the same donor restriction in:",
    );
    expect(says(view)).toContain("Water wells: $7.00 short");
    expect(
      view.getByRole("button", {
        name: "Show entry of February 1, 2026, refund of $25.00",
      }),
    ).toBeTruthy();
  });

  it("shows the steps of a dispute it holds, with what each one is", async () => {
    const [first] = DETAIL.refunds;

    if (!first) {
      throw new Error("Expected a refund in the release");
    }

    const made: ReleaseSummary = {
      ...MADE,
      refundTotals: {
        refunded: { refunds: 0, amount: 0 },
        returned: { refunds: 0, amount: 0 },
        disputes: [{ event: "dispute_lost", steps: 1, amount: 2500 }],
      },
    };

    answers.list = listed(made);
    answers.detail = {
      ...DETAIL,
      ...made,
      refunds: [
        {
          ...first,
          event: "dispute_lost",
          dispute: {
            id: "dispute-one",
            step: 2,
            disputed: 2500,
            aboveTheGift: 0,
          },
        },
      ],
    };

    const view = render(
      <QueryClientProvider client={client}>
        <Releases legalEntityId={ENTITY} />
      </QueryClientProvider>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: "Show release 2" }),
    );
    await view.findByText(/^1 entry, one for each refund or dispute$/u);
    expect(says(view)).toContain("In this release: 1 lost dispute, $25.00.");
    expect(says(view)).toContain(
      "Lost dispute of $25.00, from the gift of January 5, 2026: lost January 20, 2026, in the books February 1, 2026",
    );
  });
});
