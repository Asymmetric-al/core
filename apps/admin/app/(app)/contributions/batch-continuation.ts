import { z } from "zod";

import type { ContributionBatchApiResponse } from "@asym/api/admin/contribution-batches";

import {
  routeRefusal,
  UnknownOutcomeError,
} from "@/features/mission-control/route-answer";

export type { ContributionBatchApiResponse as ContributionBatchResponse } from "@asym/api/admin/contribution-batches";

export const MAX_CONTRIBUTION_BATCH_RECORDS = 1000;

export const CONTRIBUTION_BATCH_REQUEST_DEADLINE_MS = 120_000;

export const BULK_RECEIPT_CREATE_UNKNOWN =
  "The receipt batch may have been made, and some receipts may have been queued, but its answer couldn’t be read. Send again to continue the same batch: no second batch is made.";

const contributionBatchStatusSchema = z.enum([
  "running",
  "complete",
  "complete_with_issues",
  "failed",
  "cancelled",
]);

const contributionBatchExecutionModeSchema = z.enum([
  "immediate",
  "background",
]);

const contributionBatchSummarySchema = z.looseObject({
  processed: z.number(),
  succeeded: z.number(),
  skipped: z.number(),
  failed: z.number(),
  followUpTasksCreated: z.number(),
});

const contributionBatchApiResponseSchema = z.looseObject({
  batch: z.looseObject({
    replayed: z.boolean().optional(),
    id: z.string().nullish(),
    status: contributionBatchStatusSchema,
    executionMode: contributionBatchExecutionModeSchema.optional(),
    summary: contributionBatchSummarySchema,
  }),
});

type BatchResponsePayload =
  | object
  | string
  | number
  | boolean
  | null
  | undefined;

interface BatchResponseLike {
  ok: boolean;
  status?: number;
  headers?: { get: (name: string) => string | null };
  json: () => Promise<BatchResponsePayload>;
}

export async function readContributionBatchResponse(
  response: BatchResponseLike,
  unknownMessage: string,
): Promise<ContributionBatchApiResponse> {
  const body = await response.json().catch(() => null);

  if (!response.ok) {
    const refusal = routeRefusal(response, body);

    if (refusal === null) {
      throw new UnknownOutcomeError(unknownMessage);
    }

    throw new Error(refusal);
  }

  const parsed = contributionBatchApiResponseSchema.safeParse(body);

  if (!parsed.success) {
    throw new UnknownOutcomeError(unknownMessage);
  }

  return parsed.data;
}

type BatchSend = (signal: AbortSignal) => Promise<BatchResponseLike>;

export async function sendContributionBatchRequest(
  send: BatchSend,
  unknownMessage: string,
): Promise<ContributionBatchApiResponse> {
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      deadline.abort();
      reject(new UnknownOutcomeError(unknownMessage));
    }, CONTRIBUTION_BATCH_REQUEST_DEADLINE_MS);
  });

  const answered = (async () => {
    let response: BatchResponseLike;

    try {
      response = await send(deadline.signal);
    } catch {
      throw new UnknownOutcomeError(unknownMessage);
    }

    return await readContributionBatchResponse(response, unknownMessage);
  })();

  try {
    return await Promise.race([answered, expired]);
  } finally {
    clearTimeout(timer);
  }
}

export async function createContributionBatch(
  send: BatchSend,
): Promise<ContributionBatchApiResponse> {
  const created = await sendContributionBatchRequest(
    send,
    BULK_RECEIPT_CREATE_UNKNOWN,
  );

  if (created.batch.status === "running") {
    throw new UnknownOutcomeError(BULK_RECEIPT_CREATE_UNKNOWN);
  }

  return created;
}
