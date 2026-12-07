import { z } from "zod";

import {
  EVE_ENGINEERING_FINDING_SEVERITIES,
  EVE_ENGINEERING_FINDING_STATUSES,
  EVE_ENGINEERING_MONITOR_TYPES,
} from "./types";

const severity = z.enum(EVE_ENGINEERING_FINDING_SEVERITIES);

const config = z.object({
  id: z.string(),
  tenantId: z.string(),
  type: z.enum(EVE_ENGINEERING_MONITOR_TYPES),
  enabled: z.boolean(),
  paused: z.boolean(),
  source: z.enum(["event", "schedule"]),
  schedule: z.string(),
  threshold: z.record(
    z.string(),
    z.union([z.number(), z.string(), z.boolean()]),
  ),
  severityRules: z.record(z.string(), severity),
  destinationPolicy: z.object({
    kind: z.enum(["comment", "issue", "none"]),
    minimumSeverity: severity,
  }),
  owner: z.string(),
  repoOwner: z.literal("Asymmetric-al"),
  repoName: z.literal("core"),
  dedupeWindowSeconds: z.number(),
  freshnessWindowSeconds: z.number(),
  policyVersion: z.number(),
  checkpoint: z.string().optional(),
  nextRunAt: z.string(),
  leaseToken: z.string().optional(),
});

const finding = z.object({
  id: z.string(),
  tenantId: z.string(),
  monitorId: z.string(),
  runId: z.string(),
  signalType: z.enum(EVE_ENGINEERING_MONITOR_TYPES),
  targetId: z.string(),
  targetRevision: z.string(),
  firstObservedAt: z.string(),
  lastObservedAt: z.string(),
  severity,
  status: z.enum(EVE_ENGINEERING_FINDING_STATUSES),
  dedupeKey: z.string(),
  policyVersion: z.number(),
  safeEvidence: z.record(z.string(), z.unknown()),
  decisionSummary: z.string(),
  observationCount: z.number(),
});

const run = z.object({
  id: z.string(),
  monitorId: z.string(),
  status: z.enum(["blocked", "failed", "running", "succeeded", "suppressed"]),
  reason: z.string().optional(),
  findingCount: z.number(),
  startedAt: z.string(),
  completedAt: z.string().optional(),
});

export const eveEngineeringMonitorsAnswerSchema = z.object({
  configs: z.array(config),
  findings: z.array(finding),
  recentRuns: z.array(run),
  requestId: z.string(),
});

export type EveEngineeringMonitorsAnswer = z.infer<
  typeof eveEngineeringMonitorsAnswerSchema
>;
