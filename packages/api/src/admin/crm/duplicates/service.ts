import {
  duplicateAddressSchema,
  duplicateConfidenceSchema,
  duplicateOriginSchema,
  duplicatePairDetailSchema,
  duplicatePairsPageSchema,
  partyKindSchema,
  partyLifecycleSchema,
  partyOrgTypeSchema,
} from "@asym/database/types";
import type {
  DuplicateAddress,
  DuplicatePairDetail,
  DuplicatePairSummary,
  DuplicatePairsPage,
} from "@asym/database/types";
import { z } from "zod";
import { ApiHttpError } from "../../../shared/api-http-error";
import type { RequestSessionClient } from "../../../shared/request-session-client";
import { encodeDuplicateCursor } from "./query";
import type { DuplicatePairsQuery } from "./query";
import { translateDuplicateSignals } from "./signals";

export const DUPLICATE_PAIR_NOT_FOUND_MESSAGE =
  "Possible duplicate pair not found.";

const uuidSchema = z.guid();

const nullableString = z.string().nullable();

const coercedAddressPart = z
  .union([z.string(), z.null(), z.undefined()])
  .catch(null)
  .transform((value) => {
    if (!value) {
      return null;
    }

    const trimmed = value.trim();

    return trimmed.length > 0 ? trimmed : null;
  });

const rawAddressSchema = z
  .looseObject({
    street: coercedAddressPart,
    street2: coercedAddressPart,
    city: coercedAddressPart,
    state: coercedAddressPart,
    zip: coercedAddressPart,
    country: coercedAddressPart,
  })
  .nullable();

const rawGivingSchema = z
  .object({
    totals_by_currency: z.array(
      z.object({
        currency: nullableString,
        lifetime_cents: z.number().int(),
      }),
    ),
    last_gift_on: nullableString,
  })
  .nullable();

const rawHouseholdSchema = z
  .object({
    party_id: z.string(),
    name: z.string(),
  })
  .nullable();

const rawSideSchema = z.object({
  donor_id: z.string(),
  party_id: z.string(),
  display_name: z.string(),
  party_kind: partyKindSchema,
  kind_unknown: z.boolean(),
  org_type: partyOrgTypeSchema.nullable(),
  lifecycle_status: partyLifecycleSchema,
  email: nullableString,
  phone: nullableString,
  mobile: nullableString,
  work_phone: nullableString,
  address: rawAddressSchema,
  website: nullableString,
  household: rawHouseholdSchema,
  current_relationships_count: z.number().int().nonnegative(),
  current_relationships_more: z.boolean(),
  has_login: z.boolean(),
  origin: duplicateOriginSchema,
  created_at: z.string(),
  updated_at: z.string(),
  giving: rawGivingSchema,
});

const rawPairSchema = z.object({
  pair_id: z.string(),
  confidence: duplicateConfidenceSchema,
  confidence_rank: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  signals: z.json(),
  found_at: z.string(),
});

const rawListRowSchema = rawPairSchema.extend({
  left_donor_id: z.string(),
  left_party_id: z.string(),
  left_display_name: z.string(),
  left_party_kind: partyKindSchema,
  left_org_type: partyOrgTypeSchema.nullable(),
  right_donor_id: z.string(),
  right_party_id: z.string(),
  right_display_name: z.string(),
  right_party_kind: partyKindSchema,
  right_org_type: partyOrgTypeSchema.nullable(),
});

const rawListSchema = z.array(rawListRowSchema);

const rawPairDetailSchema = rawPairSchema.extend({
  can_read_giving: z.boolean(),
  left: rawSideSchema,
  right: rawSideSchema,
});

function databaseAnswer<T>(result: z.ZodSafeParseResult<T>): T {
  if (!result.success) {
    throw new ApiHttpError(500, "Internal error");
  }

  return result.data;
}

function mapAddress(raw: z.infer<typeof rawAddressSchema>): DuplicateAddress {
  if (!raw) {
    return null;
  }

  const mapped = {
    street: raw.street,
    street2: raw.street2,
    city: raw.city,
    state: raw.state,
    zip: raw.zip,
    country: raw.country,
  };

  if (
    !mapped.street &&
    !mapped.street2 &&
    !mapped.city &&
    !mapped.state &&
    !mapped.zip &&
    !mapped.country
  ) {
    return null;
  }

  return duplicateAddressSchema.parse(mapped);
}

function toPairSummary(
  row: z.infer<typeof rawListRowSchema>,
): DuplicatePairSummary {
  return {
    pairId: row.pair_id,
    confidence: row.confidence,
    confidenceRank: row.confidence_rank,
    reasons: translateDuplicateSignals(row.signals),
    foundAt: row.found_at,
    left: {
      donorId: row.left_donor_id,
      partyId: row.left_party_id,
      displayName: row.left_display_name,
      kind: row.left_party_kind,
      orgType: row.left_org_type,
    },
    right: {
      donorId: row.right_donor_id,
      partyId: row.right_party_id,
      displayName: row.right_display_name,
      kind: row.right_party_kind,
      orgType: row.right_org_type,
    },
  };
}

function toSideDetail(
  side: z.infer<typeof rawSideSchema>,
  canReadGiving: boolean,
) {
  return {
    donorId: side.donor_id,
    partyId: side.party_id,
    displayName: side.display_name,
    kind: side.party_kind,
    kindUnknown: side.kind_unknown,
    orgType: side.org_type,
    lifecycleStatus: side.lifecycle_status,
    email: side.email,
    phone: side.phone,
    mobile: side.mobile,
    workPhone: side.work_phone,
    address: mapAddress(side.address),
    website: side.website,
    household: side.household
      ? {
          partyId: side.household.party_id,
          name: side.household.name,
        }
      : null,
    currentRelationshipsCount: side.current_relationships_count,
    currentRelationshipsMore: side.current_relationships_more,
    hasLogin: side.has_login,
    origin: side.origin,
    createdAt: side.created_at,
    updatedAt: side.updated_at,
    giving:
      canReadGiving && side.giving
        ? {
            totalsByCurrency: side.giving.totals_by_currency.map((entry) => ({
              currency: entry.currency,
              lifetimeCents: entry.lifetime_cents,
            })),
            lastGiftOn: side.giving.last_gift_on,
          }
        : null,
  };
}

export async function listDuplicatePairs(
  client: RequestSessionClient,
  tenantId: string,
  params: DuplicatePairsQuery,
): Promise<DuplicatePairsPage> {
  const { data, error } = await client.rpc("crm_duplicate_pairs", {
    p_tenant_id: tenantId,
    p_donor_id: params.donorId,
    p_confidence: params.confidence,
    p_kinds: params.kinds,
    p_after_rank: params.cursor?.confidenceRank ?? null,
    p_after_created_at: params.cursor?.foundAt ?? null,
    p_after_id: params.cursor?.pairId ?? null,
    p_limit: params.limit,
  });

  if (error) {
    throw error;
  }

  const rows = databaseAnswer(rawListSchema.safeParse(data));
  const hasMore = rows.length > params.limit;
  const pageRows = rows.slice(0, params.limit).map(toPairSummary);
  const last = pageRows.at(-1);

  return duplicatePairsPageSchema.parse({
    rows: pageRows,
    hasMore,
    nextCursor:
      hasMore && last
        ? encodeDuplicateCursor(
            {
              confidence: params.confidence,
              kinds: params.kinds,
              donorId: params.donorId,
            },
            {
              pairId: last.pairId,
              confidenceRank: last.confidenceRank,
              foundAt: last.foundAt,
            },
          )
        : null,
    limit: params.limit,
  });
}

export async function getDuplicatePair(
  client: RequestSessionClient,
  tenantId: string,
  pairId: string,
): Promise<DuplicatePairDetail> {
  const validPairId = uuidSchema.safeParse(pairId);

  if (!validPairId.success) {
    throw new ApiHttpError(404, DUPLICATE_PAIR_NOT_FOUND_MESSAGE);
  }

  const { data, error } = await client.rpc("crm_duplicate_pair", {
    p_tenant_id: tenantId,
    p_pair_id: validPairId.data,
  });

  if (error) {
    throw error;
  }

  if (data === null || data === undefined) {
    throw new ApiHttpError(404, DUPLICATE_PAIR_NOT_FOUND_MESSAGE);
  }

  const parsed = databaseAnswer(rawPairDetailSchema.safeParse(data));

  return duplicatePairDetailSchema.parse({
    pairId: parsed.pair_id,
    confidence: parsed.confidence,
    reasons: translateDuplicateSignals(parsed.signals),
    foundAt: parsed.found_at,
    canReadGiving: parsed.can_read_giving,
    left: toSideDetail(parsed.left, parsed.can_read_giving),
    right: toSideDetail(parsed.right, parsed.can_read_giving),
  });
}
