import { z } from "zod";

import { ApiHttpError } from "../../shared/api-http-error";

import type { ContributionDetailInput } from "./detail-read-model";
import type { RequestSessionClient } from "../../shared/request-session-client";

const giftCommitmentAnswerSchema = z.object({
  linked: z.boolean(),
  commitment: z
    .object({
      group_id: z.uuid(),
      status: z.string(),
      cadence: z.literal("monthly"),
      amount_cents: z.int().nonnegative(),
      currency: z.string().regex(/^[a-z]{3}$/),
      labels: z.array(z.string()),
      next_date: z.iso.date().nullable(),
      gift_count: z.int().nonnegative(),
      last_gift_date: z.iso.date().nullable(),
    })
    .nullable(),
});

const FUNCTION_NOT_FOUND = "PGRST202";

export type GiftCommitment = {
  linked: boolean;
  agreement: NonNullable<ContributionDetailInput["recurringAgreement"]> | null;
};

export async function loadGiftCommitment(
  sessionClient: Pick<RequestSessionClient, "rpc">,
  contributionId: string,
): Promise<GiftCommitment | null> {
  const { data, error } = await sessionClient.rpc("staff_gift_commitment", {
    p_donation_id: contributionId,
  });

  if (error?.code === FUNCTION_NOT_FOUND) {
    return null;
  }

  if (error) {
    throw new Error(error.message);
  }

  const answer = giftCommitmentAnswerSchema.safeParse(data);

  if (!answer.success) {
    throw new ApiHttpError(500, "Invalid monthly commitment answer.");
  }

  const { linked, commitment } = answer.data;

  return {
    linked,
    agreement: commitment && {
      id: commitment.group_id,
      status: commitment.status,
      frequency: commitment.cadence,
      amountCents: commitment.amount_cents,
      currencyCode: commitment.currency.toUpperCase(),
      fundId: null,
      fundName: commitment.labels.join(", ") || null,
      missionaryId: null,
      missionaryName: null,
      nextExpectedGiftAt: commitment.next_date,
      stripeSubscriptionId: null,
      linkedGiftCount: commitment.gift_count,
      lastLinkedGiftAt: commitment.last_gift_date,
    },
  };
}
