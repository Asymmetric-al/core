import {
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, vi } from "vitest";
import { z } from "zod";

import { RefundReleases } from "../../../../../apps/admin/app/(app)/accounting/refund-releases";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { REFUNDS_CHANGED } from "../../../../../packages/api/src/admin/accounting/refund-releases-answer";
import type {
  RefundReview,
  ReviewedRefund,
} from "../../../../../packages/api/src/admin/accounting/refund-releases-answer";
import type {
  RecordedLine,
  ReleaseDetail,
  ReleaseSummary,
} from "../../../../../packages/api/src/admin/accounting/releases-answer";
import { ENTITY } from "./accounting-chart-fixture";

configure({ asyncUtilTimeout: 10_000 });

export const ROUTE = "/api/admin/accounting/releases";

export const SHA = "a".repeat(64);

export const OTHER_SHA = "b".repeat(64);

export const CHECKED = "What did you check?";

export const NEXT = "Next: how it will be recorded";

export const START = "Release and post these refunds and disputes";

export const idOf = (place: number) =>
  `11111111-1111-4111-8111-${String(place).padStart(12, "0")}`;

export const refund = (
  place: number,
  amount: number,
  extra: Partial<ReviewedRefund> = {},
): ReviewedRefund => ({
  inTheWay: null,
  refundId: idOf(place),
  event: "refund",
  postedGiftId: `posted-${place}`,
  contributionId: `gift-${place}`,
  giftDate: "2026-01-05",
  giftEntryId: `entry-${place}`,
  amount,
  currency: "usd",
  state: "in",
  reason: null,
  happenedOn: "2026-02-10",
  recordedOn: "2026-02-11",
  accountingDate: "2026-02-10",
  treatment: "own_date",
  treatments: ["own_date"],
  firstOpenMonth: null,
  dispute: null,
  recorded: [
    { accountRole: "contribution_income", fundId: "fund-one", amount },
  ],
  ...extra,
});

export const waiting = (
  place: number,
  reason: ReviewedRefund["reason"],
  extra: Partial<ReviewedRefund> = {},
) =>
  refund(place, 1000, {
    state: "waits",
    reason,
    accountingDate: null,
    treatment: null,
    recorded: [],
    ...extra,
  });

export const line = (
  side: "debit" | "credit",
  amount: number,
  extra: Partial<RecordedLine> = {},
): RecordedLine => ({
  side,
  accountRole: side === "debit" ? "contribution_income" : "processor_clearing",
  account:
    side === "debit"
      ? { accountId: "two", number: "4000", name: "Contributions" }
      : { accountId: "one", number: "1100", name: "Clearing" },
  fundId: "fund-one",
  fundName: "Water wells",
  donorRestriction: side === "debit" ? "with_donor_restrictions" : null,
  purpose: side === "debit" ? "gift" : null,
  amount,
  gifts: [idOf(1)],
  ...extra,
});

export const REVIEW: RefundReview = {
  legalEntityId: ENTITY,
  openingDate: "2026-01-01",
  inTheOpening: 0,
  limit: 100,
  stoppedBy: null,
  nextAfter: null,
  mayRelease: true,
  mayChoose: true,
  months: [{ periodStart: "2026-02-01", state: "open", refunds: 1 }],
  periodStart: "2026-02-01",
  periodState: "open",
  policyVersion: 4,
  correctionVersion: 2,
  mappingVersion: 3,
  blocks: [],
  refunds: [refund(1, 2500), waiting(2, "gift_not_released")],
  recorded: [line("debit", 2500), line("credit", 2500)],
  shortfalls: [],
  reviewSha256: SHA,
};

export const MADE: ReleaseSummary = {
  id: "release-two",
  sequence: 2,
  holds: "refunds",
  periodStart: "2026-02-01",
  currency: "usd",
  giftCount: 1,
  amount: 2500,
  refundTotals: {
    refunded: { refunds: 1, amount: 2500 },
    returned: { refunds: 0, amount: 0 },
    disputes: [],
  },
  costTotals: null,
  payoutTotals: null,
  reason: "All checked.",
  releasedAt: "2026-03-03T10:00:00Z",
  releasedByName: "Ada Finance",
  reviewSha256: SHA,
};

export const DETAIL: ReleaseDetail = {
  ...MADE,
  legalEntityId: ENTITY,
  policyVersion: 4,
  mappingVersion: 3,
  evidenceSha256: OTHER_SHA,
  gifts: [],
  refunds: [
    {
      refundId: idOf(1),
      event: "refund",
      postedGiftId: "posted-1",
      contributionId: "gift-1",
      giftDate: "2026-01-05",
      amount: 2500,
      entryId: "entry-9",
      giftEntryId: "entry-1",
      dates: {
        happenedOn: "2026-01-20",
        recordedOn: "2026-02-11",
        accountingDate: "2026-02-01",
        treatment: "first_open_month",
      },
      dispute: null,
    },
  ],
  costs: [],
  money: [],
  payouts: [],
  shortfalls: [{ fundId: "fund-one", fundName: "Water wells", amount: 700 }],
  recorded: REVIEW.recorded,
};

export const CHOOSING: Partial<RefundReview> = {
  months: [],
  periodStart: null,
  periodState: null,
  refunds: [
    waiting(1, "several_ways", {
      state: "choose",
      treatments: ["first_open_month", "reopen_own_month"],
      firstOpenMonth: "2026-03-01",
    }),
  ],
  recorded: [],
  reviewSha256: null,
};

export const CHOSEN: Partial<RefundReview> = {
  months: [{ periodStart: "2026-03-01", state: "open", refunds: 1 }],
  periodStart: "2026-03-01",
  refunds: [
    refund(1, 2500, {
      accountingDate: "2026-03-01",
      treatment: "first_open_month",
      treatments: ["first_open_month", "reopen_own_month"],
      firstOpenMonth: "2026-03-01",
    }),
  ],
};

export type Answer = () => Promise<Response>;

export const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

export const reviewed = (extra: Partial<RefundReview> = {}) =>
  json({ state: "found", review: { ...REVIEW, ...extra } });

export const listed = (...releases: ReleaseSummary[]) =>
  json({
    state: "found",
    list: { legalEntityId: ENTITY, releases, nextBefore: null },
  });

export const lost: Answer = () =>
  Promise.reject(new TypeError("Failed to fetch"));

export const applied: Answer = json({
  outcome: "applied",
  legalEntityId: ENTITY,
  releaseId: MADE.id,
  sequence: 2,
});

export const NOTHING_LEFT: Partial<RefundReview> = {
  months: [],
  periodStart: null,
  periodState: null,
  refunds: [],
  recorded: [],
  reviewSha256: null,
};

const bodySchema = z.looseObject({});

export type RequestBody = z.infer<typeof bodySchema>;

export type View = ReturnType<typeof render>;

export const says = (view: View) => view.container.textContent;

export const click = (view: View, name: string | RegExp) =>
  fireEvent.click(view.getByRole("button", { name }));

export const itemsOf = (view: View) =>
  within(
    view.getByRole("list", { name: "Refunds and disputes not released yet" }),
  ).getAllByRole("listitem");

export async function pick(view: View, label: string, name: string) {
  fireEvent.click(view.getByRole("combobox", { name: label }));
  const option = await view.findByRole("option", { name });
  fireEvent.pointerDown(option);
  fireEvent.click(option);
}

export const choose = async (view: View, name: string) =>
  await pick(view, "Where does it go in your books?", name);

export async function toStepTwo(view: View) {
  fireEvent.click(await view.findByRole("button", { name: NEXT }));
  const heading = await view.findByRole("heading", { name: /^Step 2 of 2/u });
  await waitFor(() => expect(document.activeElement).toBe(heading));
}

export function createRefundReleasesHarness() {
  const answers = {
    review: reviewed(),
    list: listed(),
    write: applied,
    detail: DETAIL,
  };

  const asked = vi.fn<(body: RequestBody) => void>();

  const sent = vi.fn<(body: RequestBody) => void>();

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  vi.stubGlobal("fetch", (address: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = bodySchema.parse(JSON.parse(z.string().parse(init.body)));

      if (address === `${ROUTE}/refunds/review`) {
        asked(body);

        return answers.review();
      }

      if (address !== `${ROUTE}/refunds`) {
        throw new Error(`Nothing is sent to ${address}`);
      }

      sent(body);

      return answers.write();
    }

    if (address.startsWith(`${ROUTE}/release?`)) {
      return json({ state: "found", release: answers.detail })();
    }

    return address.startsWith(`${ROUTE}/review`)
      ? json({ state: "nothing_posted", openingDate: "2026-01-01" })()
      : answers.list();
  });

  const mount = () =>
    render(
      <QueryClientProvider client={client}>
        <RefundReleases legalEntityId={ENTITY} />
      </QueryClientProvider>,
    );

  async function show() {
    const view = mount();
    await view.findByRole("heading", { name: /^Step 1 of 2/u });

    return view;
  }

  const refresh = async () => await client.refetchQueries();

  async function writing(reason = "All checked.") {
    const view = await show();
    await toStepTwo(view);
    click(view, START);
    fireEvent.change(view.getByLabelText(CHECKED), {
      target: { value: reason },
    });

    return view;
  }

  const refuse = () => {
    answers.write = json(
      { code: "stale", error: REFUNDS_CHANGED },
      { status: 409 },
    );
  };

  const end = () => {
    cleanup();
    client.clear();
    vi.unstubAllGlobals();
  };

  return {
    answers,
    asked,
    sent,
    client,
    mount,
    show,
    refresh,
    writing,
    refuse,
    end,
  };
}

export type RefundReleasesHarness = ReturnType<
  typeof createRefundReleasesHarness
>;
