import { z } from "zod";

import type {
  ContributionBatchApiResponse,
  ContributionBatchNextAction,
} from "@asym/api/admin/contribution-batches";

import {
  routeRefusal,
  UnknownOutcomeError,
} from "@/features/mission-control/route-answer";

export type {
  ContributionBatchApiResponse as ContributionBatchResponse,
  ContributionBatchNextAction,
} from "@asym/api/admin/contribution-batches";

export const MAX_CONTRIBUTION_BATCH_PROCESS_REQUESTS = 50;

export const MAX_CONTRIBUTION_BATCH_RECORDS = 1000;

export const CONTRIBUTION_BATCH_REQUEST_DEADLINE_MS = 120_000;

export const BULK_RECEIPT_CREATE_UNKNOWN =
  "The receipt batch may have been made, and some receipts may have been sent, but its answer couldn’t be read. Send again to continue the same batch: no second batch is made.";

export const BULK_RECEIPT_PROCESS_UNKNOWN =
  "Some receipts in this batch may have been sent, but its answer couldn’t be read. Send again to continue the same batch.";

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

const contributionBatchNextActionSchema = z.looseObject({
  method: z.literal("POST"),
  href: z
    .string()
    .regex(/^\/api\/admin\/contribution-batches\/[^/?#]+\/process$/),
});

const contributionBatchApiResponseSchema = z.looseObject({
  batch: z.looseObject({
    id: z.string().nullish(),
    status: contributionBatchStatusSchema,
    executionMode: contributionBatchExecutionModeSchema.optional(),
    summary: contributionBatchSummarySchema,
  }),
  nextAction: contributionBatchNextActionSchema.nullish(),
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

/**
 * How each process step is sent: the own-API wrapper (`ownApiFetch`) in the
 * app, so every step carries the document's tenant and assignment as the
 * first POST does (WP2b, AL-2675); a fake in tests. Typed to the wrapper's
 * own signature. The global `fetch` is never passed here: a step sent on it
 * names no tenant, and the process route's resolver refuses a person in two
 * organizations.
 */
type BatchFetcher = (
  path: string,
  init?: RequestInit,
) => Promise<BatchResponseLike>;

function isContributionBatchNextAction(
  value: ContributionBatchNextAction,
): boolean {
  return contributionBatchNextActionSchema.safeParse(value).success;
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

  if (created.batch.status === "running" && !created.nextAction) {
    throw new UnknownOutcomeError(BULK_RECEIPT_CREATE_UNKNOWN);
  }

  return created;
}

export async function continueContributionBatch(input: {
  initialResponse: ContributionBatchApiResponse;
  fetcher: BatchFetcher;
  maxProcessRequests?: number;
  onProgress?: (batch: ContributionBatchApiResponse["batch"]) => void;
  onContinuationAction?: (action: ContributionBatchNextAction) => void;
}): Promise<ContributionBatchApiResponse> {
  let currentResponse = input.initialResponse;
  let continuationAction = currentResponse.nextAction ?? null;

  const maxProcessRequests =
    input.maxProcessRequests ?? MAX_CONTRIBUTION_BATCH_PROCESS_REQUESTS;

  input.onProgress?.(currentResponse.batch);

  if (currentResponse.batch.status !== "running") {
    return currentResponse;
  }

  if (!continuationAction) {
    throw new Error(
      "The running contribution batch did not provide a continuation action.",
    );
  }

  if (!isContributionBatchNextAction(continuationAction)) {
    throw new Error(
      "The contribution batch returned an invalid continuation action.",
    );
  }

  for (
    let requestCount = 0;
    requestCount < maxProcessRequests;
    requestCount += 1
  ) {
    input.onContinuationAction?.(continuationAction);
    const action = continuationAction;
    currentResponse = await sendContributionBatchRequest(
      (signal) => input.fetcher(action.href, { method: action.method, signal }),
      BULK_RECEIPT_PROCESS_UNKNOWN,
    );
    input.onProgress?.(currentResponse.batch);

    if (currentResponse.batch.status !== "running") {
      return currentResponse;
    }

    const returnedAction = currentResponse.nextAction;

    if (returnedAction) {
      if (!isContributionBatchNextAction(returnedAction)) {
        throw new Error(
          "The contribution batch returned an invalid continuation action.",
        );
      }

      continuationAction = returnedAction;
    }
  }

  input.onContinuationAction?.(continuationAction);
  throw new Error(
    `Contribution batch processing paused after ${maxProcessRequests} process requests. Retry to continue the same batch.`,
  );
}
