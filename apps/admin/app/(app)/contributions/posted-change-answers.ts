import {
  POSTED_CHANGE_ACTIONS,
  type PostedChangesView,
} from "@asym/api/admin/contribution-operations/types";
import { z } from "zod";

export const postedChangeAnswer = z.object({
  id: z.guid(),
  status: z.enum(["pending", "approved", "refused"]),
});

export const postedChangesAnswer = z.object({
  giftId: z.guid(),
  currency: z.string().regex(/^[a-z]{3}$/i),
  imported: z.boolean(),
  funds: z.array(z.object({ id: z.guid(), name: z.string() })),
  canRequest: z.boolean(),
  canRefund: z.boolean(),
  requests: z.array(
    postedChangeAnswer.extend({
      action: z.enum(POSTED_CHANGE_ACTIONS),
      proposal: z.object({
        amountCents: z.number().int().positive().optional(),
        fundId: z.string().optional(),
        designation: z.string().optional(),
        anonymous: z.boolean().optional(),
      }),
      reason: z.string(),
      decisionReason: z.string().nullable(),
      canDecide: z.boolean(),
    }),
  ),
}) satisfies z.ZodType<PostedChangesView>;
