import { z } from "zod";

import { missingRow } from "../support-assignment-rows";
import {
  integrityBlockSchema,
  integrityCasesAnswerSchema,
  integrityCauseSchema,
  integrityRepairedSchema,
} from "./answer";

const caseRow = z
  .object({
    id: z.string(),
    version: z.number(),
    state: z.string(),
    cause: integrityCauseSchema.catch("unknown"),
    codes: z.array(z.string()),
    repairable: z.boolean(),
    automatic: z.boolean(),
    first_day: z.string().nullable(),
    recurrence: z.number(),
    legal_entity_id: z.string(),
    currency: z.string(),
    opened_at: z.string(),
    changed_at: z.string(),
    repaired_by: z.string().nullable(),
    gift: z
      .object({
        gift_id: z.string(),
        contribution_id: z.string().nullable(),
        given_on: z.string(),
      })
      .nullable(),
    cycle: z
      .object({
        number: z.number(),
        starts_on: z.string(),
        through: z.string(),
      })
      .nullable(),
    accounts: z
      .object({ count: z.number(), labels: z.array(z.string()) })
      .nullable(),
  })
  .transform((row) => ({
    id: row.id,
    version: row.version,
    state: row.state,
    cause: row.cause,
    codes: row.codes,
    repairable: row.repairable,
    automatic: row.automatic,
    firstDay: row.first_day,
    recurrence: row.recurrence,
    legalEntityId: row.legal_entity_id,
    currency: row.currency,
    openedAt: row.opened_at,
    changedAt: row.changed_at,
    repairedBy: row.repaired_by,
    gift: row.gift && {
      giftId: row.gift.gift_id,
      contributionId: row.gift.contribution_id,
      givenOn: row.gift.given_on,
    },
    cycle: row.cycle && {
      number: row.cycle.number,
      startsOn: row.cycle.starts_on,
      through: row.cycle.through,
    },
    accounts: row.accounts,
  }));

export const integrityCasesRow = z
  .object({
    outcome: z.literal("found"),
    scopes: z.array(
      z.object({
        legal_entity_id: z.string(),
        legal_entity_name: z.string(),
        currency: z.string(),
        state: z.string(),
        checked_at: z.string().nullable(),
        open: z.number(),
        more: z.number(),
      }),
    ),
    cases: z.array(caseRow),
    has_more: z.boolean(),
  })
  .transform((row) => ({
    scopes: row.scopes.map((scope) => ({
      legalEntityId: scope.legal_entity_id,
      legalEntityName: scope.legal_entity_name,
      currency: scope.currency,
      state: scope.state,
      checkedAt: scope.checked_at,
      open: scope.open,
      more: scope.more,
    })),
    cases: row.cases,
    hasMore: row.has_more,
  }))
  .pipe(integrityCasesAnswerSchema);

export const integrityRepairRow = z.union([
  integrityRepairedSchema,
  z.object({
    outcome: z.literal("blocked"),
    reason: integrityBlockSchema.catch("unknown"),
    code: z.string().optional(),
  }),
  missingRow,
  z.object({ outcome: z.enum(["stale", "semantic_conflict"]) }),
]);
