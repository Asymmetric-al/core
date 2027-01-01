import { z } from "zod";

import {
  accountingConnectionSchema,
  connectionConfirmedSchema,
  connectionRefusalSchema,
} from "./connection-answer";

export const signInColumns = { provider: z.string(), environment: z.string() };

export const companyColumns = {
  company_name: z.string(),
  company_id_ending: z.string(),
  country: z.string().nullable(),
  currency: z.string().nullable(),
};

export const companyOf = (
  row: z.infer<z.ZodObject<typeof companyColumns>>,
) => ({
  companyName: row.company_name,
  companyIdEnding: row.company_id_ending,
  country: row.country,
  currency: row.currency,
});

export const signInOf = (row: z.infer<z.ZodObject<typeof signInColumns>>) => ({
  provider: row.provider,
  environment: row.environment,
});

export const accountingConnectionRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    legal_entity_name: z.string(),
    can_connect: z.boolean(),
    connection: z
      .object({
        ...signInColumns,
        ...companyColumns,
        id: z.string(),
        attempt_id: z.string(),
        connected_at: z.string(),
        connected_by_name: z.string().nullable(),
      })
      .transform((row) => ({
        ...signInOf(row),
        ...companyOf(row),
        id: row.id,
        attemptId: row.attempt_id,
        connectedAt: row.connected_at,
        connectedByName: row.connected_by_name,
      }))
      .nullable(),
    candidate: z
      .object({
        ...signInColumns,
        ...companyColumns,
        attempt_id: z.string(),
        expires_at: z.string(),
        replaces_sequence: z.int().nullish(),
      })
      .transform((row) => ({
        ...signInOf(row),
        ...companyOf(row),
        attemptId: row.attempt_id,
        expiresAt: row.expires_at,
        ...(row.replaces_sequence !== undefined && {
          replacesSequence: row.replaces_sequence,
        }),
      }))
      .nullable(),
    choice: z
      .object({
        ...signInColumns,
        attempt_id: z.string(),
        expires_at: z.string(),
        replaces_sequence: z.int().nullish(),
        companies: z.array(
          z
            .object({ ...companyColumns, candidate_id: z.string() })
            .transform((row) => ({
              ...companyOf(row),
              candidateId: row.candidate_id,
            })),
        ),
      })
      .transform((row) => ({
        ...signInOf(row),
        attemptId: row.attempt_id,
        expiresAt: row.expires_at,
        ...(row.replaces_sequence !== undefined && {
          replacesSequence: row.replaces_sequence,
        }),
        companies: row.companies,
      }))
      .nullable(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    legalEntityName: row.legal_entity_name,
    canConnect: row.can_connect,
    connection: row.connection,
    candidate: row.candidate,
    choice: row.choice,
  }))
  .pipe(accountingConnectionSchema.omit({ providers: true }));

export const connectionStepRow = z.object({
  outcome: z.literal("applied"),
  attempt_id: z.string(),
});

export const connectionConsumedRow = connectionStepRow.extend({
  grant_id: z.string(),
});

export const connectionPlacedRow = connectionConsumedRow.extend({
  generation: z.int().positive(),
});

export const connectionConfirmedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    connection_id: z.string(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    connectionId: row.connection_id,
  }))
  .pipe(connectionConfirmedSchema);

export const connectionRefusedRow = z.union([
  z
    .object({
      outcome: z.literal("destination_conflict"),
      reason: z.enum([
        "books_exist",
        "books_in_preparation",
        "books_changed",
        "change_scheduled",
        "native_books_current",
        "same_company",
        "company_used_before",
        "company_not_available",
        "login_not_available",
        "connected_company_unreached",
      ]),
      legal_entity_name: z.string().nullish(),
    })
    .transform(({ outcome, reason, legal_entity_name: legalEntityName }) =>
      reason === "connected_company_unreached" && legalEntityName
        ? { reason, legalEntityName }
        : { reason: reason === "company_not_available" ? outcome : reason },
    ),
  z
    .object({
      outcome: z.literal("refused"),
      reason: connectionRefusalSchema.extract([
        "first_day_not_offered",
        "reason_missing",
        "reason_too_long",
      ]),
    })
    .transform(({ reason }) => ({ reason })),
  z
    .object({
      outcome: connectionRefusalSchema.extract([
        "not_available",
        "replay",
        "expired",
        "wrong_session",
        "wrong_scope",
        "replaced",
      ]),
    })
    .transform(({ outcome }) => ({ reason: outcome })),
]);
