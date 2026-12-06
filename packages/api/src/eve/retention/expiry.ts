import { z } from "zod";

import {
  expireEveNotificationRecords,
  refusesEveRun,
  type EveNotificationExpiryRun,
} from "../notifications/store";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export const EVE_RETENTION_STEP_BUDGET_MS = 20_000;

const ARTIFACT_PAGE_MAX = 499;
const RECORD_PAGE_MAX = 1_999;

type RpcAnswer = {
  data: unknown;
  error: { message: string; code?: string } | null;
};

function refuseRunOn(answer: RpcAnswer) {
  if (answer.error && refusesEveRun(answer.error))
    throw new Error(answer.error.message);
}

const unknownAnchorSchema = z
  .object({ outcome: z.literal("unknown_anchor") })
  .passthrough();

const artifactAnchorListSchema = z.array(
  z.object({ id: z.string(), tenant_id: z.string() }),
);

const recordAnchorListSchema = z.array(
  z.object({
    kind: z.enum(["audit_event", "run_summary"]),
    id: z.string(),
    tenant_id: z.string(),
  }),
);

const claimAnswerSchema = z.union([
  unknownAnchorSchema,
  z.object({
    tenant_id: z.string(),
    artifact_id: z.string(),
    claimed: z.literal(true),
    storage_bucket: z.string(),
    storage_path: z.string(),
  }),
  z.object({
    tenant_id: z.string(),
    artifact_id: z.string(),
    claimed: z.literal(false),
    busy: z.boolean().optional(),
  }),
]);

const artifactReportSchema = z.union([
  unknownAnchorSchema,
  z.object({
    tenant_id: z.string(),
    artifact_id: z.string(),
    released: z.boolean().optional(),
    expired: z.boolean().optional(),
    busy: z.boolean().optional(),
  }),
]);

const recordAnswerSchema = z.union([
  unknownAnchorSchema,
  z.object({
    tenant_id: z.string(),
    audit_event_id: z.string().optional(),
    run_summary_id: z.string().optional(),
    expired: z.boolean(),
    referenced: z.boolean().optional(),
    busy: z.boolean().optional(),
  }),
]);

const unownedAnswerSchema = z.object({
  auditEvents: z.number(),
  runSummaries: z.number(),
  referenced: z.number(),
});

export type EveRetentionArtifactFailure = {
  artifactId: string;
  reason: string;
};

export type EveRetentionRecordFailure = {
  kind: "audit_event" | "run_summary";
  id: string;
  reason: string;
};

export type EveRetentionArtifactStep = {
  claimed: number;
  expired: number;
  released: number;
  listed: number;
  skipped: number;
  failed: number;
  failures: EveRetentionArtifactFailure[];
  remaining: boolean;
};

export type EveRetentionRecordStep = {
  listed: number;
  expired: number;
  referenced: number;
  skipped: number;
  failed: number;
  failures: EveRetentionRecordFailure[];
  remaining: boolean;
};

export type EveRetentionUnownedStep = z.infer<typeof unownedAnswerSchema>;

export type EveRetentionRunStep =
  | "artifacts"
  | "records"
  | "unowned_records"
  | "notification_records"
  | "launch_manifests";

export type EveRetentionRun = {
  claimedArtifacts: number;
  expiredArtifacts: number;
  releasedArtifacts: number;
  artifacts: Omit<
    EveRetentionArtifactStep,
    "claimed" | "expired" | "released"
  > | null;
  records: EveRetentionRecordStep | null;
  unowned: EveRetentionUnownedStep | null;
  notificationRecords: EveNotificationExpiryRun | null;
  launchManifests: number | null;
  failedSteps: EveRetentionRunStep[];
  stepErrors: Partial<Record<EveRetentionRunStep, string>>;
};

function pageOf(limit: number, max: number) {
  return Math.min(Math.max(Math.trunc(limit), 1), max);
}

async function askOnceMore(
  ask: () => PromiseLike<RpcAnswer>,
  mayRepeat: () => boolean,
) {
  const first = await ask();
  return first.error && !refusesEveRun(first.error) && mayRepeat()
    ? ask()
    : first;
}

function takeTurns<T>(first: readonly T[], second: readonly T[]) {
  return Array.from(
    { length: Math.max(first.length, second.length) },
    (_, index) => [first[index], second[index]],
  )
    .flat()
    .filter((anchor): anchor is T => anchor !== undefined);
}

function withinBudget(startedAt: number) {
  return () => performance.now() - startedAt < EVE_RETENTION_STEP_BUDGET_MS;
}

function call(
  supabaseAdmin: AdminSupabaseClient,
  name: string,
  args: Record<string, unknown>,
) {
  return supabaseAdmin.rpc(
    name as never,
    args as never,
  ) as unknown as PromiseLike<RpcAnswer>;
}

async function removeObject(
  supabaseAdmin: AdminSupabaseClient,
  bucket: string,
  path: string,
) {
  try {
    const { error } = await supabaseAdmin.storage.from(bucket).remove([path]);
    return !error;
  } catch {
    return false;
  }
}

export async function expireEveReplayArtifacts(input: {
  limit: number;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<EveRetentionArtifactStep> {
  const page = pageOf(input.limit, ARTIFACT_PAGE_MAX);
  const { data, error } = await call(
    input.supabaseAdmin,
    "expired_eve_replay_artifacts",
    { p_limit: page + 1 },
  );
  if (error) throw new Error(error.message);
  const listed = artifactAnchorListSchema.parse(data ?? []);
  const anchors = listed.slice(0, page);
  const startedAt = performance.now();
  const step = { claimed: 0, expired: 0, released: 0, skipped: 0, failed: 0 };
  const failures: EveRetentionArtifactFailure[] = [];
  const fail = (artifactId: string, reason: string) => {
    step.failed += 1;
    failures.push({ artifactId, reason });
  };
  let attempted = 0;
  let pending = 0;
  for (const anchor of anchors) {
    if (performance.now() - startedAt >= EVE_RETENTION_STEP_BUDGET_MS) break;
    attempted += 1;
    const claim = await askOnceMore(
      () =>
        call(input.supabaseAdmin, "claim_eve_replay_artifact_expiry", {
          p_artifact_id: anchor.id,
        }),
      withinBudget(startedAt),
    );
    refuseRunOn(claim);
    const claimed = claim.error
      ? null
      : claimAnswerSchema.safeParse(claim.data);
    if (!claimed?.success) {
      fail(
        anchor.id,
        claim.error?.message ??
          "Retention artifact claim answer was not readable.",
      );
      continue;
    }
    if ("outcome" in claimed.data) {
      step.skipped += 1;
      continue;
    }
    if (
      claimed.data.tenant_id !== anchor.tenant_id ||
      claimed.data.artifact_id !== anchor.id
    )
      throw new Error(
        "Retention artifact claim answered for another organization.",
      );
    if (!claimed.data.claimed) {
      step.skipped += 1;
      if (claimed.data.busy) pending += 1;
      continue;
    }
    step.claimed += 1;
    const removed = await removeObject(
      input.supabaseAdmin,
      claimed.data.storage_bucket,
      claimed.data.storage_path,
    );
    const report = await askOnceMore(
      () =>
        call(
          input.supabaseAdmin,
          removed
            ? "finalize_eve_replay_artifact_expiry"
            : "release_eve_replay_artifact_deletion",
          { p_artifact_id: anchor.id },
        ),
      withinBudget(startedAt),
    );
    refuseRunOn(report);
    const reported = report.error
      ? null
      : artifactReportSchema.safeParse(report.data);
    if (!reported?.success) {
      fail(
        anchor.id,
        report.error?.message ??
          "Retention artifact report answer was not readable.",
      );
      continue;
    }
    if ("outcome" in reported.data) {
      fail(
        anchor.id,
        "The artifact was not found when its removal was reported.",
      );
      continue;
    }
    if (
      reported.data.tenant_id !== anchor.tenant_id ||
      reported.data.artifact_id !== anchor.id
    )
      throw new Error(
        "Retention artifact report answered for another organization.",
      );
    if (!removed) {
      if (reported.data.released) step.released += 1;
      else pending += 1;
      continue;
    }
    if (reported.data.expired) step.expired += 1;
    else {
      step.skipped += 1;
      if (reported.data.busy) pending += 1;
    }
  }
  return {
    ...step,
    failures,
    listed: anchors.length,
    remaining:
      listed.length > page ||
      attempted < anchors.length ||
      step.failed > 0 ||
      step.released > 0 ||
      pending > 0,
  };
}

export async function expireEveRetentionRecords(input: {
  limit: number;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<EveRetentionRecordStep> {
  const page = pageOf(input.limit, RECORD_PAGE_MAX);
  const { data, error } = await call(
    input.supabaseAdmin,
    "expired_eve_retention_records",
    { p_limit: page + 1 },
  );
  if (error) throw new Error(error.message);
  const listed = recordAnchorListSchema.parse(data ?? []);
  const auditEvents = listed.filter((anchor) => anchor.kind === "audit_event");
  const runSummaries = listed.filter((anchor) => anchor.kind === "run_summary");
  const anchors = takeTurns(
    auditEvents.slice(0, page),
    runSummaries.slice(0, page),
  );
  const startedAt = performance.now();
  const step = { expired: 0, referenced: 0, skipped: 0, failed: 0 };
  const failures: EveRetentionRecordFailure[] = [];
  let attempted = 0;
  let busy = 0;
  for (const anchor of anchors) {
    if (performance.now() - startedAt >= EVE_RETENTION_STEP_BUDGET_MS) break;
    attempted += 1;
    const auditEvent = anchor.kind === "audit_event";
    const answer = await askOnceMore(
      () =>
        call(
          input.supabaseAdmin,
          auditEvent ? "expire_eve_audit_event" : "expire_eve_run_summary",
          auditEvent
            ? { p_audit_event_id: anchor.id }
            : { p_run_summary_id: anchor.id },
        ),
      withinBudget(startedAt),
    );
    refuseRunOn(answer);
    const parsed = answer.error
      ? null
      : recordAnswerSchema.safeParse(answer.data);
    if (!parsed?.success) {
      step.failed += 1;
      failures.push({
        kind: anchor.kind,
        id: anchor.id,
        reason:
          answer.error?.message ?? "Retention record answer was not readable.",
      });
      continue;
    }
    if ("outcome" in parsed.data) {
      step.skipped += 1;
      continue;
    }
    const echoed = auditEvent
      ? parsed.data.audit_event_id
      : parsed.data.run_summary_id;
    if (parsed.data.tenant_id !== anchor.tenant_id || echoed !== anchor.id)
      throw new Error(
        "Retention record expiry answered for another organization.",
      );
    if (parsed.data.expired) step.expired += 1;
    else if (parsed.data.referenced) step.referenced += 1;
    else {
      step.skipped += 1;
      if (parsed.data.busy) busy += 1;
    }
  }
  return {
    listed: anchors.length,
    ...step,
    failures,
    remaining:
      auditEvents.length > page ||
      runSummaries.length > page ||
      attempted < anchors.length ||
      step.failed > 0 ||
      busy > 0,
  };
}

export async function expireEveUnownedRetentionRecords(input: {
  limit: number;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<EveRetentionUnownedStep> {
  const { data, error } = await call(
    input.supabaseAdmin,
    "expire_eve_unowned_retention_records",
    { p_limit: pageOf(input.limit, RECORD_PAGE_MAX) },
  );
  if (error) throw new Error(error.message);
  return unownedAnswerSchema.parse(data);
}

const listedManifestsSchema = z.array(
  z.object({ id: z.string(), tenant_id: z.string() }),
);

const manifestAnswerSchema = z.union([
  z.object({ outcome: z.literal("unknown_anchor"), manifest_id: z.string() }),
  z.object({
    tenant_id: z.string(),
    manifest_id: z.string(),
    removed: z.boolean(),
  }),
]);

async function launchManifests(input: {
  limit: number;
  supabaseAdmin: AdminSupabaseClient;
}) {
  const listed = await call(
    input.supabaseAdmin,
    "expired_eve_launch_manifests",
    { p_limit: input.limit },
  );
  if (listed.error) throw new Error(listed.error.message);
  let removed = 0;
  for (const manifest of listedManifestsSchema.parse(listed.data ?? [])) {
    const { data, error } = await call(
      input.supabaseAdmin,
      "expire_eve_launch_manifest",
      { p_manifest_id: manifest.id },
    );
    if (error) throw new Error(error.message);
    const answer = manifestAnswerSchema.parse(data);
    if ("outcome" in answer) continue;
    if (
      answer.tenant_id !== manifest.tenant_id ||
      answer.manifest_id !== manifest.id
    )
      throw new Error(
        "Retention launch manifest expiry answered for another organization.",
      );
    if (answer.removed) removed += 1;
  }
  return removed;
}

export async function runEveRetentionSteps(input: {
  limit: number;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<EveRetentionRun> {
  const failedSteps: EveRetentionRunStep[] = [];
  const stepErrors: Partial<Record<EveRetentionRunStep, string>> = {};
  const attempt = async <T>(
    step: EveRetentionRunStep,
    run: () => Promise<T>,
    failed: (value: T) => boolean = () => false,
  ): Promise<T | null> => {
    const value = await run().catch((error: unknown) => {
      stepErrors[step] =
        error instanceof Error ? error.message : "The step failed.";
      return null;
    });
    if (value === null || failed(value)) failedSteps.push(step);
    return value;
  };

  const artifacts = await attempt(
    "artifacts",
    () => expireEveReplayArtifacts(input),
    (value) => value.failed > 0,
  );
  const records = await attempt(
    "records",
    () => expireEveRetentionRecords(input),
    (value) => value.failed > 0,
  );
  const unowned = await attempt("unowned_records", () =>
    expireEveUnownedRetentionRecords(input),
  );
  const notificationRecords = await attempt(
    "notification_records",
    () => expireEveNotificationRecords(input),
    (value) => value.failed > 0,
  );
  const manifests = await attempt("launch_manifests", () =>
    launchManifests(input),
  );

  return {
    claimedArtifacts: artifacts?.claimed ?? 0,
    expiredArtifacts: artifacts?.expired ?? 0,
    releasedArtifacts: artifacts?.released ?? 0,
    artifacts: artifacts
      ? {
          listed: artifacts.listed,
          skipped: artifacts.skipped,
          failed: artifacts.failed,
          failures: artifacts.failures,
          remaining: artifacts.remaining,
        }
      : null,
    records,
    unowned,
    notificationRecords,
    launchManifests: manifests,
    failedSteps,
    stepErrors,
  };
}
