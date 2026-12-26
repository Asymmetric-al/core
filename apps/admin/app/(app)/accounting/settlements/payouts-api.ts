import {
  payoutAnswerSchema,
  payoutsAnswerSchema,
} from "@asym/api/admin/accounting/payouts-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "../accounting-api";

import { readRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/payouts";

export const PAYOUTS_QUERY_KEY = [...ACCOUNTING_QUERY_KEY, "payouts"] as const;

export interface PayoutsPlace {
  beforeCreatedAt: string;
  beforePayoutId: string;
}

const LIST_WORDS = {
  refused: "Your payouts couldn’t be read.",
  unread: "Your payouts couldn’t be read.",
};

const PAYOUT_WORDS = {
  refused: "This payout couldn’t be read.",
  unread: "This payout couldn’t be read.",
};

export class PayoutChangedError extends Error {
  override name = "PayoutChangedError";
}

export async function loadPayouts(
  legalEntityId: string,
  before: PayoutsPlace | null,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ legalEntityId, ...before });

  const answer = await readRoute(
    () => ownApiFetch(`${ROUTE}?${query}`, { signal }),
    payoutsAnswerSchema,
    LIST_WORDS,
  );

  if (answer.state === "blocked") {
    throw new Error(LIST_WORDS.refused);
  }

  return answer.payouts;
}

export async function loadPayout(
  legalEntityId: string,
  payoutId: string,
  after: string | null,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ legalEntityId });

  if (after !== null) {
    query.set("after", after);
  }

  const answer = await readRoute(
    () =>
      ownApiFetch(`${ROUTE}/${encodeURIComponent(payoutId)}?${query}`, {
        signal,
      }),
    payoutAnswerSchema,
    PAYOUT_WORDS,
  );

  if (answer.state === "blocked") {
    throw new Error(PAYOUT_WORDS.refused);
  }

  if (answer.state === "changed") {
    throw new PayoutChangedError(PAYOUT_WORDS.unread);
  }

  return answer.detail;
}
