import { z } from "zod";

import {
  supportAccessBlockSchema,
  supportAssociationEndReasonSchema,
  supportPeopleAnswerSchema,
  supportPersonConflictSchema,
  supportPersonSavedSchema,
} from "./answer";
import { ownSupportAccountsSchema } from "./own-answer";
import { missingRow } from "./support-assignment-rows";

export const supportPeopleRow = z
  .object({
    outcome: z.literal("found"),
    people: z.array(
      z.object({
        subject_id: z.string(),
        worker_id: z.string().nullable(),
        name: z.string(),
        associations: z.array(
          z.object({
            participant_id: z.string(),
            starts_at: z.string(),
            ends_at: z.string().nullable(),
            reason: supportAssociationEndReasonSchema.nullable(),
          }),
        ),
        access: z.array(
          z.object({
            membership_id: z.string(),
            grant_version: z.guid(),
            granted_at: z.string(),
          }),
        ),
      }),
    ),
    has_more: z.boolean(),
    observed_at: z.string(),
  })
  .transform((row) => ({
    people: row.people.map((person) => ({
      personId: person.subject_id,
      workerId: person.worker_id,
      name: person.name,
      associations: person.associations.map((association) => ({
        participantId: association.participant_id,
        startsAt: association.starts_at,
        endsAt: association.ends_at,
        reason: association.reason,
      })),
      access: person.access.map((grant) => ({
        membershipId: grant.membership_id,
        grantVersion: grant.grant_version,
        grantedAt: grant.granted_at,
      })),
    })),
    hasMore: row.has_more,
    observedAt: row.observed_at,
  }))
  .pipe(supportPeopleAnswerSchema);

const savedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    association: supportPersonSavedSchema.shape.association,
    access: supportPersonSavedSchema.shape.access,
    access_problem: supportAccessBlockSchema.nullable(),
  })
  .transform(({ access_problem: accessProblem, ...row }) => ({
    ...row,
    accessProblem,
  }))
  .pipe(supportPersonSavedSchema);

export const supportPersonRow = z.union([
  savedRow,
  missingRow,
  z.object({ outcome: z.literal("invalid") }),
  z.object({
    outcome: z.literal("semantic_conflict"),
    reason: supportPersonConflictSchema,
  }),
  z.object({
    outcome: z.literal("blocked"),
    reason: supportAccessBlockSchema,
  }),
]);

const singleAccountRow = z
  .object({
    outcome: z.literal("found"),
    accounts: z.array(
      z.object({
        field_account_id: z.string(),
        legal_entity_name: z.string(),
        currency: z.string(),
        status: z.literal("not_started"),
      }),
    ),
    observed_at: z.string(),
  })
  .transform((row) => ({
    state: row.outcome,
    accounts: row.accounts.map((entry) => ({
      fieldAccountId: entry.field_account_id,
      legalEntityName: entry.legal_entity_name,
      currency: entry.currency,
      status: entry.status,
    })),
    observedAt: row.observed_at,
  }))
  .pipe(ownSupportAccountsSchema);

export const ownSupportAccountsRow = z.union([
  singleAccountRow,
  z
    .object({ outcome: z.literal("multiple") })
    .transform(({ outcome }) => ({ state: outcome })),
]);
