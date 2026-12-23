import { z } from "zod";

import { refusal } from "./outcome-codes";
import type { OutcomeCode } from "./outcome-codes";
import { createTelemetry, identifier } from "./telemetry";
import type { TelemetryPorts } from "./telemetry";

export function reportPageLoadFailure(
  importId?: string,
  ports?: TelemetryPorts,
): OutcomeCode {
  const known = z.guid().safeParse(importId).data;

  return createTelemetry(ports).reportFailure("page_load_failed", {
    error: refusal("page_load_failed"),
    facts: known === undefined ? {} : { importId: identifier(known) },
  });
}
