import { z } from "zod";

export const SUPPORT_RESOURCE_NAMES = [
  "approval-settings",
  "funds",
  "giving-source-codes",
  "legal-entities",
  "posted-gifts",
  "receipt-deliveries",
  "receipt-settings",
] as const;

export type SupportResource = (typeof SUPPORT_RESOURCE_NAMES)[number];

export const supportVisitStateSchema = z.enum([
  "open",
  "ended",
  "expired",
  "withdrawn",
]);

export const supportVisitSchema = z.object({
  grantId: z.guid(),
  operatorName: z.string().nullable(),
  reason: z.string().min(1),
  state: supportVisitStateSchema,
  openedAt: z.string().min(1),
  expiresAt: z.string().min(1),
  endedAt: z.string().min(1).nullable(),
});

export type SupportVisit = z.infer<typeof supportVisitSchema>;

export const tenantSupportAccessSchema = z.object({
  scope: z.array(z.enum(SUPPORT_RESOURCE_NAMES)),
  visits: z.array(supportVisitSchema),
});

export const supportEndOutcomeSchema = z.enum(["ended", "already_over"]);

export const supportAccessEndedSchema = z.object({
  grantId: z.guid(),
  outcome: supportEndOutcomeSchema,
  endedAt: z.string().min(1),
});
