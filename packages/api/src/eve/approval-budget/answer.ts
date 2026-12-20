import { z } from "zod";

import {
  EVE_APPROVAL_MODES,
  EVE_BUDGET_SCOPE_TYPES,
  EVE_POLICY_ACTION_IDS,
  EVE_RECORDED_TRUST_ZONES,
  EVE_RECORDED_WRITE_CLASSES,
  EVE_TRUST_ZONES,
  EVE_WRITE_CLASSES,
} from "./types";

const approval = z.object({
  actionId: z.string(),
  approvalLevel: z.enum(["strict", "zone"]),
  createdAt: z.string(),
  expiresAt: z.string(),
  id: z.string(),
  status: z.enum(["approved", "denied", "pending", "used"]),
  targetKey: z.string(),
  trustZone: z.enum(EVE_TRUST_ZONES),
});

const budget = z.object({
  additionalInputTokens: z.number(),
  additionalOutputTokens: z.number(),
  additionalRequests: z.number(),
  additionalUsdMicros: z.number(),
  id: z.string(),
  maxInputTokens: z.number(),
  maxOutputTokens: z.number(),
  maxRequests: z.number(),
  maxUsdMicros: z.number(),
  overrideIds: z.array(z.string()),
  scopeId: z.string(),
  scopeType: z.enum(EVE_BUDGET_SCOPE_TYPES),
  usedInputTokens: z.number(),
  usedOutputTokens: z.number(),
  usedRequests: z.number(),
  usedUsdMicros: z.number(),
  windowEndsAt: z.string().optional(),
  windowSeconds: z.number(),
});

const catalogEntry = z.object({
  actionId: z.enum(EVE_POLICY_ACTION_IDS),
  budgetScopeId: z.string(),
  budgetScopeType: z.enum(EVE_BUDGET_SCOPE_TYPES),
  domain: z.enum(["active_runs", "dynamic_workflows", "production_writes"]),
  inputTokenCost: z.number(),
  outputTokenCost: z.number(),
  requestCost: z.number(),
  trustZone: z.enum(EVE_TRUST_ZONES),
  usdMicrosCost: z.number(),
  writeClass: z.enum(EVE_WRITE_CLASSES),
});

const decision = z.object({
  actionId: z.string(),
  createdAt: z.string(),
  decision: z.enum(["allow", "deny", "pause", "override"]),
  id: z.string(),
  reason: z.string(),
  targetKey: z.string(),
  trustZone: z.enum(EVE_RECORDED_TRUST_ZONES),
  writeClass: z.enum(EVE_RECORDED_WRITE_CLASSES),
});

const policy = z.object({
  operationalMode: z.enum(EVE_APPROVAL_MODES),
  trustZone: z.enum(EVE_TRUST_ZONES),
  updatedAt: z.string(),
});

export const eveApprovalBudgetAnswerSchema = z.object({
  approvals: z.array(approval),
  budgets: z.array(budget),
  catalog: z.array(catalogEntry),
  decisions: z.array(decision),
  policies: z.array(policy),
  mutation: z
    .object({
      action: z.enum([
        "execute",
        "request_approval",
        "decide_approval",
        "override_budget",
      ]),
      result: z.unknown(),
    })
    .optional(),
  requestId: z.string(),
});

export type EveApprovalBudgetWrite =
  | { action: "execute"; actionId: string }
  | { action: "request_approval" }
  | { action: "decide_approval" }
  | { action: "override_budget"; overrideId: string };

function writeResult(write: EveApprovalBudgetWrite) {
  switch (write.action) {
    case "execute": {
      return z.object({
        actionId: z.literal(write.actionId),
        decision: z.enum(["allow", "deny", "pause"]),
        reason: z.string(),
      });
    }

    case "request_approval": {
      return z.object({ approvalId: z.string() });
    }

    case "decide_approval": {
      return z.object({ decided: z.literal(true) });
    }

    case "override_budget": {
      return z.object({ overrideId: z.literal(write.overrideId) });
    }

    default: {
      const unreachable: never = write;

      throw new Error(
        `Unsupported approval budget write: ${String(unreachable)}`,
      );
    }
  }
}

export function eveApprovalBudgetReceiptSchema(write: EveApprovalBudgetWrite) {
  return eveApprovalBudgetAnswerSchema.extend({
    mutation: z.object({
      action: z.literal(write.action),
      result: writeResult(write),
    }),
  });
}

export type EveApprovalBudgetAnswer = z.infer<
  typeof eveApprovalBudgetAnswerSchema
>;
