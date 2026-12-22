import type { NextResponse } from "next/server";

import { toErrorResponse } from "../../shared/http-errors";
import { isNextPrerenderControlFlowError } from "../../shared/prerender-control-flow";
import { withOperation } from "../../shared/with-operation";
import type {
  OperationContext,
  OperationOptions,
} from "../../shared/with-operation";
import { refusal } from "./outcome-codes";
import { createTelemetry, identifier, safeAudit } from "./telemetry";
import type { TelemetryPorts } from "./telemetry";

export interface ImportsOperationContext extends Pick<
  OperationContext,
  "auth" | "request" | "requestId"
> {
  readonly audit: ReturnType<typeof safeAudit>;
}

export type ImportsHandler = (
  context: ImportsOperationContext,
) => Promise<NextResponse>;

interface ImportsOperationPorts {
  readonly operation?: Parameters<typeof withOperation>[2];
  readonly telemetry?: TelemetryPorts;
}

export function withImportsOperation(
  handler: ImportsHandler,
  options?: OperationOptions,
  ports: ImportsOperationPorts = {},
) {
  const telemetry = createTelemetry(ports.telemetry);

  return withOperation(
    async ({ auth, request, requestId, audit }) => {
      try {
        return await handler({
          auth,
          request,
          requestId,
          audit: safeAudit(audit),
        });
      } catch (error) {
        if (isNextPrerenderControlFlowError(error)) {
          throw error;
        }

        const code = telemetry.reportFailure("operation_failed", {
          error,
          facts: { requestId: identifier(requestId) },
        });

        return toErrorResponse(refusal(code), undefined, requestId);
      }
    },
    options,
    ports.operation,
  );
}
