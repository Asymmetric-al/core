import {
  partyKindSchema,
  partyLifecycleSchema,
  partyOrgTypeSchema,
} from "@asym/database/types";
import { z } from "zod";

import { ApiHttpError, toApiHttpError } from "../../../shared/http-errors";

import { CRM_LOOKUP_CHUNK_SIZE } from "../member-labels";

import type { RequestSessionClient } from "../../../shared/request-session-client";

const INVALID_UUID = "22P02";

const text = z.string().nullable();

const linkedGiftSchema = z.object({
  donation_id: z.string(),
  is_posted: z.boolean(),
  is_anonymous: z.boolean().optional(),
});

const postedGiftSchema = z.object({
  donation_id: z.null(),
  id: z.string(),
  gift_date: z.string(),
  posted_at: z.string(),
  currency: z.string(),
  posted_cents: z.int(),
  current_cents: z.int(),
  recorded_outside_asym: z.boolean(),
  is_anonymous: z.boolean().optional(),
  lines: z.array(
    z.object({ fund_id: text, missionary_id: text, cents: z.int() }),
  ),
});

const donationSchema = z.object({
  id: z.string(),
  donor_id: text,
  missionary_id: text,
  fund_id: text,
  amount: z.int().nullable(),
  currency: text,
  status: text,
  intake_format: text,
  is_recurring: z.boolean().nullable(),
  recurring_interval: text,
  pledge_id: text,
  gift_date: text,
  refund_amount: z.int().nullable(),
  refunded_at: text,
  created_at: text,
  updated_at: text,
  has_provider_charge: z.boolean(),
});

const correctionSchema = z.object({
  donation_id: z.string(),
  status: z.string(),
});

const personRecordSchema = z.object({
  donor: z.object({
    id: z.string(),
    profile_id: text,
    ministry_assignment_id: text,
    avatar_url: text,
    title: text,
    notes: text,
    created_at: text,
    updated_at: text,
  }),
  gifts: z.array(z.union([linkedGiftSchema, postedGiftSchema])),
  gifts_truncated: z.boolean(),
  last_gift_on: z.iso.date().nullable(),
  by_currency: z.array(
    z.object({
      currency: text,
      lifetime_cents: z.int(),
      unlisted_cents: z.int(),
    }),
  ),
  by_fund: z.array(z.object({ fund_id: text, cents: z.int() })),
  by_worker: z.array(z.object({ missionary_id: text, cents: z.int() })),
  donations: z.array(donationSchema),
  staged_gifts: z.array(
    z.object({
      id: z.string(),
      donation_id: z.string(),
      fund_id: text,
      missionary_id: text,
      status: z.string(),
      crm_post_status: z.string(),
      twenty_record_id: text,
      gift_date: text,
      paid_at: text,
    }),
  ),
  allocations: z.array(
    z.object({
      id: z.string(),
      staged_gift_id: z.string(),
      amount: z.int(),
      fund_id: text,
      missionary_id: text,
      memo: text,
      is_fee_cover: z.boolean().nullable(),
    }),
  ),
  corrections: z.array(correctionSchema),
  correction_requests: z.array(correctionSchema),
  adjustments: z.array(
    z.object({
      id: z.string(),
      donation_id: z.string(),
      status: z.string(),
      effective_values: z.json(),
      created_at: z.string(),
    }),
  ),
  posted_rows: z.array(z.json()),
  imported_rows: z.array(z.json()).optional(),
  disputes: z.array(
    z.object({
      donation_id: z.string(),
      status: z.string(),
      amount_cents: z.int(),
      gift_cents: z.int(),
      reserved_cents: z.int(),
      currency: z.string(),
    }),
  ),
  commitments: z.object({
    active: z.int(),
    at_risk: z.int(),
    lapsed: z.int(),
  }),
  funds: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      missionary_id: text,
      goal_amount: z.int().nullable(),
      start_date: text,
      end_date: text,
      system_purpose: text,
      fund_kind: text,
      restriction_class: text,
    }),
  ),
  workers: z.array(z.object({ id: z.string() })),
  approval_policy: z
    .object({
      ownership_mode: z.string(),
      suppressed_gates: z.array(z.string()),
      stronger_approval_categories: z.array(z.string()),
    })
    .nullable(),
});

const recordWithGiftChoices = personRecordSchema.transform((record) => {
  const choices = new Map<string, boolean | undefined>();

  for (const gift of record.gifts) {
    if (gift.donation_id !== null) {
      if (choices.has(gift.donation_id)) {
        throw new ApiHttpError(500, "Duplicate gift in person record.");
      }

      choices.set(gift.donation_id, gift.is_anonymous);
    }
  }

  return {
    ...record,
    donations: record.donations.map((donation) => ({
      ...donation,
      askedForAnonymity: choices.get(donation.id),
    })),
  };
});

export type CrmPersonRecord = z.infer<typeof recordWithGiftChoices>;

export type CrmPersonDonation = CrmPersonRecord["donations"][number];

export type CrmPersonPostedGift = z.infer<typeof postedGiftSchema>;

export async function loadCrmPersonRecord(
  client: Pick<RequestSessionClient, "rpc">,
  donorId: string,
  giftLimit: number,
): Promise<CrmPersonRecord | null> {
  const { data, error } = await client.rpc("staff_crm_person_record", {
    p_donor_id: donorId,
    p_limit: giftLimit,
  });

  if (error?.code === INVALID_UUID) {
    return null;
  }

  if (error) {
    throw toApiHttpError(error, "Failed to load the CRM donor record.");
  }

  const record = recordWithGiftChoices.nullable().safeParse(data);

  if (!record.success) {
    throw new ApiHttpError(
      500,
      "The CRM donor record has an unexpected shape.",
      undefined,
      undefined,
      { cause: record.error },
    );
  }

  return record.data;
}

const recordParty = z.object({
  tenant_id: z.string(),
  party_id: z.string(),
  donor_id: text,
  display_name: z.string().min(1),
  party_kind: partyKindSchema,
  lifecycle_status: partyLifecycleSchema,
  has_login: z.boolean(),
  org_type: partyOrgTypeSchema.nullable(),
  email: text,
  phone: text,
  location: text,
  tags: z.array(z.string()).nullable(),
});

export async function loadRecordParty(
  sessionClient: RequestSessionClient,
  tenantId: string,
  partyId: string,
  donorId: string,
) {
  const { data, error } = await sessionClient
    .rpc("crm_party_rows", { p_tenant_id: tenantId })
    .select(
      "tenant_id,party_id,donor_id,display_name,party_kind,org_type,lifecycle_status,has_login,email,phone,location,tags",
    )
    .eq("party_id", partyId)
    .maybeSingle();

  if (error) {
    throw toApiHttpError(error, "Failed to load the CRM party.");
  }

  const result = recordParty.nullable().safeParse(data);

  if (!result.success) {
    throw new ApiHttpError(
      500,
      "The CRM party has an unexpected shape.",
      undefined,
      undefined,
      { cause: result.error },
    );
  }

  const row = result.data;

  if (
    !row ||
    row.tenant_id !== tenantId ||
    row.party_id !== partyId ||
    (row.donor_id !== null && row.donor_id !== donorId)
  ) {
    return null;
  }

  if (row.party_kind !== "org" || row.donor_id === null) {
    return { ...row, primaryOrganization: null };
  }

  const profile = await sessionClient
    .from("org_profiles")
    .select("legal_name")
    .eq("tenant_id", tenantId)
    .eq("id", partyId)
    .maybeSingle();

  if (profile.error) {
    throw toApiHttpError(profile.error, "Failed to load the organization.");
  }

  return { ...row, primaryOrganization: profile.data?.legal_name ?? null };
}

export async function loadRecordWorkers(
  client: RequestSessionClient,
  tenantId: string,
  workers: CrmPersonRecord["workers"],
) {
  const names = new Map<string, string>();
  const withheldAfterMerge = new Set<string>();

  for (let start = 0; start < workers.length; start += CRM_LOOKUP_CHUNK_SIZE) {
    const ids = workers
      .slice(start, start + CRM_LOOKUP_CHUNK_SIZE)
      .map(({ id }) => id);

    const links = await client
      .from("missionaries")
      .select("id,party_id")
      .eq("tenant_id", tenantId)
      .in("id", ids);

    if (links.error) {
      throw toApiHttpError(links.error, "Failed to load assigned workers.");
    }

    if (!links.data.length) {
      continue;
    }

    const rows = await client
      .rpc("crm_party_rows", { p_tenant_id: tenantId })
      .select("worker_id,display_name,lifecycle_status,tags")
      .in(
        "party_id",
        links.data.map(({ party_id }) => party_id),
      );

    if (rows.error) {
      throw toApiHttpError(rows.error, "Failed to load worker names.");
    }

    for (const row of rows.data) {
      if (ids.includes(row.worker_id)) {
        names.set(row.worker_id, row.display_name);

        if (row.lifecycle_status === "merged" && row.tags === null) {
          withheldAfterMerge.add(row.worker_id);
        }
      }
    }
  }

  return { names, withheldAfterMerge };
}
