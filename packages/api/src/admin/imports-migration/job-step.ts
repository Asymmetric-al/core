import { NonRetriableError } from "inngest";

import type { ChunkWork } from "../../workflows/chunk-job";
import { createTelemetry, identifier } from "./telemetry";
import type { SafeFacts, SystemJob, TelemetryPorts } from "./telemetry";

export async function runImportsStep<T>(
  facts: SafeFacts,
  step: () => Promise<T>,
  ports?: TelemetryPorts,
  { systemJob }: { readonly systemJob?: SystemJob } = {},
): Promise<T> {
  try {
    return await step();
  } catch (error) {
    const telemetry = createTelemetry(ports);
    const failure = { error, facts };

    const code =
      systemJob === undefined
        ? telemetry.reportFailure("job_step_failed", failure)
        : telemetry.reportFault("job_step_failed", failure, systemJob);

    throw error instanceof Error && error.name === "NonRetriableError"
      ? new NonRetriableError(code)
      : new Error(code);
  }
}

export class LeaseLostError extends Error {
  override readonly name = "LeaseLostError";
}

export const leasedStep =
  (
    { renew }: Pick<ChunkWork, "renew">,
    facts: SafeFacts,
    ports?: TelemetryPorts,
  ) =>
  async <Answer>(run: () => Promise<Answer>): Promise<Answer> => {
    const answer = await runImportsStep(
      facts,
      async () => {
        try {
          return await run();
        } catch (error) {
          if (error instanceof LeaseLostError) {
            return error;
          }

          throw error;
        }
      },
      ports,
    );

    if (answer instanceof LeaseLostError) {
      await renew();

      throw new Error("unexpected_failure");
    }

    return answer;
  };

export function systemSteps(
  work: ChunkWork,
  systemJob: SystemJob,
  telemetry?: TelemetryPorts,
) {
  const facts = {
    tenantId: identifier(work.tenantId),
    requestId: identifier(work.dispatchRequestId),
    chunk: work.chunk,
  } satisfies SafeFacts;

  const step = async <Answer>(run: () => Promise<Answer>): Promise<Answer> =>
    await runImportsStep(facts, run, telemetry, { systemJob });

  const usable = async <Answer>(
    answer: Answer | "authority_lost" | "lease_lost" | "refused",
  ): Promise<Answer> => {
    if (answer === "lease_lost") {
      await work.renew();
    }

    if (
      answer === "lease_lost" ||
      answer === "refused" ||
      answer === "authority_lost"
    ) {
      const error =
        answer === "lease_lost"
          ? new Error("unexpected_failure")
          : new NonRetriableError("job_request_refused");

      return await step(async () => await Promise.reject(error));
    }

    return answer;
  };

  return { facts, step, usable };
}

export type SystemSteps = ReturnType<typeof systemSteps>;
