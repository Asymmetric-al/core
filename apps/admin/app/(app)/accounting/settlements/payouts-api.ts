import {
  payoutAnswerSchema,
  payoutsAnswerSchema,
} from "@asym/api/admin/accounting/payouts-answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import { ACCOUNTING_QUERY_KEY } from "../accounting-api";

import {
  readRefusalError,
  readRoute,
  readRouteAnswer,
} from "@/features/mission-control/route-answer";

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

const missingPayout = z.object({ code: z.literal("payout_not_found") });

export class PayoutNotFoundError extends Error {
  override readonly name = "PayoutNotFoundError";
}

async function readPayout(url: string, signal?: AbortSignal) {
  const response = await ownApiFetch(url, { signal });

  return await readRouteAnswer(
    response,
    payoutAnswerSchema,
    PAYOUT_WORDS,
    (body) => {
      if (response.status === 404 && missingPayout.safeParse(body).success) {
        throw new PayoutNotFoundError(PAYOUT_WORDS.refused);
      }

      return readRefusalError(body);
    },
  );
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

  const answer = await readPayout(
    `${ROUTE}/${encodeURIComponent(payoutId)}?${query}`,
    signal,
  );

  if (answer.state === "blocked") {
    throw new Error(PAYOUT_WORDS.refused);
  }

  if (answer.state === "changed") {
    if (after === null) {
      throw new Error(PAYOUT_WORDS.unread);
    }

    return null;
  }

  return answer.detail;
}
