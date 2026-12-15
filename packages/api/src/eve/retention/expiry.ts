import { z } from "zod";

import { commandClient } from "../../posts/command-client";
import {
  expireEveNotificationRecords,
  refusesEveRun,
} from "../notifications/store";
import type { EveNotificationExpiryRun } from "../notifications/store";
import { isPlainObject, isString } from "../value-guards";

import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { Database, RpcFunctionName } from "@asym/database/types";

export const EVE_RETENTION_STEP_BUDGET_MS = 20_000;

const ARTIFACT_PAGE_MAX = 499;
const RECORD_PAGE_MAX = 1999;

type RpcAnswer = {
  data: unknown;
  error: { message: string; code?: string } | null;
};

function runRefusal(answer: RpcAnswer) {
  return answer.error && refusesEveRun(answer.error)
    ? answer.error.message
    : undefined;
}

const STORAGE_FAILURE = "Storage did not remove the artifact's object.";

const ARTIFACT_CLAIM_MISMATCH =
  "Retention artifact claim answered for another organization.";

const ARTIFACT_REPORT_MISMATCH =
  "Retention artifact report answered for another organization.";

const RECORD_MISMATCH =
  "Retention record expiry answered for another organization.";

const unknownAnchorSchema = z
  .object({ outcome: z.literal("unknown_anchor") })
  .loose();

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
    deletion_started_at: z.string(),
    reclaimed: z.boolean().optional(),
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
    held: z.boolean().optional(),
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
  refusal?: string;
};

export type EveRetentionRecordStep = {
  listed: number;
  expired: number;
  referenced: number;
  skipped: number;
  failed: number;
  failures: EveRetentionRecordFailure[];
  remaining: boolean;
  refusal?: string;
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
    "claimed" | "expired" | "released" | "refusal"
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

const RELEASE_BUSY_BASE_DELAY_MS = 25;
const RELEASE_BUSY_MAX_DELAY_MS = 500;

async function askOnceMore(
  ask: () => PromiseLike<RpcAnswer>,
  mayRepeat: () => boolean,
) {
  const first = await ask();

  return first.error && !refusesEveRun(first.error) && mayRepeat()
    ? await ask()
    : first;
}

function isMatchingBusyRelease(
  answer: RpcAnswer,
  anchor: { readonly id: string; readonly tenant_id: string },
): boolean {
  if (answer.error) {
    return false;
  }

  const parsed = artifactReportSchema.safeParse(answer.data);

  return (
    parsed.success &&
    !("outcome" in parsed.data) &&
    !parsed.data.released &&
    parsed.data.busy === true &&
    parsed.data.tenant_id === anchor.tenant_id &&
    parsed.data.artifact_id === anchor.id
  );
}

function withinBudget(startedAt: number) {
  return () => performance.now() - startedAt < EVE_RETENTION_STEP_BUDGET_MS;
}

async function releaseWithinBudget(
  ask: () => PromiseLike<RpcAnswer>,
  anchor: { readonly id: string; readonly tenant_id: string },
  startedAt: number,
): Promise<RpcAnswer> {
  const mayRepeat = withinBudget(startedAt);
  let answer = await askOnceMore(ask, mayRepeat);
  let retry = 0;

  while (isMatchingBusyRelease(answer, anchor)) {
    const remainingMs =
      EVE_RETENTION_STEP_BUDGET_MS - (performance.now() - startedAt);

    if (remainingMs <= 0) {
      break;
    }

    const delayMs = Math.min(
      remainingMs,
      RELEASE_BUSY_MAX_DELAY_MS,
      RELEASE_BUSY_BASE_DELAY_MS * 2 ** retry,
    );

    await new Promise<void>((resolve) => {
      setTimeout(resolve, delayMs);
    });

    if (!mayRepeat()) {
      break;
    }

    retry += 1;
    answer = await askOnceMore(ask, mayRepeat);
  }

  return answer;
}

function takeTurns<T>(first: readonly T[], second: readonly T[]) {
  return Array.from(
    { length: Math.max(first.length, second.length) },
    (_, index) => [first[index], second[index]],
  )
    .flat()
    .filter((anchor): anchor is T => anchor !== undefined);
}

export type EveRetentionRemoveStorageObject = (
  bucket: string,
  path: string,
) => Promise<{ error: { message: string; status?: number } | null }>;

interface RetentionClientInput {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  removeStorageObject?: EveRetentionRemoveStorageObject;
}

function call<
  ServiceFn extends RpcFunctionName,
  OperatorFn extends RpcFunctionName,
>(
  input: RetentionClientInput,
  serviceName: ServiceFn,
  operatorName: OperatorFn,
  args: Database["public"]["Functions"][ServiceFn]["Args"] &
    Database["public"]["Functions"][OperatorFn]["Args"],
): PromiseLike<RpcAnswer> {
  if (input.sessionClient) {
    return commandClient(input.sessionClient).rpc(operatorName, args);
  }

  if (!input.supabaseAdmin) {
    throw new Error("Eve retention expiry client is unavailable.");
  }

  return input.supabaseAdmin.rpc(serviceName, args);
}

const DEFINITE_STORAGE_REFUSALS = new Set([401, 403]);

type Removal = "removed" | "refused" | "uncertain";

const storageErrorStatusSchema = z.object({ status: z.number() });

async function removeStorageTarget(
  input: RetentionClientInput,
  bucket: string,
  path: string,
): Promise<{ error: { message: string; status?: number } | null }> {
  if (input.removeStorageObject) {
    return await input.removeStorageObject(bucket, path);
  }

  if (input.supabaseAdmin) {
    return await input.supabaseAdmin.storage.from(bucket).remove([path]);
  }

  return { error: { message: "Storage remover unavailable" } };
}

async function removeObject(
  input: RetentionClientInput,
  bucket: string,
  path: string,
): Promise<Removal> {
  try {
    const { error } = await removeStorageTarget(input, bucket, path);

    if (!error) {
      return "removed";
    }

    const parsedStatus = storageErrorStatusSchema.safeParse(error);

    return parsedStatus.success &&
      DEFINITE_STORAGE_REFUSALS.has(parsedStatus.data.status)
      ? "refused"
      : "uncertain";
  } catch {
    return "uncertain";
  }
}

function withRefusal<T extends object>(step: T, refusal: string | undefined) {
  return refusal === undefined ? step : { ...step, refusal };
}

export async function expireEveReplayArtifacts(
  input: RetentionClientInput & {
    limit: number;
  },
): Promise<EveRetentionArtifactStep> {
  const page = pageOf(input.limit, ARTIFACT_PAGE_MAX);

  const { data, error } = await call(
    input,
    "expired_eve_replay_artifacts",
    "platform_eve_retention_list_expired_artifacts",
    { p_limit: page + 1 },
  );

  if (error) {
    throw new Error(error.message);
  }

  const listed = artifactAnchorListSchema.parse(data ?? []);
  const startedAt = performance.now();
  const step = { claimed: 0, expired: 0, released: 0, skipped: 0, failed: 0 };
  const failures: EveRetentionArtifactFailure[] = [];
  const failedArtifacts = new Set<string>();

  const fail = (artifactId: string, reason: string) => {
    failedArtifacts.add(artifactId);
    step.failed = failedArtifacts.size;
    failures.push({ artifactId, reason });
  };

  let attempted = 0;
  let pending = 0;
  let busyClaims = 0;
  let refusal: string | undefined;

  for (const anchor of listed) {
    if (attempted - busyClaims >= page) {
      break;
    }

    if (performance.now() - startedAt >= EVE_RETENTION_STEP_BUDGET_MS) {
      break;
    }

    attempted += 1;

    const claim = await askOnceMore(
      () =>
        call(
          input,
          "claim_eve_replay_artifact_expiry",
          "platform_eve_retention_claim_artifact",
          {
            p_artifact_id: anchor.id,
          },
        ),
      withinBudget(startedAt),
    );

    refusal = runRefusal(claim);

    if (refusal !== undefined) {
      break;
    }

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
    ) {
      fail(anchor.id, ARTIFACT_CLAIM_MISMATCH);
      refusal = ARTIFACT_CLAIM_MISMATCH;
      break;
    }

    if (!claimed.data.claimed) {
      step.skipped += 1;

      if (claimed.data.busy) {
        pending += 1;
        busyClaims += 1;
      }

      continue;
    }

    step.claimed += 1;
    const start = claimed.data.deletion_started_at;

    const removal = await removeObject(
      input,
      claimed.data.storage_bucket,
      claimed.data.storage_path,
    );

    const removed = removal === "removed";

    if (!removed) {
      fail(anchor.id, STORAGE_FAILURE);
    }

    if (
      removal === "uncertain" ||
      (removal === "refused" && claimed.data.reclaimed)
    ) {
      pending += 1;
      continue;
    }

    const report = removed
      ? await askOnceMore(
          () =>
            call(
              input,
              "finalize_eve_replay_artifact_expiry",
              "platform_eve_retention_finalize_artifact",
              {
                p_artifact_id: anchor.id,
              },
            ),
          withinBudget(startedAt),
        )
      : await releaseWithinBudget(
          () =>
            call(
              input,
              "release_eve_replay_artifact_deletion",
              "platform_eve_retention_release_artifact",
              {
                p_artifact_id: anchor.id,
                p_deletion_started_at: start,
              },
            ),
          anchor,
          startedAt,
        );

    refusal = runRefusal(report);

    if (refusal !== undefined) {
      break;
    }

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
    ) {
      fail(anchor.id, ARTIFACT_REPORT_MISMATCH);
      refusal = ARTIFACT_REPORT_MISMATCH;
      break;
    }

    if (!removed) {
      if (reported.data.released) {
        step.released += 1;
      } else {
        pending += 1;
      }

      continue;
    }

    if (reported.data.expired) {
      step.expired += 1;
    } else {
      step.skipped += 1;

      if (reported.data.busy || reported.data.held) {
        pending += 1;
      }
    }
  }

  return withRefusal(
    {
      ...step,
      failures,
      listed: Math.min(listed.length, page + busyClaims),
      remaining:
        listed.length > attempted ||
        step.failed > 0 ||
        step.released > 0 ||
        pending > 0 ||
        refusal !== undefined,
    },
    refusal,
  );
}

export async function expireEveRetentionRecords(
  input: RetentionClientInput & {
    limit: number;
  },
): Promise<EveRetentionRecordStep> {
  const page = pageOf(input.limit, RECORD_PAGE_MAX);

  const { data, error } = await call(
    input,
    "expired_eve_retention_records",
    "platform_eve_retention_list_expired_records",
    { p_limit: page + 1 },
  );

  if (error) {
    throw new Error(error.message);
  }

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
  let refusal: string | undefined;

  for (const anchor of anchors) {
    if (performance.now() - startedAt >= EVE_RETENTION_STEP_BUDGET_MS) {
      break;
    }

    attempted += 1;
    const auditEvent = anchor.kind === "audit_event";

    const answer = await askOnceMore(
      () =>
        auditEvent
          ? call(
              input,
              "expire_eve_audit_event",
              "platform_eve_retention_expire_audit_event",
              { p_audit_event_id: anchor.id },
            )
          : call(
              input,
              "expire_eve_run_summary",
              "platform_eve_retention_expire_run_summary",
              { p_run_summary_id: anchor.id },
            ),
      withinBudget(startedAt),
    );

    refusal = runRefusal(answer);

    if (refusal !== undefined) {
      break;
    }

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

    if (parsed.data.tenant_id !== anchor.tenant_id || echoed !== anchor.id) {
      step.failed += 1;
      failures.push({
        kind: anchor.kind,
        id: anchor.id,
        reason: RECORD_MISMATCH,
      });
      refusal = RECORD_MISMATCH;
      break;
    }

    if (parsed.data.expired) {
      step.expired += 1;
    } else if (parsed.data.referenced) {
      step.referenced += 1;
    } else {
      step.skipped += 1;

      if (parsed.data.busy) {
        busy += 1;
      }
    }
  }

  return withRefusal(
    {
      listed: anchors.length,
      ...step,
      failures,
      remaining:
        auditEvents.length > page ||
        runSummaries.length > page ||
        attempted < anchors.length ||
        step.failed > 0 ||
        busy > 0 ||
        refusal !== undefined,
    },
    refusal,
  );
}

export async function expireEveUnownedRetentionRecords(
  input: RetentionClientInput & {
    limit: number;
  },
): Promise<EveRetentionUnownedStep> {
  const { data, error } = await call(
    input,
    "expire_eve_unowned_retention_records",
    "platform_eve_retention_expire_unowned",
    { p_limit: pageOf(input.limit, RECORD_PAGE_MAX) },
  );

  if (error) {
    throw new Error(error.message);
  }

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
    busy: z.boolean().optional(),
  }),
]);

async function launchManifests(
  input: RetentionClientInput & {
    limit: number;
  },
) {
  const listed = await call(
    input,
    "expired_eve_launch_manifests",
    "platform_eve_retention_list_expired_manifests",
    { p_limit: input.limit },
  );

  if (listed.error) {
    throw new Error(listed.error.message);
  }

  let removed = 0;

  for (const manifest of listedManifestsSchema.parse(listed.data ?? [])) {
    const { data, error } = await call(
      input,
      "expire_eve_launch_manifest",
      "platform_eve_retention_expire_manifest",
      { p_manifest_id: manifest.id },
    );

    if (error) {
      throw new Error(error.message);
    }

    const answer = manifestAnswerSchema.parse(data);

    if ("outcome" in answer) {
      continue;
    }

    if (
      answer.tenant_id !== manifest.tenant_id ||
      answer.manifest_id !== manifest.id
    ) {
      throw new Error(
        "Retention launch manifest expiry answered for another organization.",
      );
    }

    if (!answer.busy && answer.removed) {
      removed += 1;
    }
  }

  return removed;
}

export async function runEveRetentionSteps(
  input: RetentionClientInput & {
    limit: number;
  },
): Promise<EveRetentionRun> {
  const failedSteps: EveRetentionRunStep[] = [];
  const stepErrors: Partial<Record<EveRetentionRunStep, string>> = {};

  const attempt = async <T>(
    step: EveRetentionRunStep,
    run: () => Promise<T>,
    failed: (value: T) => boolean = () => false,
  ): Promise<T | null> => {
    let value: T | null = null;

    try {
      value = await run();
    } catch (error) {
      stepErrors[step] =
        error instanceof Error ? error.message : "The step failed.";
    }

    const refusal =
      isPlainObject(value) && "refusal" in value && isString(value.refusal)
        ? value.refusal
        : undefined;

    if (refusal !== undefined) {
      stepErrors[step] = refusal;
    }

    if (value === null || failed(value) || refusal !== undefined) {
      failedSteps.push(step);
    }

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
