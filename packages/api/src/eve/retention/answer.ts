import { z } from "zod";

import {
  EVE_ARTIFACT_KINDS,
  EVE_RETENTION_HOLD_TYPES,
  EVE_RETENTION_SCOPE_TYPES,
} from "./types";

const category = z.object({
  category: z.string(),
  retentionDays: z.number(),
  metadataOnly: z.boolean(),
  description: z.string(),
});

const artifact = z.object({
  id: z.string(),
  runId: z.string().optional(),
  category: z.string(),
  artifactKind: z.enum(EVE_ARTIFACT_KINDS),
  redactedSummary: z.string(),
  contentType: z.string().optional(),
  byteSize: z.number().optional(),
  sha256: z.string().optional(),
  status: z.enum(["upload_pending", "available", "delete_pending", "expired"]),
  expiresAt: z.string(),
  createdAt: z.string(),
});

const hold = z.object({
  id: z.string(),
  holdType: z.enum(EVE_RETENTION_HOLD_TYPES),
  scopeType: z.enum(EVE_RETENTION_SCOPE_TYPES),
  targetId: z.string(),
  reason: z.string(),
  status: z.enum(["active", "cleared"]),
  createdAt: z.string(),
  clearedAt: z.string().optional(),
});

const lifecycleEvent = z.object({
  id: z.string(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  detail: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});

export const eveRetentionAnswerSchema = z.object({
  categories: z.array(category),
  artifacts: z.array(artifact),
  holds: z.array(hold),
  lifecycle: z.array(lifecycleEvent),
  requestId: z.string(),
});

export type EveRetentionAnswer = z.infer<typeof eveRetentionAnswerSchema>;

export const eveRetentionClearAnswerSchema = z.object({
  result: z.object({ cleared: z.literal(true) }),
  requestId: z.string(),
});

export type EveRetentionClearAnswer = z.infer<
  typeof eveRetentionClearAnswerSchema
>;

export const eveRetentionHoldAnswerSchema = z.object({
  result: z.object({ holdId: z.string() }),
  requestId: z.string(),
});

export type EveRetentionHoldAnswer = z.infer<
  typeof eveRetentionHoldAnswerSchema
>;

export const eveRetentionDownloadAnswerSchema = z.object({
  result: z.object({
    downloadUrl: z.url({ protocol: /^https?$/ }),
    expiresInSeconds: z.number().int().positive(),
  }),
  requestId: z.string(),
});

export type EveRetentionDownloadAnswer = z.infer<
  typeof eveRetentionDownloadAnswerSchema
>;

const RUN_STEPS = [
  "artifacts",
  "records",
  "unowned_records",
  "notification_records",
  "launch_manifests",
] as const;

type RunStep = (typeof RUN_STEPS)[number];

const RUN_STEP_NAMES = {
  artifacts: "replay artifacts",
  records: "audit events and run summaries",
  unowned_records: "records of no organization",
  notification_records: "notification records",
  launch_manifests: "launch manifests",
} as const satisfies Record<RunStep, string>;

export function incompleteRunMessage(steps: readonly RunStep[]) {
  return `The retention run did not finish every step: ${steps
    .map((step) => RUN_STEP_NAMES[step])
    .join(", ")}.`;
}

const runStep = z.enum(RUN_STEPS);

const expiryRun = z.object({
  claimedArtifacts: z.number(),
  expiredArtifacts: z.number(),
});

export const eveRetentionExpiryAnswerSchema = z.object({
  result: expiryRun.extend({ failedSteps: z.array(runStep).length(0) }),
  requestId: z.string(),
});

export type EveRetentionExpiryAnswer = z.infer<
  typeof eveRetentionExpiryAnswerSchema
>;

export const eveRetentionIncompleteRunAnswerSchema = z.object({
  error: z.string(),
  result: expiryRun.extend({ failedSteps: z.array(runStep).min(1) }),
  requestId: z.string(),
});

export type EveRetentionIncompleteRunAnswer = z.infer<
  typeof eveRetentionIncompleteRunAnswerSchema
>;
