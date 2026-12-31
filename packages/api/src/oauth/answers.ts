import { pauseResponse, refusalResponse } from "../agent-access";
import type { AgentExchange } from "../agents/database";

export const PAUSE_SECONDS = 5;

export const OFF_SECONDS = 3600;

export const pausedAnswer = () => pauseResponse("paused", PAUSE_SECONDS);

export const offAnswer = () => pauseResponse("off", OFF_SECONDS);

export function refusedExchangeAnswer(
  exchange: Exclude<AgentExchange, { outcome: "issued" }>,
): Response {
  switch (exchange.outcome) {
    case "credential":
    case "right": {
      return refusalResponse(exchange.outcome);
    }

    case "busy": {
      return pausedAnswer();
    }

    case "wait": {
      return pauseResponse(
        exchange.because === "limit" ? "later" : "paused",
        exchange.retryAfterSeconds,
      );
    }

    default: {
      return exchange satisfies never;
    }
  }
}
