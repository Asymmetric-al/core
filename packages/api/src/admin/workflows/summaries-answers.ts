import { z } from "zod";

import { WORKFLOW_NOTIFICATION_LEVELS } from "../../workflows/notification-policy";

const count = z.number().int().nonnegative();

export const workflowSummaryRowSchema = z.object({
  dispatchRequestId: z.string(),
  productArea: z.string(),
  workflowName: z.string(),
  subjectType: z.string(),
  subjectId: z.string(),
  state: z.string(),
  routingReviewPending: z.literal(true).optional(),
  attempts: count,
  lastErrorCode: z.string().nullable(),
  createdAt: z.string(),
  dispatchedAt: z.string().nullable(),
  notification: z.object({
    level: z.enum(WORKFLOW_NOTIFICATION_LEVELS),
    reason: z.string(),
  }),
});

const inboundProcessingIssue = z.object({
  inboundEmailRowId: z.guid(),
  failedDispatchRequestId: z.guid(),
  kind: z.enum(["body", "routing"]),
});

export type InboundProcessingIssue = z.infer<typeof inboundProcessingIssue>;

export const workflowSummariesAnswerSchema = z.object({
  inboundRecovery: z
    .object({
      tenantId: z.string().min(1),
      issues: z.array(inboundProcessingIssue),
    })
    .optional(),
  summaries: z.array(workflowSummaryRowSchema),
  routingUnavailable: z.literal(true).optional(),
  recoveryUnavailable: z.literal(true).optional(),
  counts: z.object({ urgent: count, visible: count }),
});

export type WorkflowSummaryRowAnswer = z.infer<typeof workflowSummaryRowSchema>;

export type WorkflowSummariesAnswer = z.infer<
  typeof workflowSummariesAnswerSchema
>;
