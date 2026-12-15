import { z } from "zod";

import {
  EVE_KILL_SWITCH_KEYS,
  EVE_POLICY_STATUSES,
  eveKillSwitchStateSchema,
} from "./types";
import { EVE_AUDIT_IDENTITY_MODES, EVE_AUDIT_RESULTS } from "../audit/types";

import type { Json } from "@asym/database/types";

const jsonValueSchema: z.ZodType<Json> = z.json();

const runStatus = z.enum([
  "completed",
  "failed",
  "skipped",
  "started",
  "stopped",
]);

export const eveGovernanceSnapshotSchema = z.object({
  source: z.enum(["missing", "persisted"]),
  releaseEnabled: z.boolean(),
  emergencyOff: z.boolean(),
  killSwitchState: eveKillSwitchStateSchema,
  policyStatus: z.enum(EVE_POLICY_STATUSES),
  policySummary: z.string().optional(),
  stateVersion: z.number(),
  updatedAt: z.string(),
});

const runSummary = z.object({
  id: z.string(),
  action: z.string(),
  target: z.string().optional(),
  decision: z.enum(["allowed", "blocked"]),
  reason: z.string(),
  status: runStatus,
  updatedAt: z.string(),
});

const auditEvent = z.object({
  id: z.string(),
  runId: z.string().optional(),
  tenantId: z.string().optional(),
  actorId: z.string(),
  actorProfileId: z.string().optional(),
  actorRole: z.string().optional(),
  identityMode: z.enum(EVE_AUDIT_IDENTITY_MODES),
  initiatorType: z.string(),
  initiatorId: z.string(),
  policyId: z.string(),
  policyStatus: z.string(),
  governanceStateVersion: z.number().optional(),
  action: z.string(),
  target: z.string().optional(),
  result: z.enum(EVE_AUDIT_RESULTS),
  toolName: z.string().optional(),
  subagentName: z.string().optional(),
  modelRole: z.string(),
  evidenceSummary: z.string(),
  changeSummary: z.string(),
  decisionSummary: z.string(),
  debugMetadata: z.record(z.string(), jsonValueSchema),
  redactionVersion: z.literal("eve-audit-v1"),
  createdAt: z.string(),
});

const killSwitchMutation = z.object({
  auditId: z.string(),
  changed: z.boolean(),
  enabled: z.boolean(),
  killSwitchState: eveKillSwitchStateSchema,
  stateVersion: z.number(),
  switchKey: z.enum(EVE_KILL_SWITCH_KEYS),
  updatedAt: z.string(),
});

export const eveGovernanceAnswerSchema = z.object({
  system: eveGovernanceSnapshotSchema,
  recentRuns: z.array(runSummary),
  auditHistory: z.array(auditEvent),
  requestId: z.string(),
});

export const eveKillSwitchAnswerSchema = eveGovernanceAnswerSchema.extend({
  mutation: killSwitchMutation,
});

export function eveKillSwitchReceiptSchema(write: {
  switchKey: (typeof EVE_KILL_SWITCH_KEYS)[number];
  enabled: boolean;
}) {
  return eveGovernanceAnswerSchema.extend({
    mutation: killSwitchMutation.extend({
      switchKey: z.literal(write.switchKey),
      enabled: z.literal(write.enabled),
    }),
  });
}

export type EveGovernanceAnswer = z.infer<typeof eveGovernanceAnswerSchema>;

export type EveKillSwitchAnswer = z.infer<typeof eveKillSwitchAnswerSchema>;
