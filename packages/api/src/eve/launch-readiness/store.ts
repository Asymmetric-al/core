import { z } from "zod";

import { evaluateEveLaunchReadiness } from "./evaluator";
import { launchRefusal } from "./launch-error";
import { eveLaunchStoredManifestDocumentSchema } from "./schema";
import { commandClient } from "../../posts/command-client";
import { readAllPages } from "../../shared/read-all-pages";

import type {
  EveActiveModelPolicyBinding,
  EveLaunchAdminView,
  EveLaunchManifestRecord,
  EveLaunchManifestStatus,
  EveLaunchPermission,
  EveLaunchRecord,
  EveLaunchReview,
  EveLaunchTarget,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { toJsonObject } from "@asym/database/types";

const reviewRowSchema = z.object({
  created_at: z.string(),
  decision: z.enum(["approved", "rejected"]),
  manifest_id: z.uuid(),
  reviewer_profile_id: z.uuid(),
  reviewer_role: z.enum(["release", "security"]),
  summary: z.string(),
});

const manifestRowSchema = z.object({
  audit_id: z.uuid(),
  content_hash: z.string().length(64),
  created_at: z.string(),
  created_by_profile_id: z.uuid(),
  document: eveLaunchStoredManifestDocumentSchema,
  evaluation: z.object({
    blockers: z.array(z.string()),
    evaluatedAt: z.string(),
    evidenceCount: z.number().int().nonnegative(),
    ready: z.boolean(),
  }),
  id: z.uuid(),
  status: z.enum([
    "not_ready",
    "evidence_passed",
    "ready",
    "active",
    "completed",
    "rolled_back",
    "expired",
  ]),
  tenant_id: z.uuid(),
});

const launchRowSchema = z.object({
  activated_at: z.string(),
  activated_by_profile_id: z.uuid(),
  canary_deadline: z.string(),
  canary_results: z.record(z.string(), z.boolean()).nullable(),
  closed_at: z.string().nullable(),
  id: z.uuid(),
  manifest_id: z.uuid(),
  status: z.enum(["active", "completed", "rolled_back"]),
});

const activeModelPolicyBindingRowSchema = z.object({
  eval_status: z.literal("passed"),
  policy_hash: z.string().regex(/^[0-9a-f]{64}$/u),
  version: z.number().int().positive(),
});

const manifestSelect =
  "id, tenant_id, status, content_hash, document, evaluation, audit_id, created_by_profile_id, created_at";

const platformCatalogPolicyRowSchema = z
  .object({
    scope_type: z.string().optional(),
    status: z.string(),
    version: z.number().int().positive(),
    policy_hash: z.string(),
    eval_status: z.string(),
  })
  .loose();

const platformCatalogPoliciesSchema = z.object({
  active_policy: platformCatalogPolicyRowSchema.nullable().optional(),
  policies: z.array(platformCatalogPolicyRowSchema),
});

export async function loadActiveEveModelPolicyBinding(input: {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId?: string;
}): Promise<EveActiveModelPolicyBinding | null> {
  if (input.sessionClient) {
    if (!input.tenantId) {
      throw new Error(
        "Tenant scope is required to read active Eve model policy.",
      );
    }

    const { data, error } = await commandClient(input.sessionClient).rpc(
      "read_eve_model_policy_catalog",
      { p_tenant_id: input.tenantId, p_limit: 1 },
    );

    if (error) {
      throw new Error(error.message);
    }

    const catalog = platformCatalogPoliciesSchema.safeParse(data);

    if (!catalog.success) {
      return null;
    }

    const candidate =
      catalog.data.active_policy === undefined
        ? catalog.data.policies.find(
            (row) => row.status === "active" && row.eval_status === "passed",
          )
        : catalog.data.active_policy;

    const active =
      candidate &&
      candidate.status === "active" &&
      candidate.eval_status === "passed"
        ? candidate
        : null;

    const parsed = activeModelPolicyBindingRowSchema.safeParse(active);

    if (!parsed.success) {
      return null;
    }

    return {
      revision: parsed.data.policy_hash,
      version: parsed.data.version,
    };
  }

  if (!input.supabaseAdmin) {
    throw new Error("Eve launch store client is unavailable.");
  }

  const { data, error } = await input.supabaseAdmin
    .from("eve_model_policies")
    .select("version, policy_hash, eval_status")
    .eq("scope_type", "platform")
    .eq("status", "active")
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  const parsed = activeModelPolicyBindingRowSchema.safeParse(data);

  if (!parsed.success) {
    return null;
  }

  return {
    revision: parsed.data.policy_hash,
    version: parsed.data.version,
  };
}

type ReviewRow = z.output<typeof reviewRowSchema>;

type LaunchRow = z.output<typeof launchRowSchema>;

function toReview(parsed: ReviewRow): EveLaunchReview {
  return {
    createdAt: parsed.created_at,
    decision: parsed.decision,
    manifestId: parsed.manifest_id,
    reviewerProfileId: parsed.reviewer_profile_id,
    reviewerRole: parsed.reviewer_role,
    summary: parsed.summary,
  };
}

function toManifest(input: {
  reviews: EveLaunchReview[];
  row: unknown;
}): EveLaunchManifestRecord {
  const parsed = manifestRowSchema.parse(input.row);

  return {
    auditId: parsed.audit_id,
    contentHash: parsed.content_hash,
    createdAt: parsed.created_at,
    createdByProfileId: parsed.created_by_profile_id,
    document: parsed.document,
    evaluation: parsed.evaluation,
    id: parsed.id,
    reviews: input.reviews.filter((review) => review.manifestId === parsed.id),
    status: parsed.status,
    tenantId: parsed.tenant_id,
  };
}

const REEVALUATED_MANIFEST_STATUSES = new Set<EveLaunchManifestStatus>([
  "evidence_passed",
  "ready",
]);

/**
 * Launch readiness is time-bound: the stored status and evaluation are only
 * true for the freshness window recorded in the manifest. Re-run the
 * deterministic evaluator on read so operators never see a `ready` manifest
 * whose evidence has since expired, and so the admin view agrees with the
 * activation RPC instead of deferring the truth to a server-side error.
 */
function withCurrentReadiness(
  manifest: EveLaunchManifestRecord,
): EveLaunchManifestRecord {
  if (!REEVALUATED_MANIFEST_STATUSES.has(manifest.status)) {
    return manifest;
  }

  const evaluation = evaluateEveLaunchReadiness({
    document: manifest.document,
  });

  if (evaluation.ready) {
    return { ...manifest, evaluation };
  }

  return { ...manifest, evaluation, status: "expired" };
}

function toLaunch(parsed: LaunchRow): EveLaunchRecord {
  return {
    activatedAt: parsed.activated_at,
    activatedByProfileId: parsed.activated_by_profile_id,
    canaryDeadline: parsed.canary_deadline,
    canaryResults: parsed.canary_results ?? undefined,
    closedAt: parsed.closed_at ?? undefined,
    id: parsed.id,
    manifestId: parsed.manifest_id,
    status: parsed.status,
  };
}

export async function hasEveLaunchPermission(input: {
  permission: EveLaunchPermission;
  profileId: string;
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId: string;
}): Promise<boolean> {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve launch store client is unavailable.");
  }

  const { data, error } = await client
    .from("eve_launch_permission_grants")
    .select("id")
    .eq("tenant_id", input.tenantId)
    .eq("profile_id", input.profileId)
    .eq("permission", input.permission)
    .eq("is_active", true)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data !== null;
}

export async function createEveLaunchManifestRecord(input: {
  contentHash: string;
  document: EveLaunchManifestRecord["document"];
  sessionClient: RequestSessionClient;
}): Promise<EveLaunchManifestRecord> {
  const { data, error } = await commandClient(input.sessionClient).rpc(
    "create_eve_launch_manifest",
    {
      p_content_hash: input.contentHash,
      p_document: toJsonObject(input.document),
      p_manifest_id: crypto.randomUUID(),
    },
  );

  if (error) {
    launchRefusal(error);
  }

  return toManifest({ reviews: [], row: data });
}

export async function loadEveLaunchManifest(input: {
  manifestId: string;
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId: string;
}): Promise<EveLaunchManifestRecord | null> {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve launch store client is unavailable.");
  }

  const [{ data, error }, reviewResult] = await Promise.all([
    client
      .from("eve_launch_manifests")
      .select(manifestSelect)
      .eq("id", input.manifestId)
      .eq("tenant_id", input.tenantId)
      .maybeSingle(),
    client
      .from("eve_launch_reviews")
      .select(
        "manifest_id, reviewer_profile_id, reviewer_role, decision, summary, created_at",
      )
      .eq("manifest_id", input.manifestId)
      .eq("tenant_id", input.tenantId),
  ]);

  if (error) {
    throw new Error(error.message);
  }

  if (reviewResult.error) {
    throw new Error(reviewResult.error.message);
  }

  if (!data) {
    return null;
  }

  return withCurrentReadiness(
    toManifest({
      reviews: (reviewResult.data ?? []).map((row) =>
        toReview(reviewRowSchema.parse(row)),
      ),
      row: data,
    }),
  );
}

const MANIFEST_PAGE_SIZE = 20;

export async function loadEveLaunchAdminView(input: {
  manifestPage?: number;
  profileId: string;
  runtimeTarget?: EveLaunchTarget;
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId: string;
}): Promise<EveLaunchAdminView> {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve launch store client is unavailable.");
  }

  const start = (input.manifestPage ?? 0) * MANIFEST_PAGE_SIZE;

  const [manifestResult, launchResult, canReview, canActivate] =
    await Promise.all([
      client
        .from("eve_launch_manifests")
        .select(manifestSelect)
        .eq("tenant_id", input.tenantId)
        .order("created_at", { ascending: false })
        .order("id")
        .range(start, start + MANIFEST_PAGE_SIZE),
      client
        .from("eve_launch_records")
        .select(
          "id, manifest_id, status, activated_by_profile_id, activated_at, canary_deadline, canary_results, closed_at",
        )
        .eq("tenant_id", input.tenantId)
        .order("activated_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      hasEveLaunchPermission({
        permission: "release.review",
        profileId: input.profileId,
        sessionClient: input.sessionClient,
        supabaseAdmin: input.supabaseAdmin,
        tenantId: input.tenantId,
      }),
      hasEveLaunchPermission({
        permission: "release.activate",
        profileId: input.profileId,
        sessionClient: input.sessionClient,
        supabaseAdmin: input.supabaseAdmin,
        tenantId: input.tenantId,
      }),
    ]);

  if (manifestResult.error) {
    throw new Error(manifestResult.error.message);
  }

  if (launchResult.error) {
    throw new Error(launchResult.error.message);
  }

  const manifests = manifestResult.data.slice(0, MANIFEST_PAGE_SIZE);
  const ids = manifests.map((row) => row.id);

  const reviewRows =
    ids.length === 0
      ? []
      : await readAllPages((from, to) =>
          client
            .from("eve_launch_reviews")
            .select(
              "manifest_id, reviewer_profile_id, reviewer_role, decision, summary, created_at",
            )
            .eq("tenant_id", input.tenantId)
            .in("manifest_id", ids)
            .order("created_at", { ascending: false })
            .order("id")
            .range(from, to),
        );

  const reviews = reviewRows.map((row) => toReview(reviewRowSchema.parse(row)));

  return {
    canActivate,
    canReview,
    hasOlderManifests: manifestResult.data.length > MANIFEST_PAGE_SIZE,
    latestLaunch: launchResult.data
      ? toLaunch(launchRowSchema.parse(launchResult.data))
      : undefined,
    manifests: manifests.map((row) =>
      withCurrentReadiness(toManifest({ reviews, row })),
    ),
    runtimeTarget: input.runtimeTarget,
  };
}

const dueCanarySchema = z.array(
  z.object({ id: z.uuid(), tenant_id: z.uuid() }),
);

const canaryExpirySchema = z.union([
  z.object({
    launch_id: z.uuid(),
    outcome: z.literal("unknown_anchor"),
  }),
  z.object({
    expired: z.boolean(),
    launch_id: z.uuid(),
    tenant_id: z.uuid(),
  }),
]);

export async function expireEveLaunchCanaries(input: {
  supabaseAdmin: AdminSupabaseClient;
}): Promise<number> {
  const client = commandClient(input.supabaseAdmin);

  const listed = await client.rpc("due_eve_launch_canaries", {
    p_limit: 100,
  });

  if (listed.error) {
    throw new Error(listed.error.message);
  }

  let expired = 0;

  for (const launch of dueCanarySchema.parse(listed.data ?? [])) {
    const { data, error } = await client.rpc("expire_eve_launch_canary", {
      p_launch_id: launch.id,
    });

    if (error) {
      throw new Error(error.message);
    }

    const answer = canaryExpirySchema.parse(data);

    if ("outcome" in answer) {
      continue;
    }

    if (
      answer.tenant_id !== launch.tenant_id ||
      answer.launch_id !== launch.id
    ) {
      throw new Error(
        "The launch watchdog was answered for another organization than the launch it listed.",
      );
    }

    if (answer.expired) {
      expired += 1;
    }
  }

  return expired;
}
