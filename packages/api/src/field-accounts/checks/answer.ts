import { z } from "zod";

import { currencyCode } from "../expenses/claim-answer";

export const integrityCauseSchema = z.enum([
  "gift_not_counted",
  "occurrence_differs",
  "close_differs",
  "opening_differs",
  "balance_differs",
  "occurrence_kind_unknown",
  "policy_missing",
  "entries_changed",
  "figures_differ",
  "unknown",
]);

export type IntegrityCause = z.infer<typeof integrityCauseSchema>;

export const integrityListSchema = z.enum(["open", "cleared"]);

export type IntegrityList = z.infer<typeof integrityListSchema>;

const count = z.int().nonnegative();

const scopeSchema = z.object({
  legalEntityId: z.guid(),
  legalEntityName: z.string(),
  currency: currencyCode,
  state: z.enum(["waiting", "checked", "failed", "late"]),
  checkedAt: z.string().nullable(),
  open: count,
  more: count,
});

export type IntegrityScope = z.infer<typeof scopeSchema>;

const caseSchema = z.object({
  id: z.guid(),
  version: z.int().positive(),
  state: z.enum(["open", "repaired", "cleared"]),
  cause: integrityCauseSchema,
  codes: z.array(z.string()).min(1),
  repairable: z.boolean(),
  automatic: z.boolean(),
  firstDay: z.iso.date().nullable(),
  recurrence: z.int().positive(),
  legalEntityId: z.guid(),
  currency: currencyCode,
  openedAt: z.string(),
  changedAt: z.string(),
  repairedBy: z.enum(["asym", "staff"]).nullable(),
  gift: z
    .object({
      giftId: z.guid(),
      contributionId: z.guid().nullable(),
      givenOn: z.iso.date(),
    })
    .nullable(),
  cycle: z
    .object({
      number: z.int().positive(),
      startsOn: z.iso.date(),
      through: z.iso.date(),
    })
    .nullable(),
  accounts: z
    .object({ count: z.int().positive(), labels: z.array(z.string()).max(5) })
    .nullable(),
});

export type IntegrityCase = z.infer<typeof caseSchema>;

export const integrityCasesAnswerSchema = z.object({
  scopes: z.array(scopeSchema),
  cases: z.array(caseSchema),
  hasMore: z.boolean(),
});

export type IntegrityCasesAnswer = z.infer<typeof integrityCasesAnswerSchema>;

export const integrityBlockSchema = z.enum([
  "other_cause",
  "repaired",
  "cleared",
  "opening_differs",
  "gift_busy",
  "gift_counted",
  "no_link",
  "no_account_in_currency",
  "needs_opening",
  "link_busy",
  "start_busy",
  "error",
  "unknown",
]);

export type IntegrityBlock = z.infer<typeof integrityBlockSchema>;

export const integrityRepairedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  version: z.int().positive(),
});

export type IntegrityRepaired = z.infer<typeof integrityRepairedSchema>;
