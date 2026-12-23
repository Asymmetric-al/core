import { NonRetriableError } from "inngest";

import { createTelemetry } from "./telemetry";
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
