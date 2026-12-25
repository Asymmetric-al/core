import { NonRetriableError } from "inngest";

import { createTelemetry } from "./telemetry";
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
