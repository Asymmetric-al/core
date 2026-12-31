import type { JsonObject } from "@asym/database/types";
import { vi } from "vitest";
import { z } from "zod";

export const HOST = "give.sample-mission.org";

export const TOKEN = `asyma_${"a".repeat(42)}A`;

export const CURRENT = "2026-07-28";

export const LEGACY = "2025-11-25";

export const REPORT_TOOL = "accounting_report_read";

export const GAPS_TOOL = "accounting_report_gaps_read";

export type Reply = { status?: number; body: unknown } | Error;

export const says = (body: unknown): Reply => ({ body });

export const refusal = (reason: string) =>
  says({ outcome: "agent_refused", reason });

export const ADMITTED = says({ outcome: "admitted" });

export const ALLOWED = says({ outcome: "allowed" });

export const calls: string[] = [];

export const given = new Map<string, JsonObject>();

export const replies = new Map<string, Reply>();

export function answerDatabase() {
  calls.splice(0);
  given.clear();
  replies.clear();
  replies.set("take_agent_request", ADMITTED);
  replies.set("agent_can_view_accounting", ALLOWED);

  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const name = String(url).split("/rpc/")[1] ?? "";
    calls.push(name);
    given.set(
      name,
      z
        .record(z.string(), z.json())
        .parse(JSON.parse(z.string().parse(init?.body ?? "{}"))),
    );
    const reply = replies.get(name) ?? new Error(`unexpected ${name}`);

    if (reply instanceof Error) {
      throw reply;
    }

    return Response.json(reply.body, { status: reply.status ?? 200 });
  });
}

type Headers = Record<string, string | undefined>;

const STATED = "io.modelcontextprotocol/protocolVersion";

const CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";

export const STATEMENT = { [STATED]: CURRENT, [CAPABILITIES]: {} };

export function asked(
  message: JsonObject | JsonObject[],
  headers: Headers = {},
  body = JSON.stringify(message),
) {
  const sent = new Headers({
    host: HOST,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  });

  for (const [name, value] of Object.entries({
    authorization: `Bearer ${TOKEN}`,
    ...headers,
  })) {
    if (value !== undefined) {
      sent.set(name, value);
    }
  }

  return new Request(`https://${HOST}/api/mcp`, {
    method: "POST",
    headers: sent,
    body,
  });
}

export function current(
  method: string,
  params: JsonObject = {},
  headers: Headers = {},
  stated: JsonObject = STATEMENT,
) {
  const name = z.string().safeParse(params.name);

  return asked(
    {
      jsonrpc: "2.0",
      id: 7,
      method,
      params: { ...params, _meta: stated },
    },
    {
      "mcp-protocol-version": CURRENT,
      "mcp-method": method,
      "mcp-name": name.success ? name.data : undefined,
      ...headers,
    },
  );
}

export const legacy = (
  method: string,
  params: JsonObject = {},
  headers: Headers = {},
) =>
  asked(
    { jsonrpc: "2.0", id: "a-1", method, params },
    { "mcp-protocol-version": LEGACY, ...headers },
  );

const rpcSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  result: z.record(z.string(), z.json()).optional(),
  error: z
    .strictObject({
      code: z.number(),
      message: z.string().min(1),
      data: z.json().optional(),
    })
    .optional(),
});

export async function rpc(response: Response) {
  const { result = {}, error, id } = rpcSchema.parse(await response.json());

  return {
    status: response.status,
    id,
    result,
    error,
    headers: response.headers,
  };
}
