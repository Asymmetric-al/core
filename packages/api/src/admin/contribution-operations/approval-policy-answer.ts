import { z } from "zod";

export const APPROVAL_OWNERSHIP_MODES = [
  "one_approver",
  "separation_of_duties",
  "no_approval_required",
] as const;

export const MAX_SECOND_APPROVER_AMOUNT_CENTS = 999_999_999_999_999;

export const secondApproverAmountSchema = z
  .number()
  .int()
  .positive()
  .max(MAX_SECOND_APPROVER_AMOUNT_CENTS)
  .nullable();

export const savedApprovalPolicySchema = z.object({
  ownershipMode: z.enum(APPROVAL_OWNERSHIP_MODES),
  stronger: z.array(z.string()),
  suppressed: z.array(z.string()),
  secondApproverAmountCents: secondApproverAmountSchema,
});

export const approvalPolicySettingsSchema = savedApprovalPolicySchema.extend({
  source: z.enum(["default", "not_chosen", "chosen"]),
  approvers: z.number().int().nonnegative(),
  waiting: z.number().int().nonnegative(),
  revision: z.string(),
});

export type ApprovalPolicySettings = z.infer<
  typeof approvalPolicySettingsSchema
>;

export const postedApprovalFactsSchema = savedApprovalPolicySchema.extend({
  giftCents: z.number().int().nonnegative(),
  refundedCents: z.number().int().nonnegative(),
  canChange: z.boolean(),
});

export type PostedApprovalFacts = z.infer<typeof postedApprovalFactsSchema>;
