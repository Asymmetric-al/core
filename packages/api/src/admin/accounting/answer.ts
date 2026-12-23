import { z } from "zod";

export const ACCOUNTING_AUTHORITIES = [
  { authority: "source_records", status: "not_available" },
  { authority: "payment_processor", status: "not_available" },
  { authority: "bank", status: "not_set_up" },
  { authority: "asym_release", status: "not_available" },
  { authority: "books", status: "not_set_up" },
] as const;

const accountingAuthoritySchema = z.object({
  authority: z.enum([
    "source_records",
    "payment_processor",
    "bank",
    "asym_release",
    "books",
  ]),
  status: z.enum(["not_available", "not_set_up"]),
});

export type AccountingAuthority = z.infer<typeof accountingAuthoritySchema>;

export const accountingSourceSchema = z.object({
  source: z.enum([
    "posted_contributions",
    "credit_adjustments",
    "deposit_groups",
    "expense_handoffs",
  ]),
  status: z.enum([
    "ready",
    "partly_ready",
    "not_recorded",
    "disabled",
    "contract_unsupported",
    "entity_not_attributed",
    "evidence_stale",
  ]),
});

export type AccountingSource = z.infer<typeof accountingSourceSchema>;

const readyForAccountingSchema = z.object({
  view: z.literal("ready_for_accounting"),
  legalEntity: z.object({ id: z.string(), name: z.string() }),
  setup: z.object({
    status: z.enum(["not_started", "started"]),
    revision: z.number().int().nonnegative(),
    startedAt: z.string().nullable(),
  }),
  freshness: z.object({
    observedAt: z.string(),
    basis: z.literal("projection"),
  }),
  authorities: z.array(accountingAuthoritySchema),
  sources: z.array(accountingSourceSchema),
});

export type ReadyForAccounting = z.infer<typeof readyForAccountingSchema>;

export const accountingBlockSchema = z.enum([
  "legal_entity_missing",
  "multi_entity_not_ready",
]);

export type AccountingBlock = z.infer<typeof accountingBlockSchema>;

export const accountingDoorwayAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), doorway: readyForAccountingSchema }),
  z.object({ state: z.literal("blocked"), reason: accountingBlockSchema }),
]);

export type AccountingDoorwayAnswer = z.infer<
  typeof accountingDoorwayAnswerSchema
>;

export const accountingSetupStartedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  revision: z.number().int().positive(),
  startedAt: z.string(),
});

export type AccountingSetupStarted = z.infer<
  typeof accountingSetupStartedSchema
>;
