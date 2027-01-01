import { z } from "zod";

import { loopbackEndpoint } from "../stored-file-copy/store.mts";
import { fromEnv } from "./config.mts";
import type { AlertConfig } from "./config.mts";
import type { Message } from "./state.mts";

const ANSWER_LIMIT = 10_000;
const AGENT = "operational-alerts/1";

const accepted = z.object({ id: z.string().regex(/^[\w-]{1,100}$/) });
const delivery = z.object({ last_event: z.string() });

const DELIVERED = new Set(["delivered", "opened", "clicked"]);

const FAILED = new Set([
  "bounced",
  "canceled",
  "complained",
  "failed",
  "suppressed",
]);

export function openChannel(config: AlertConfig, env: NodeJS.ProcessEnv) {
  const endpoint = loopbackEndpoint(
    "channel.endpoint",
    config.channel.endpoint,
  );

  const headers = {
    authorization: `Bearer ${fromEnv(env, config.channel.keyEnv)}`,
    "user-agent": AGENT,
  };

  const ask = async <T,>(
    schema: z.ZodType<T>,
    path: string,
    options: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
    } = {},
  ) => {
    try {
      const answer = await fetch(`${endpoint}${path}`, {
        ...options,
        headers: { ...headers, ...options.headers },
        redirect: "manual",
        signal: AbortSignal.timeout(ANSWER_LIMIT),
      });

      return answer.ok ? schema.parse(await answer.json()) : null;
    } catch {
      return null;
    }
  };

  return {
    async send({ id, subject, text }: Message, to: string) {
      const answer = await ask(accepted, "/emails", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": id },
        body: JSON.stringify({
          from: config.channel.from,
          to: [to],
          subject,
          text,
        }),
      });

      return answer?.id ?? null;
    },
    async delivery(providerId: string) {
      const answer = await ask(
        delivery,
        `/emails/${encodeURIComponent(providerId)}`,
      );

      if (answer === null) {
        return "pending";
      }

      if (DELIVERED.has(answer.last_event)) {
        return "delivered";
      }

      return FAILED.has(answer.last_event) ? "failed" : "pending";
    },
  };
}

export type Channel = ReturnType<typeof openChannel>;
