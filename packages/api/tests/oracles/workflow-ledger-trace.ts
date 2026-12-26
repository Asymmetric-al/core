import { z } from "zod";

import type { FixtureRow } from "./workflow-ledger-rows";
import type { WorkflowDispatchInput } from "../../src/workflows/dispatch";

const rowSchema: z.ZodType<FixtureRow> = z.strictObject({
  id: z.string(),
  tenant_id: z.string(),
  product_area: z.string(),
  workflow_name: z.string(),
  subject_type: z.string(),
  subject_id: z.string(),
  idempotency_key: z.string(),
  schema_version: z.number(),
  status: z.enum([
    "pending",
    "processing",
    "dispatched",
    "failed",
    "dead_letter",
  ]),
  dispatch_attempts: z.number(),
  next_attempt_at: z.string(),
  last_error_code: z.json(),
  last_error_message: z.json(),
  event_ids: z.array(z.string()),
  context: z.json(),
  dispatched_at: z.string().nullable(),
  dead_letter_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const inputSchema: z.ZodType<WorkflowDispatchInput> = z.strictObject({
  name: z.string(),
  dedupeId: z.string().optional(),
  envelope: z.strictObject({
    tenantId: z.string(),
    workflowName: z.string(),
    schemaVersion: z.literal(1),
    subject: z.strictObject({ type: z.string(), id: z.string() }),
    dispatchRequestId: z.string().optional(),
    context: z
      .record(
        z.string(),
        z.union([z.string(), z.number(), z.boolean(), z.null()]),
      )
      .optional(),
  }),
});

const callSchema = z.strictObject({
  input: inputSchema,
  row: rowSchema.nullable(),
  claimed: z.boolean(),
  afterFailedRead: z.boolean(),
  send: z.enum(["accept", "refuse", "throw"]),
  ids: z.array(z.string()),
});

const answerSchema = z.strictObject({
  id: z.string().optional(),
  tenant: z.string().optional(),
  key: z.string().optional(),
  ids: z.array(z.string()).optional(),
  status: z.string().optional(),
  outcome: z.string().optional(),
  error: z.string().nullish(),
  diagnostics: z
    .strictObject({
      code: z.string().nullish(),
      message: z.string().nullish(),
    })
    .optional(),
});

const writeSchema: z.ZodType<object> = z.looseObject({});

const stepSchema = z.strictObject({
  rows: z.array(rowSchema),
  at: z.number(),
  remainingClaims: z.array(z.string()),
  readTenants: z.array(z.string()),
  storageFailed: z.boolean(),
  failureOperation: z.string().nullable(),
  thrown: z.string().nullable(),
  validationRejected: z.boolean(),
  scanAnswer: z.unknown(),
  reported: z.array(z.string()).nullable(),
  rivalDelivery: z.string().nullable(),
  awaitedRetries: z.array(z.string()),
  movedElsewhere: z.boolean(),
  movedBeforeWrites: z.array(z.enum(["refuse", "park"])),
  returnedContext: z.unknown(),
  calls: z.array(callSchema),
  writes: z.array(writeSchema),
  answer: answerSchema.nullable(),
});

export const runSchema = z.strictObject({
  steps: z.array(stepSchema),
  crash: z.string().optional(),
});

export type Call = z.infer<typeof callSchema>;

export type Step = z.infer<typeof stepSchema>;

export type Run = z.infer<typeof runSchema>;
