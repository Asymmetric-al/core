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

export const workflowSummariesAnswerSchema = z.object({
  summaries: z.array(workflowSummaryRowSchema),
  routingUnavailable: z.literal(true).optional(),
  counts: z.object({ urgent: count, visible: count }),
});

export type WorkflowSummaryRowAnswer = z.infer<typeof workflowSummaryRowSchema>;

export type WorkflowSummariesAnswer = z.infer<
  typeof workflowSummariesAnswerSchema
>;
