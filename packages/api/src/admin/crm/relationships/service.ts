import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import {
  SUPPORTED_CRM_RELATIONSHIP_DOMAINS,
  encodeCrmRelationshipCursor,
} from "./query";
import type { AdminCrmRelationshipsParams } from "./query";
import { assertCrmTenantAccess } from "../../../crm/auth/access";
import { ApiHttpError } from "../../../shared/api-http-error";

import type { ActorContext } from "../../../crm/types";
import type { RequestSessionClient } from "../../../shared/request-session-client";
import type {
  AdminCrmRelationshipsListResponse,
  CrmRelationshipReport,
  CrmRelationshipRow,
  Json,
} from "@asym/database/types";

export type RelationshipsClient = Pick<RequestSessionClient, "rpc">;

const ROLLBACK_CONTRACT = {
  existingCrmPath: "/crm",
} as const;

const SOURCE_SYSTEMS: CrmRelationshipReport["sourceSystems"] = {
  auth: "Mission Control session and tenant membership.",
  care: "Non-sensitive Member Care activity is listed; sensitive care activity is always left out.",
  crm: "Asym Postgres owns relationship context.",
  finance: "Asym finance summary is a local read-only overlay.",
};

type RelationshipsPage = {
  totalCount: number;
  rows: CrmRelationshipRow[];
  report: Omit<CrmRelationshipReport, "sourceSystems">;
};

const crmRelationshipRowSchema: z.ZodType<CrmRelationshipRow> = z.object({
  id: z.string(),
  recordKind: z.enum([
    "person",
    "unknown",
    "missionary",
    "church",
    "organization",
    "household",
    "commitment",
    "activity",
  ]),
  recordId: z.string(),
  donorId: z.string().nullable(),
  domain: z.enum(SUPPORTED_CRM_RELATIONSHIP_DOMAINS),
  displayName: z.string(),
  secondaryLabel: z.string().nullable(),
  relationshipKind: z.string(),
  status: z.string().nullable(),
  location: z.string().nullable(),
  sourceSystem: z.enum([
    "Asym CRM",
    "Asym finance summary",
    "Asym member care",
  ]),
  authorityScope: z.enum([
    "crm_relationship",
    "finance_summary",
    "member_care",
    "care_excluded",
  ]),
  authorityLabel: z.string(),
  memberCount: z.number().nullable(),
  commitmentAmountCents: z.number().nullable(),
  commitmentCurrency: z.string().nullable(),
  commitmentFrequency: z.string().nullable(),
  lastActivityAt: z.string().nullable(),
  primaryContactName: z.string().nullable(),
  tenantId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  dedupeKey: z.string().nullable(),
});

const untypedRelationshipRowSchema = z.looseObject({
  typeKnown: z.literal(false),
});

const storedRelationshipRowSchema = z.preprocess((stored) => {
  const untyped = untypedRelationshipRowSchema.safeParse(stored);

  return untyped.success
    ? { ...untyped.data, domain: "unknown", recordKind: "unknown" }
    : stored;
}, crmRelationshipRowSchema);

const crmRelationshipReportSchema: z.ZodType<
  Omit<CrmRelationshipReport, "sourceSystems">
> = z.object({
  generatedAt: z.string().optional(),
  totalRows: z.number(),
  domainCounts: z.object({
    people: z.number(),
    unknown: z.number().optional(),
    churches: z.number(),
    organizations: z.number(),
    households: z.number(),
    pledges: z.number(),
    activity: z.number(),
  }),
  activeCommitments: z.object({
    pledgeCount: z.number(),
    monthlyByCurrency: z.array(
      z.object({
        currency: z.string(),
        monthlyCents: z.number(),
        pledgeCount: z.number(),
      }),
    ),
    unknownFrequencyCount: z.number(),
  }),
  householdCount: z.number(),
  recentActivityCount: z.number(),
  duplicateCompanyCandidates: z.number(),
  duplicatePersonCandidates: z.number(),
  excludedCareActivityCount: z.number(),
});

const relationshipsPageSchema: z.ZodType<RelationshipsPage> = z.object({
  totalCount: z.number(),
  rows: z.array(storedRelationshipRowSchema),
  report: crmRelationshipReportSchema,
});

function readPage(data: Json): RelationshipsPage {
  const parsed = relationshipsPageSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Invalid CRM relationships page.");
  }

  return parsed.data;
}

export async function listMissionControlCrmRelationships(options: {
  actor: ActorContext;
  supabase: RelationshipsClient;
  params: AdminCrmRelationshipsParams;
  now?: string;
}): Promise<AdminCrmRelationshipsListResponse> {
  assertCrmTenantAccess(options.actor);

  const { actor, supabase, params } = options;
  const offset = params.cursor?.offset ?? 0;

  const { data, error } = await supabase.rpc(
    "crm_relationships_page",
    rpcArgs("crm_relationships_page", {
      p_tenant_id: actor.tenantId,
      p_search: params.search,
      p_domains: params.domains,
      p_sort: params.sort.field,
      p_descending: params.sort.direction !== "asc",
      p_offset: offset,
      p_limit: params.limit,
      p_now: options.now ?? new Date().toISOString(),
    }),
  );

  if (error) {
    throw new ApiHttpError(
      500,
      `Failed to load CRM relationships: ${error.message}`,
    );
  }

  const page = readPage(data);
  const nextOffset = offset + page.rows.length;
  const hasMore = nextOffset < page.totalCount;

  return {
    configured: true,
    filters: {
      domains: params.domains,
      search: params.search,
    },
    hasMore,
    limit: params.limit,
    missing: [],
    mode: "local",
    nextCursor: hasMore
      ? encodeCrmRelationshipCursor({ offset: nextOffset })
      : null,
    report: { ...page.report, sourceSystems: SOURCE_SYSTEMS },
    rollback: ROLLBACK_CONTRACT,
    rows: page.rows,
    sort: params.sort,
    totalCount: page.totalCount,
  };
}
