import { z } from "zod";

import { eveModelPolicyDocumentSchema } from "./schema";
import {
  EVE_MODEL_POLICY_EVAL_STATUSES,
  EVE_MODEL_POLICY_STATUSES,
} from "./types";

const evaluation = z.object({
  checks: z.array(
    z.object({ id: z.string(), message: z.string(), passed: z.boolean() }),
  ),
  evaluatedAt: z.string(),
  status: z.enum(["passed", "failed"]),
});

const policyRecord = z.object({
  activatedAt: z.string().optional(),
  createdAt: z.string(),
  createdByProfileId: z.string(),
  evalStatus: z.enum(EVE_MODEL_POLICY_EVAL_STATUSES),
  evalSummary: evaluation.optional(),
  evaluatedAt: z.string().optional(),
  id: z.string(),
  policy: eveModelPolicyDocumentSchema,
  policyHash: z.string(),
  previousPolicyId: z.string().optional(),
  status: z.enum(EVE_MODEL_POLICY_STATUSES),
  version: z.number(),
});

const budgetOverride = z.object({
  additionalInputTokens: z.number(),
  additionalOutputTokens: z.number(),
  additionalRequests: z.number(),
  additionalUsdMicros: z.number(),
  createdAt: z.string(),
  expiresAt: z.string(),
  id: z.string(),
  policyId: z.string(),
  reason: z.string(),
  scopeId: z.string(),
  scopeType: z.enum(["role", "subagent"]),
});

export const eveModelPolicyAnswerSchema = z.object({
  activePolicy: policyRecord.optional(),
  budgetOverrides: z.array(budgetOverride),
  canManage: z.boolean(),
  nextBeforeVersion: z.number().int().positive().optional(),
  policies: z.array(policyRecord),
  mutation: z
    .object({
      action: z.enum([
        "draft",
        "evaluate",
        "activate",
        "rollback",
        "override_budget",
      ]),
      overrideId: z.string().optional(),
      policyId: z.string().optional(),
    })
    .optional(),
  requestId: z.string(),
});

export const eveModelPolicyVersionsAnswerSchema = z.object({
  nextBeforeVersion: z.number().int().positive().optional(),
  policies: z.array(policyRecord),
  requestId: z.string(),
});

export type EveModelPolicyVersionsAnswer = z.infer<
  typeof eveModelPolicyVersionsAnswerSchema
>;

export type EveModelPolicyWrite =
  | { action: "draft" | "evaluate" | "activate" | "rollback" }
  | { action: "override_budget"; overrideId: string };

function writeReceipt(write: EveModelPolicyWrite) {
  switch (write.action) {
    case "draft": {
      return z.object({ action: z.literal("draft"), policyId: z.string() });
    }

    case "override_budget": {
      return z.object({
        action: z.literal("override_budget"),
        overrideId: z.literal(write.overrideId),
      });
    }

    case "evaluate":
    case "activate":
    case "rollback": {
      return z.object({ action: z.literal(write.action) });
    }

    default: {
      const unreachable: never = write;

      throw new Error(`Unsupported model policy write: ${String(unreachable)}`);
    }
  }
}

export function eveModelPolicyReceiptSchema(write: EveModelPolicyWrite) {
  return eveModelPolicyAnswerSchema.extend({ mutation: writeReceipt(write) });
}

export type EveModelPolicyAnswer = z.infer<typeof eveModelPolicyAnswerSchema>;
