import { z } from "zod";

import {
  accountingConnectionSchema,
  connectionConfirmedSchema,
  connectionRefusalSchema,
} from "./connection-answer";

const companyColumns = {
  provider: z.string(),
  environment: z.string(),
  company_name: z.string(),
  company_id_ending: z.string(),
  country: z.string().nullable(),
  currency: z.string().nullable(),
};

const companyOf = (row: z.infer<z.ZodObject<typeof companyColumns>>) => ({
  provider: row.provider,
  environment: row.environment,
  companyName: row.company_name,
  companyIdEnding: row.company_id_ending,
  country: row.country,
  currency: row.currency,
});

export const accountingConnectionRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    legal_entity_name: z.string(),
    can_connect: z.boolean(),
    connection: z
      .object({
        ...companyColumns,
        id: z.string(),
        attempt_id: z.string(),
        connected_at: z.string(),
        connected_by_name: z.string().nullable(),
      })
      .transform((row) => ({
        ...companyOf(row),
        id: row.id,
        attemptId: row.attempt_id,
        connectedAt: row.connected_at,
        connectedByName: row.connected_by_name,
      }))
      .nullable(),
    candidate: z
      .object({
        ...companyColumns,
        attempt_id: z.string(),
        expires_at: z.string(),
      })
      .transform((row) => ({
        ...companyOf(row),
        attemptId: row.attempt_id,
        expiresAt: row.expires_at,
      }))
      .nullable(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    legalEntityName: row.legal_entity_name,
    canConnect: row.can_connect,
    connection: row.connection,
    candidate: row.candidate,
  }))
  .pipe(accountingConnectionSchema);

export const connectionStepRow = z.object({
  outcome: z.literal("applied"),
  attempt_id: z.string(),
});

export const connectionConsumedRow = connectionStepRow.extend({
  grant_id: z.string(),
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
        "company_not_available",
      ]),
    })
    .transform(({ outcome, reason }) =>
      reason === "company_not_available" ? outcome : reason,
    ),
  z
    .object({
      outcome: connectionRefusalSchema.extract([
        "not_available",
        "replay",
        "expired",
        "wrong_session",
        "wrong_scope",
      ]),
    })
    .transform(({ outcome }) => outcome),
]);
