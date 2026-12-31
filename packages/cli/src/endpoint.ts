import { randomUUID } from "node:crypto";

import { z } from "zod";

import { version } from "../package.json" with { type: "json" };
import { PUBLISHED } from "./commands";
import type { Command } from "./commands";
import { endpointOf, renew, sameLogin, workingConnection } from "./oauth";
import type { Ports } from "./ports";
import {
  EXIT,
  ProblemError,
  notConnected,
  tryLater,
  unexpectedAnswer,
} from "./problem";
import type { Connection } from "./store";
import { ask, isPaused, read, secondsToWait } from "./web";

const VERSION = "2026-07-28";

const ABOUT_ASYM = {
  "io.modelcontextprotocol/protocolVersion": VERSION,
  "io.modelcontextprotocol/clientInfo": { name: PUBLISHED.clientId, version },
  "io.modelcontextprotocol/clientCapabilities": {},
} as const;

const REFUSAL_KEY = "al.asymmetric/refusal";

const answerSchema = z.object({
  result: z.union([
    z.object({
      isError: z.literal(true),
      _meta: z.object({
        [REFUSAL_KEY]: z.object({
          code: z.string(),
          message: z.string(),
          retryAfterSeconds: z.number().optional(),
        }),
      }),
    }),
    z.object({
      isError: z.literal(false),
      structuredContent: z.record(z.string(), z.json()),
    }),
  ]),
});

export type Arguments = Readonly<Record<string, string | number | string[]>>;

function ofRefusal(code: string, { words }: Command, seconds: number) {
  switch (code) {
    case "busy":
    case "wait": {
      return {
        exit: EXIT.tryLater,
        suggestion: `Run the same command again in ${seconds} seconds.`,
      };
    }

    case "report_changed": {
      return {
        exit: EXIT.conflict,
        suggestion: "Read again from the first page, without --cursor.",
      };
    }

    case "not_found": {
      return {
        exit: EXIT.notFound,
        suggestion:
          "Ask the person who allowed the connection which books it is for.",
      };
    }

    default: {
      return {
        exit: EXIT.invalid,
        suggestion: `Run \`asym schema ${words.join(" ")}\` to see what it takes.`,
      };
    }
  }
}

function send(
  ports: Ports,
  { address, accessToken }: Connection,
  command: Command,
  args: Arguments,
): Promise<Response> {
  return ask(ports, endpointOf(address), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": command.tool,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: randomUUID(),
      method: "tools/call",
      params: {
        name: command.tool,
        arguments: args,
        _meta: ABOUT_ASYM,
      },
    }),
  });
}

function problemOf(response: Response, address: string): ProblemError {
  if (response.status === 401) {
    return notConnected(address);
  }

  if (response.status === 403) {
    return new ProblemError(
      EXIT.notAllowed,
      "This agent or the person it works for can’t do this now.",
      {
        code: "not_allowed",
        suggestion:
          "Ask the person who allowed the connection to look at the agent’s rights in Mission Control, under Agents.",
      },
    );
  }

  if (response.status === 404) {
    return new ProblemError(
      EXIT.notFound,
      `No program can read at ${address}.`,
      {
        code: "not_open",
        suggestion:
          "Ask the organization whether its address changed or connecting programs was switched off.",
      },
    );
  }

  return isPaused(response)
    ? tryLater(address, secondsToWait(response))
    : unexpectedAnswer(address);
}

export async function callEndpoint(
  ports: Ports,
  address: string,
  command: Command,
  args: Arguments,
) {
  const connection = await workingConnection(ports, address);
  let response = await send(ports, connection, command, args);

  if (response.status === 401) {
    response = await send(ports, await renew(ports, connection), command, args);
  }

  if (!response.ok) {
    throw problemOf(response, address);
  }

  const { result } = await read(response, answerSchema, address);

  if (!result.isError) {
    await sameLogin(ports, connection);

    return result.structuredContent;
  }

  const { code, message, retryAfterSeconds } = result._meta[REFUSAL_KEY];
  const { exit, suggestion } = ofRefusal(code, command, retryAfterSeconds ?? 5);

  throw new ProblemError(exit, message, {
    code,
    suggestion,
    retryAfterSeconds,
  });
}
