import type {
  ContributionBatchApiResponse,
  ContributionBatchNextAction,
  ContributionBatchStatus,
  ContributionBatchSummary,
} from "@asym/api/admin/contribution-batches";

import {
  readRefusalError,
  UnknownOutcomeError,
} from "@/features/mission-control/route-answer";

export type {
  ContributionBatchApiResponse as ContributionBatchResponse,
  ContributionBatchNextAction,
};

export const MAX_CONTRIBUTION_BATCH_PROCESS_REQUESTS = 50;

export const BULK_RECEIPT_CREATE_UNKNOWN =
  "The receipt batch may have been made, and some receipts may have been sent, but its answer couldn’t be read. Send again to continue the same batch: no second batch is made.";

export const BULK_RECEIPT_PROCESS_UNKNOWN =
  "Some receipts in this batch may have been sent, but its answer couldn’t be read. Send again to continue the same batch.";

const contributionBatchStatuses: Record<ContributionBatchStatus, true> = {
  running: true,
  complete: true,
  complete_with_issues: true,
  failed: true,
  cancelled: true,
};

interface BatchResponseLike {
  ok: boolean;
  status?: number;
  json: () => Promise<unknown>;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isContributionBatchStatus(
  value: unknown,
): value is ContributionBatchStatus {
  return (
    typeof value === "string" && Object.hasOwn(contributionBatchStatuses, value)
  );
}

function isContributionBatchSummary(
  value: unknown,
): value is ContributionBatchSummary {
  if (!isRecord(value)) {
    return false;
  }

  return [
    "processed",
    "succeeded",
    "skipped",
    "failed",
    "followUpTasksCreated",
  ].every((key) => typeof value[key] === "number");
}

function isContributionBatchNextAction(
  value: unknown,
): value is ContributionBatchNextAction {
  return (
    isRecord(value) &&
    value.method === "POST" &&
    typeof value.href === "string" &&
    /^\/api\/admin\/contribution-batches\/[^/?#]+\/process$/.test(value.href)
  );
}

function parseContributionBatchResponse(
  value: unknown,
): ContributionBatchApiResponse | null {
  if (!isRecord(value) || !isRecord(value.batch)) {
    return null;
  }

  const { batch } = value;
  if (
    !isContributionBatchStatus(batch.status) ||
    !isContributionBatchSummary(batch.summary)
  ) {
    return null;
  }

  const nextAction = value.nextAction;
  if (
    nextAction !== undefined &&
    nextAction !== null &&
    !isContributionBatchNextAction(nextAction)
  ) {
    return null;
  }

  return value as unknown as ContributionBatchApiResponse;
}

function outcomeUnknown(status: number | undefined, body: unknown): boolean {
  return (
    body === null || status === 408 || (status !== undefined && status >= 500)
  );
}

export async function readContributionBatchResponse(
  response: BatchResponseLike,
  unknownMessage: string,
): Promise<ContributionBatchApiResponse> {
  const body = await response.json().catch(() => null);

  if (!response.ok) {
    const refusal = readRefusalError(body);
    if (outcomeUnknown(response.status, body) || refusal === null) {
      throw new UnknownOutcomeError(unknownMessage);
    }
    throw new Error(refusal);
  }

  const parsed = parseContributionBatchResponse(body);
  if (!parsed) {
    throw new UnknownOutcomeError(unknownMessage);
  }

  return parsed;
}

export async function sendContributionBatchRequest(
  send: () => Promise<BatchResponseLike>,
  unknownMessage: string,
): Promise<ContributionBatchApiResponse> {
  let response: BatchResponseLike;
  try {
    response = await send();
  } catch {
    throw new UnknownOutcomeError(unknownMessage);
  }
  return readContributionBatchResponse(response, unknownMessage);
}

export async function createContributionBatch(
  send: () => Promise<BatchResponseLike>,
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
      () => input.fetcher(action.href, { method: action.method }),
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
