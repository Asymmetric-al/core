import { z } from "zod";

import {
  supportAssignmentBlockSchema,
  supportAssignmentConflictSchema,
  supportAssignmentCreatedSchema,
  supportAssignmentsAnswerSchema,
} from "./answer";

export const supportAssignmentsRow = z
  .object({
    outcome: z.literal("found"),
    legal_entities: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        currency: z.string(),
        confirmed_currency: z
          .object({
            version: z.number(),
            currency: z.string(),
            confirmed_at: z.string(),
          })
          .nullable(),
      }),
    ),
    support_assignments: z.array(
      z.object({
        support_assignment_id: z.string(),
        label: z.string(),
        legal_entity_id: z.string(),
        legal_entity_name: z.string(),
        field_accounts: z.array(
          z.object({ field_account_id: z.string(), currency: z.string() }),
        ),
        created_at: z.string(),
      }),
    ),
    has_more: z.boolean(),
    observed_at: z.string(),
  })
  .transform((row) => ({
    legalEntities: row.legal_entities.map((entity) => ({
      id: entity.id,
      name: entity.name,
      currency: entity.currency,
      confirmedCurrency: entity.confirmed_currency && {
        version: entity.confirmed_currency.version,
        currency: entity.confirmed_currency.currency,
        confirmedAt: entity.confirmed_currency.confirmed_at,
      },
    })),
    supportAssignments: row.support_assignments.map((entry) => ({
      supportAssignmentId: entry.support_assignment_id,
      label: entry.label,
      legalEntity: {
        id: entry.legal_entity_id,
        name: entry.legal_entity_name,
      },
      fieldAccounts: entry.field_accounts.map((account) => ({
        fieldAccountId: account.field_account_id,
        currency: account.currency,
      })),
      createdAt: entry.created_at,
    })),
    hasMore: row.has_more,
    observedAt: row.observed_at,
  }))
  .pipe(supportAssignmentsAnswerSchema);

const createdRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    support_assignment_id: z.string(),
    field_account_id: z.string(),
    currency: z.string(),
    currency_version: z.number(),
    created_at: z.string(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    supportAssignmentId: row.support_assignment_id,
    fieldAccountId: row.field_account_id,
    currency: row.currency,
    currencyVersion: row.currency_version,
    createdAt: row.created_at,
  }))
  .pipe(supportAssignmentCreatedSchema);

export const missingRow = z
  .object({ outcome: z.literal("not_found") })
  .transform(() => ({ outcome: "not_permitted_or_not_found" as const }));

export const creationRow = z.union([
  createdRow,
  missingRow,
  z.object({ outcome: z.literal("invalid") }),
  z
    .object({ outcome: z.literal("stale"), currency_version: z.number() })
    .transform((row) => ({
      outcome: row.outcome,
      currentCurrencyVersion: row.currency_version,
    })),
  z.object({
    outcome: z.literal("semantic_conflict"),
    reason: supportAssignmentConflictSchema,
  }),
  z.object({
    outcome: z.literal("blocked"),
    reason: supportAssignmentBlockSchema,
  }),
]);
