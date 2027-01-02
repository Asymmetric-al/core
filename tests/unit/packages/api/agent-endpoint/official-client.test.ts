import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { toJson } from "@asym/database/types";
import type { Json } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import * as endpoint from "../../../../../packages/api/src/agent-endpoint/mcp";
import { RECORDED } from "../command-registry/accounting-answers";
import {
  GAPS_TOOL,
  HOST,
  REPORT_TOOL,
  TOKEN,
  answerDatabase,
  replies,
  says,
} from "./endpoint-requests";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-agents-key");
});

const ADDRESS = new URL(`https://${HOST}/api/mcp`);

async function toEndpoint(url: string | URL, init?: RequestInit) {
  const request = new Request(url, init);
  request.headers.set("host", HOST);

  return request.method === "POST"
    ? await endpoint.POST(request)
    : endpoint.GET(request);
}

const LATER = { aLaterField: { deeper: true } };

function withLaterFields(value: Json): Json {
  const node = z
    .object({
      result: z.looseObject({
        structuredContent: z.record(z.string(), z.json()),
      }),
    })
    .loose()
    .parse(value);

  const added = (part: Json): Json => {
    if (Array.isArray(part)) {
      return part.map(added);
    }

    const fields = z.record(z.string(), z.json()).safeParse(part);

    return fields.success
      ? {
          ...Object.fromEntries(
            Object.entries(fields.data).map(([name, child]) => [
              name,
              added(child),
            ]),
          ),
          ...LATER,
        }
      : part;
  };

  return toJson({
    ...node,
    result: {
      ...node.result,
      structuredContent: added(node.result.structuredContent),
    },
  });
}

async function connect(fetch: typeof toEndpoint = toEndpoint) {
  const client = new Client({ name: "a-program", version: "1.0.0" });

  await client.connect(
    new StreamableHTTPClientTransport(ADDRESS, {
      fetch,
      requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
    }),
  );

  return client;
}

const found = (handler: string) =>
  says(
    RECORDED.find((row) => row.handler === handler && row.status === 200)
      ?.database.data,
  );

describe("AL-2898: the MCP project's own client", () => {
  beforeEach(() => {
    answerDatabase();
    replies.set(
      "agent_read_accounting_report",
      found("accounting.report.read"),
    );
    replies.set(
      "agent_read_accounting_report_gaps",
      found("accounting.report_gaps.read"),
    );
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
    vi.stubEnv("AGENT_CONNECTIONS_ISSUER", "https://admin.asymmetric.al");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("connects, finds both reads and gets answers that fit their schemas", async () => {
    const client = await connect();

    expect(client.getServerVersion()).toMatchObject({ name: "asym" });

    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([REPORT_TOOL, GAPS_TOOL]);

    const report = await client.callTool({
      name: REPORT_TOOL,
      arguments: { limit: 1 },
    });

    const { nextCursor } = z
      .object({ nextCursor: z.string() })
      .parse(report.structuredContent);

    for (const args of [
      { limit: 1, cursor: nextCursor },
      { fields: ["report.figures.debitCents"] },
    ]) {
      await expect(
        client.callTool({ name: REPORT_TOOL, arguments: args }),
      ).resolves.toMatchObject({ isError: false });
    }

    await expect(
      client.callTool({
        name: GAPS_TOOL,
        arguments: { lastMonth: "2026-02-01" },
      }),
    ).resolves.toMatchObject({ isError: false });

    await client.close();
  });

  it("with an older list of tools, takes answers that have gained fields", async () => {
    const client = await connect(async (url, init) => {
      const response = await toEndpoint(url, init);

      const asked = await new Request(url, init).text();

      return asked.includes('"tools/call"')
        ? Response.json(withLaterFields(z.json().parse(await response.json())))
        : response;
    });

    await client.listTools();

    const figures: unknown = expect.arrayContaining([
      expect.objectContaining(LATER),
    ]);

    for (const [name, args, answer] of [
      [
        REPORT_TOOL,
        {},
        {
          report: {
            figures,
          },
        },
      ],
      [GAPS_TOOL, { lastMonth: "2026-02-01" }, { gaps: LATER }],
    ] as const) {
      await expect(
        client.callTool({ name, arguments: args }),
      ).resolves.toMatchObject({
        isError: false,
        structuredContent: { ...LATER, answer: { ...LATER, ...answer } },
      });
    }

    await client.close();
  });

  it("gets a refusal in words, and an unknown tool as an error", async () => {
    const client = await connect();
    replies.set(
      "agent_read_accounting_report",
      says({ outcome: "refused", reason: "month_unknown" }),
    );

    await expect(
      client.callTool({ name: REPORT_TOOL, arguments: {} }),
    ).resolves.toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: "Your books don’t have this month yet. Choose another one.",
        },
      ],
    });
    await expect(
      client.callTool({ name: "accounting_month_change", arguments: {} }),
    ).rejects.toThrow("Unknown tool");

    await client.close();
  });

  it("is stopped when the connection ends", async () => {
    const client = await connect();
    replies.set(
      "agent_read_accounting_report",
      says({ outcome: "agent_refused", reason: "credential" }),
    );

    await expect(
      client.callTool({ name: REPORT_TOOL, arguments: {} }),
    ).rejects.toMatchObject({ code: 401 });

    await client.close();
  });
});
