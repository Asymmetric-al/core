import { z } from "zod";

import {
  fundMappingSchema,
  mappingActivatedSchema,
  mappingRefusalSchema,
} from "./mapping-answer";
import type { MappingChange } from "./mapping-answer";

const missionaryRow = z
  .object({
    id: z.string(),
    name: z.string(),
    fund_id: z.string().nullable(),
    needs: z.string().nullable(),
    waiting: z.array(
      z.object({ currency: z.string(), gifts: z.number(), amount: z.number() }),
    ),
  })
  .transform(({ fund_id: fundId, ...row }) => ({ ...row, fundId }));

const fundRow = z
  .object({
    id: z.string(),
    name: z.string(),
    restriction_class: z.string(),
    is_active: z.boolean(),
  })
  .transform((row) => ({
    id: row.id,
    name: row.name,
    restrictionClass: row.restriction_class,
    isActive: row.is_active,
  }));

const versionRow = z
  .object({
    version: z.number(),
    reason: z.string().nullable(),
    effective_from: z.string(),
    activated_by_name: z.string().nullable(),
  })
  .transform((row) => ({
    version: row.version,
    reason: row.reason,
    effectiveFrom: row.effective_from,
    activatedByName: row.activated_by_name,
  }));

export const fundMappingRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    books: z.string(),
    opening_date: z.string(),
    policy_confirmed: z.boolean(),
    version: z.number(),
    missionaries: z.array(missionaryRow),
    funds: z.array(fundRow),
    versions: z.array(versionRow),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    books: row.books,
    openingDate: row.opening_date,
    policyConfirmed: row.policy_confirmed,
    version: row.version,
    missionaries: row.missionaries,
    funds: row.funds,
    versions: row.versions,
  }))
  .pipe(fundMappingSchema);

export const mappingNotNeededRow = z.object({
  outcome: z.literal("not_needed"),
});

export const mappingActivatedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    version: z.number(),
    effective_from: z.string(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    version: row.version,
    effectiveFrom: row.effective_from,
  }))
  .pipe(mappingActivatedSchema);

export const mappingStaleRow = z.object({ outcome: z.literal("stale") });

export const mappingRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: mappingRefusalSchema,
});

export const mappingChangesArgument = (changes: MappingChange[]) =>
  changes.map(({ missionaryId, fundId }) => ({
    missionary_id: missionaryId,
    fund_id: fundId,
  }));
