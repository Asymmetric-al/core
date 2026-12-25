import { NonRetriableError } from "inngest";

import type { ChunkWork } from "../../workflows/chunk-job";
import { createTelemetry, identifier } from "./telemetry";
import type { SafeFacts, TelemetryPorts } from "./telemetry";

export async function runImportsStep<T>(
  facts: SafeFacts,
  step: () => Promise<T>,
  ports?: TelemetryPorts,
): Promise<T> {
  try {
    return await step();
  } catch (error) {
    const code = createTelemetry(ports).reportFailure("job_step_failed", {
      error,
      facts,
    });

    throw error instanceof Error && error.name === "NonRetriableError"
      ? new NonRetriableError(code)
      : new Error(code);
  }
}

export const chunkFacts = (work: ChunkWork) =>
  ({
    tenantId: identifier(work.tenantId),
    requestId: identifier(work.dispatchRequestId),
    chunk: work.chunk,
  }) satisfies SafeFacts;

export async function usable<Answer>(
  work: ChunkWork,
  answer: Answer | "authority_lost" | "lease_lost" | "refused",
): Promise<Answer> {
  if (answer === "lease_lost") {
    await work.renew();

    throw new Error("unexpected_failure");
  }

  if (answer === "refused" || answer === "authority_lost") {
    throw new NonRetriableError("job_request_refused");
  }

  return answer;
}
