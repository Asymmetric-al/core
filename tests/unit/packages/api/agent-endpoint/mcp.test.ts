import type { JsonObject } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import * as endpoint from "../../../../../packages/api/src/agent-endpoint/mcp";
import {
  endpointMetadata,
  siteMetadata,
} from "../../../../../packages/api/src/agent-endpoint/metadata";
import { AGENT_TOOLS } from "../../../../../packages/api/src/agent-endpoint/tools";
import { COMMAND_REGISTRY } from "../../../../../packages/api/src/command-registry";
import { RECORDED } from "../command-registry/accounting-answers";
import { serverKnownFields } from "../command-registry/server-known-fields";
import {
  ADMITTED,
  ALLOWED,
  CURRENT,
  GAPS_TOOL,
  HOST,
  LEGACY,
  REPORT_TOOL,
  STATEMENT,
  TOKEN,
  answerDatabase,
  asked,
  calls,
  current,
  legacy,
  refusal,
  replies,
  rpc,
  says,
} from "./endpoint-requests";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-agents-key");
});

const { POST } = endpoint;

const REPORT_READ = "agent_read_accounting_report";

const GAPS_READ = "agent_read_accounting_report_gaps";

const PROOF = ["take_agent_request", "agent_can_view_accounting"];

const OLDER = { "mcp-protocol-version": LEGACY };

const recorded = (handler: string, outcome: string) => {
  const found = RECORDED.find(
    (row) => row.handler === handler && row.outcome === outcome,
  );

  if (!found) {
    throw new Error(`No recorded answer ${handler} ${outcome}`);
  }

  return says(found.database.data);
};

const reportSchema = z.object({
  answer: z.object({
    state: z.literal("found"),
    report: z.looseObject({
      accounts: z.array(z.record(z.string(), z.json())).optional(),
      funds: z.array(z.record(z.string(), z.json())).optional(),
      designations: z.array(z.record(z.string(), z.json())).optional(),
      figures: z.array(z.record(z.string(), z.json())).optional(),
      months: z.array(z.record(z.string(), z.json())).optional(),
    }),
  }),
  nextCursor: z.string().optional(),
});

const call = (name: string, args: JsonObject = {}) =>
  POST(current("tools/call", { name, arguments: args }));

const readReport = async (args: JsonObject = {}) => {
  const { result } = await rpc(await call(REPORT_TOOL, args));

  expect(result.isError).toBe(false);

  return reportSchema.parse(result.structuredContent);
};

const refusedWith = async (response: Promise<Response>) => {
  const { status, result } = await rpc(await response);

  expect(status).toBe(200);
  expect(result.isError).toBe(true);
  expect(result).not.toHaveProperty("structuredContent");

  return z
    .object({
      _meta: z.object({
        "al.asymmetric/refusal": z.object({
          code: z.string(),
          message: z.string().min(1),
          retryAfterSeconds: z.number().optional(),
        }),
      }),
    })
    .parse(result)._meta["al.asymmetric/refusal"];
};

describe("AL-2898: the endpoint for agents", () => {
  const written: unknown[] = [];

  beforeEach(() => {
    answerDatabase();
    replies.set(REPORT_READ, recorded("accounting.report.read", "found"));
    replies.set(GAPS_READ, recorded("accounting.report_gaps.read", "found"));
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://donor.asymmetric.al");
    vi.stubEnv("AGENT_CONNECTIONS_ISSUER", "https://admin.asymmetric.al");
    written.splice(0);
    vi.spyOn(console, "error").mockImplementation((...line) => {
      written.push(line);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  describe("where it is", () => {
    const everywhere = (request: Request) => [
      endpoint.POST(request.clone()),
      endpoint.GET(request.clone()),
      siteMetadata(request.clone()),
      endpointMetadata(request.clone()),
    ];

    it.each([
      ["the setting is off", { AGENT_CONNECTIONS_ENABLED: "false" }],
      ["the setting is not set", { AGENT_CONNECTIONS_ENABLED: undefined }],
      ["the admin address is not set", { AGENT_CONNECTIONS_ISSUER: undefined }],
      [
        "the issuer names the donor app",
        { AGENT_CONNECTIONS_ISSUER: "https://donor.asymmetric.al" },
      ],
      [
        "the issuer includes a path",
        { AGENT_CONNECTIONS_ISSUER: "https://admin.asymmetric.al/login" },
      ],
      [
        "the issuer ends in a slash",
        { AGENT_CONNECTIONS_ISSUER: "https://admin.asymmetric.al/" },
      ],
      [
        "the issuer has a space around it",
        { AGENT_CONNECTIONS_ISSUER: " https://admin.asymmetric.al" },
      ],
      [
        "the issuer has a capital letter",
        { AGENT_CONNECTIONS_ISSUER: "https://Admin.asymmetric.al" },
      ],
      [
        "the issuer has no https",
        { AGENT_CONNECTIONS_ISSUER: "http://admin.asymmetric.al" },
      ],
      [
        "the issuer is this computer in production",
        {
          AGENT_CONNECTIONS_ISSUER: "http://localhost:3030",
          NODE_ENV: "production",
        },
      ],
      ["Core serves under paths", { CORE_SERVE_UNDER_PATHS: "1" }],
    ])("is nowhere while %s", async (_when, settings) => {
      for (const [name, value] of Object.entries(settings)) {
        vi.stubEnv(name, value);
      }

      for (const answer of everywhere(current("tools/list"))) {
        const response = await answer;
        expect(response.status).toBe(404);
        await expect(response.text()).resolves.toBe("");
      }

      expect(calls).toEqual([]);
    });

    it("looks at the request before the setting, so no build keeps an answer", () => {
      vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "false");

      for (const metadata of [siteMetadata, endpointMetadata]) {
        const request = asked({});
        const looked = vi.spyOn(request.headers, "get");
        expect(metadata(request).status).toBe(404);
        expect(looked).toHaveBeenCalledWith("host");
      }
    });

    it("lets nobody keep any of its answers", async () => {
      replies.set("agent_can_view_accounting", refusal("credential"));
      const off = current("tools/list");

      const answers = [
        siteMetadata(asked({})),
        endpointMetadata(asked({})),
        endpoint.GET(asked({})),
        await POST(current("tools/list")),
        await POST(current("tools/list", {}, { authorization: undefined })),
        await POST(current("tools/list", {}, { origin: "null" })),
        await POST(asked({}, {}, "{")),
        await POST(asked({}, { "content-type": "text/plain" })),
        await POST(legacy("ping", { text: "a".repeat(65 * 1024) })),
      ];

      replies.set("agent_can_view_accounting", refusal("busy"));
      answers.push(await POST(current("tools/list")));
      replies.set("agent_can_view_accounting", ALLOWED);
      answers.push(
        await POST(current("tools/list")),
        await POST(asked({ jsonrpc: "2.0", method: "a" }, OLDER)),
        await call(REPORT_TOOL),
      );
      vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "false");
      answers.push(await POST(off), siteMetadata(asked({})));

      expect(answers.map(({ status }) => status)).toEqual([
        200, 200, 405, 401, 401, 403, 400, 415, 413, 503, 200, 202, 200, 404,
        404,
      ]);
      expect(
        answers.map(({ headers }) => headers.get("cache-control")),
      ).toEqual(answers.map(() => "no-store"));
    });

    it("is not on a name of Core's own", async () => {
      const request = current("tools/list", {}, { host: "give.asymmetric.al" });

      for (const answer of everywhere(request)) {
        expect((await answer).status).toBe(404);
      }

      expect(calls).toEqual([]);
    });

    it("says where a program signs in, for the site and for the endpoint", async () => {
      const said = {
        authorization_servers: ["https://admin.asymmetric.al"],
        scopes_supported: ["accounting.view"],
        bearer_methods_supported: ["header"],
        resource_name: "Asym",
      };

      const request = () => asked({});

      await expect(siteMetadata(request()).json()).resolves.toEqual({
        resource: `https://${HOST}/`,
        ...said,
      });
      await expect(endpointMetadata(request()).json()).resolves.toEqual({
        resource: `https://${HOST}/api/mcp`,
        ...said,
      });
    });

    it("answers POST alone", () => {
      for (const answer of [
        endpoint.GET,
        endpoint.DELETE,
        endpoint.PUT,
        endpoint.PATCH,
        endpoint.HEAD,
        endpoint.OPTIONS,
      ]) {
        const response = answer(asked({}));
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("POST");
      }
    });
  });

  describe("who may ask", () => {
    it("refuses a page of another website and takes its own", async () => {
      for (const origin of ["https://evil.example", "null", `http://${HOST}`]) {
        const { status } = await rpc(
          await POST(current("tools/list", {}, { origin })),
        );

        expect(status).toBe(403);
      }

      expect(calls).toEqual([]);

      const own = await POST(
        current("tools/list", {}, { origin: `https://${HOST}` }),
      );

      expect(own.status).toBe(200);
    });

    it.each([
      [undefined, null],
      ["Bearer something-else", "invalid_token"],
      [`Basic ${TOKEN}`, "invalid_token"],
      [`Bearer ${TOKEN} ${TOKEN}`, "invalid_token"],
      [`Bearer ${TOKEN.replace("asyma_", "asymr_")}`, "invalid_token"],
    ])(
      "sends a program with %s to the place where it connects",
      async (authorization, error) => {
        const { status, headers } = await rpc(
          await POST(current("tools/list", {}, { authorization })),
        );

        expect(status).toBe(401);
        expect(headers.get("www-authenticate")).toBe(
          `Bearer ${error ? `error="${error}", ` : ""}resource_metadata="https://${HOST}/.well-known/oauth-protected-resource/api/mcp", scope="accounting.view"`,
        );
        expect(calls).toEqual([]);
      },
    );

    it.each([
      ["tools/list", () => current("tools/list")],
      ["server/discover", () => current("server/discover")],
      ["another tool", () => current("tools/call", { name: "another_tool" })],
      [
        "wrong arguments",
        () =>
          current("tools/call", { name: REPORT_TOOL, arguments: { limit: 0 } }),
      ],
      ["another method", () => current("resources/list")],
      ["initialize", () => legacy("initialize")],
      ["ping", () => legacy("ping")],
      [
        "a notification",
        () =>
          asked({ jsonrpc: "2.0", method: "notifications/initialized" }, OLDER),
      ],
    ])("proves the token before it answers %s", async (_what, request) => {
      await POST(request());
      expect(calls).toEqual(PROOF);

      replies.set("agent_can_view_accounting", refusal("credential"));
      const ended = await rpc(await POST(request()));
      expect(ended.status).toBe(401);
      expect(ended.headers.get("www-authenticate")).toContain(
        'error="invalid_token"',
      );

      replies.set("agent_can_view_accounting", refusal("busy"));
      const busy = await rpc(await POST(request()));
      expect([busy.status, busy.headers.get("retry-after")]).toEqual([
        503,
        "2",
      ]);

      replies.set(
        "take_agent_request",
        says({ outcome: "wait", retry_after_seconds: 17 }),
      );
      const wait = await rpc(await POST(request()));
      expect([wait.status, wait.headers.get("retry-after")]).toEqual([
        429,
        "17",
      ]);
    });

    it("shows no tool to an agent whose right is gone, and refuses the call", async () => {
      replies.set("agent_can_view_accounting", refusal("right"));
      replies.set(REPORT_READ, refusal("right"));

      const list = await rpc(await POST(current("tools/list")));
      expect(list.result.tools).toEqual([]);

      for (const args of [{}, { limit: 0 }]) {
        const { status, headers, result } = await rpc(
          await call(REPORT_TOOL, args),
        );

        expect(status).toBe(403);
        expect(result).toEqual({});
        expect(headers.get("www-authenticate")).toContain(
          'error="insufficient_scope"',
        );
      }
    });

    it("answers a read with an ended token with 401", async () => {
      replies.set(REPORT_READ, refusal("credential"));
      const { status, headers } = await rpc(await call(REPORT_TOOL));
      expect(status).toBe(401);
      expect(headers.get("www-authenticate")).toContain(
        'error="invalid_token"',
      );
    });

    it("says it can't answer when the database doesn't, and writes no token down", async () => {
      replies.set("take_agent_request", new Error(`lost ${TOKEN}`));

      for (const request of [
        current("tools/list"),
        current("tools/call", { name: REPORT_TOOL }),
      ]) {
        const { status, error } = await rpc(await POST(request));
        expect(status).toBe(503);
        expect(error?.code).toBe(-32_603);
      }

      expect(written).toHaveLength(2);
      expect(JSON.stringify(written)).not.toContain(TOKEN);
    });
  });

  describe("what it takes", () => {
    it.each([
      ["not JSON", asked({}, {}, "{"), 400, -32_700],
      [
        "another type",
        asked({}, { "content-type": "text/plain" }, "a=b"),
        415,
        -32_600,
      ],
      [
        "a compressed text",
        asked({}, { "content-encoding": "gzip" }),
        415,
        -32_600,
      ],
      [
        "more than 64 kilobytes",
        legacy("ping", { text: "a".repeat(65 * 1024) }),
        413,
        -32_600,
      ],
      [
        "two requests in one",
        asked([{ jsonrpc: "2.0", id: 1, method: "ping" }]),
        400,
        -32_600,
      ],
      [
        "no version of JSON-RPC",
        asked({ id: 1, method: "ping" }),
        400,
        -32_600,
      ],
      [
        "a text nested without end",
        asked(
          {},
          OLDER,
          `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"arguments":${"[".repeat(20_000)}${"]".repeat(20_000)}}}`,
        ),
        400,
        -32_600,
      ],
    ])("refuses %s", async (_what, request, status, code) => {
      const answer = await rpc(await POST(request));
      expect([answer.status, answer.error?.code]).toEqual([status, code]);
      expect(calls).toEqual([]);
    });

    it("says so when a request breaks off", async () => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"jsonrpc"'));
          controller.error(new Error("gone"));
        },
      });

      const broken = { method: "POST", body, duplex: "half" };

      const { status, error } = await rpc(
        await POST(new Request(asked({}), broken)),
      );

      expect([status, error?.code]).toEqual([400, -32_700]);
      expect(written).toEqual([]);
    });

    it("answers under the id that a wrong request has, and under none when it can't read one", async () => {
      const wrong = { jsonrpc: "2.0", id: 5, method: "", params: {} };
      expect((await rpc(await POST(asked(wrong)))).id).toBe(5);
      await expect(
        (await POST(asked({ ...wrong, id: null }))).json(),
      ).resolves.not.toHaveProperty("id");
      await expect(
        (await POST(asked({}, {}, "{"))).json(),
      ).resolves.not.toHaveProperty("id");
    });

    it.each(Object.keys(STATEMENT))(
      "refuses a current request without %s",
      async (field) => {
        for (const stated of [
          Object.fromEntries(
            Object.entries(STATEMENT).filter(([name]) => name !== field),
          ),
          { ...STATEMENT, [field]: 1 },
        ]) {
          const { status, error, id } = await rpc(
            await POST(current("tools/list", {}, {}, stated)),
          );

          expect([status, error?.code, id]).toEqual([400, -32_602, 7]);
        }

        expect(calls).toEqual([]);
      },
    );

    it("refuses a version it doesn't know and names those it does", async () => {
      const { status, error, id } = await rpc(
        await POST(
          current("tools/list", {}, { "mcp-protocol-version": "2030-01-01" }),
        ),
      );

      expect([status, id]).toEqual([400, 7]);
      expect(error).toMatchObject({
        code: -32_022,
        data: {
          supported: [CURRENT, LEGACY, "2025-06-18"],
          requested: "2030-01-01",
        },
      });
    });

    it.each([
      [
        "no version",
        current("tools/list", {}, { "mcp-protocol-version": undefined }),
      ],
      [
        "another version than the request",
        current("tools/list", {}, { "mcp-protocol-version": LEGACY }),
      ],
      [
        "another method",
        current("tools/list", {}, { "mcp-method": "tools/call" }),
      ],
      ["no method", current("tools/list", {}, { "mcp-method": undefined })],
      [
        "another tool",
        current("tools/call", { name: REPORT_TOOL }, { "mcp-name": GAPS_TOOL }),
      ],
      [
        "no tool",
        current("tools/call", { name: REPORT_TOOL }, { "mcp-name": undefined }),
      ],
      [
        "no version after the handshake",
        legacy("tools/list", {}, { "mcp-protocol-version": undefined }),
      ],
    ])("refuses headers with %s", async (_what, request) => {
      const { status, error } = await rpc(await POST(request));
      expect([status, error?.code]).toEqual([400, -32_020]);
      expect(calls).toEqual([]);
    });

    it("reads a tool's name that is written in base64", async () => {
      const name = `=?base64?${Buffer.from(REPORT_TOOL).toString("base64")}?=`;

      const response = await POST(
        current("tools/call", { name: REPORT_TOOL }, { "mcp-name": name }),
      );

      expect(response.status).toBe(200);
      expect(calls).toEqual(["take_agent_request", REPORT_READ]);
    });

    it("takes a notification and does nothing", async () => {
      const response = await POST(
        asked({ jsonrpc: "2.0", method: "notifications/initialized" }, OLDER),
      );

      expect(response.status).toBe(202);
      await expect(response.text()).resolves.toBe("");
    });
  });

  describe("what it says about itself", () => {
    it("greets a program of the current version", async () => {
      const { result } = await rpc(await POST(current("server/discover")));

      expect(result).toMatchObject({
        resultType: "complete",
        supportedVersions: [CURRENT, LEGACY, "2025-06-18"],
        capabilities: { tools: {} },
        cacheScope: "private",
      });
    });

    it("names itself in every result of the current version", async () => {
      for (const request of [
        current("server/discover"),
        current("tools/list"),
        current("tools/call", { name: REPORT_TOOL }),
        current("tools/call", { name: REPORT_TOOL, arguments: { limit: 0 } }),
      ]) {
        const { result } = await rpc(await POST(request));
        expect(result).toMatchObject({
          _meta: { "io.modelcontextprotocol/serverInfo": { name: "asym" } },
        });
      }
    });

    it("uses no error code that MCP keeps for itself", async () => {
      for (const reason of ["credential", "busy"]) {
        replies.set("agent_can_view_accounting", refusal(reason));
        const { error } = await rpc(await POST(current("tools/list")));
        expect(error?.code).toBeGreaterThan(0);
      }
    });

    it.each([
      [LEGACY, LEGACY],
      ["2025-06-18", "2025-06-18"],
      ["2024-11-05", LEGACY],
    ])("shakes hands with a program of %s", async (protocolVersion, agreed) => {
      const { result } = await rpc(
        await POST(
          legacy(
            "initialize",
            { protocolVersion, capabilities: {}, clientInfo: { name: "a" } },
            { "mcp-protocol-version": undefined },
          ),
        ),
      );

      expect(result).toMatchObject({
        protocolVersion: agreed,
        capabilities: { tools: {} },
        serverInfo: { name: "asym" },
      });
      expect(result).not.toHaveProperty("resultType");
    });

    it("answers a ping of an older program and no method it doesn't have", async () => {
      expect((await rpc(await POST(legacy("ping")))).result).toEqual({});

      const older = await rpc(await POST(legacy("resources/list")));
      expect([older.status, older.error?.code]).toEqual([200, -32_601]);

      for (const method of ["resources/list", "initialize", "ping"]) {
        const { status, error } = await rpc(await POST(current(method)));
        expect([status, error?.code]).toEqual([404, -32_601]);
      }

      expect(
        (await rpc(await POST(legacy("server/discover")))).error?.code,
      ).toBe(-32_601);
    });

    it("offers every read that is open to agents, and nothing else", () => {
      expect(AGENT_TOOLS.map(({ entry }) => entry)).toEqual(
        COMMAND_REGISTRY.filter(({ agents }) => agents.open),
      );
      expect(new Set(AGENT_TOOLS.map(({ name }) => name)).size).toBe(
        AGENT_TOOLS.length,
      );
    });

    it("describes its tools for both kinds of programs", async () => {
      const now = await rpc(await POST(current("tools/list")));
      const before = await rpc(await POST(legacy("tools/list")));

      expect(now.result).toMatchObject({
        resultType: "complete",
        ttlMs: 300_000,
        cacheScope: "private",
      });
      expect(before.result).toEqual({ tools: now.result.tools });

      for (const { described, name } of AGENT_TOOLS) {
        expect(name).toMatch(/^[a-z_]{1,64}$/);
        expect(described.annotations).toEqual({
          title: described.title,
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        });
        expect(described.inputSchema).toMatchObject({
          type: "object",
          additionalProperties: false,
        });
        expect(serverKnownFields(described.inputSchema)).toEqual([]);
        expect(JSON.stringify(described.outputSchema)).not.toContain(
          "additionalProperties",
        );
      }
    });

    it("tells the program that names are left out", () => {
      expect(AGENT_TOOLS[0].described.description).toContain(
        "The names of accounts, funds and designations are left out",
      );
      expect(AGENT_TOOLS[1].described.description).not.toContain("left out");
    });
  });

  describe("a read", () => {
    it("answers with the report, without a name that a person typed", async () => {
      const { result } = await rpc(
        await call(REPORT_TOOL, { firstMonth: "2026-01-01" }),
      );

      const { answer, nextCursor } = reportSchema.parse(
        result.structuredContent,
      );

      expect(result.content).toEqual([
        { type: "text", text: JSON.stringify(result.structuredContent) },
      ]);
      expect(nextCursor).toBeUndefined();
      expect(answer.report.accounts).toEqual([
        {
          accountId: "bbbbbbbb-0000-4000-8000-000000001000",
          accountRole: "bank",
          number: "1000",
          retired: false,
        },
      ]);
      expect(answer.report.funds).toEqual([
        { fundId: "eeeeeeee-0000-4000-8000-000000000001", closed: false },
        { fundId: "eeeeeeee-0000-4000-8000-000000000002", closed: true },
      ]);
      expect(answer.report.designations).toEqual([
        {
          designationId: "dddddddd-0000-4000-8000-000000000001",
          amountCents: 150_050,
        },
      ]);
      expect(answer.report.figures).toMatchObject([
        { beforeCents: 1050, debitCents: 2075, creditCents: 310 },
      ]);

      const text = JSON.stringify([result.content, result.structuredContent]);

      for (const typed of ["Checking", "General", "Building", '"name"']) {
        expect(text).not.toContain(typed);
      }
    });

    it("keeps to the shape that the tool promises", async () => {
      const promised = z.fromJSONSchema(
        z
          .looseObject({ type: z.literal("object") })
          .parse(AGENT_TOOLS[0].described.outputSchema),
      );

      for (const args of [
        {},
        { fields: ["report.figures.debitCents"] },
        { limit: 1 },
      ]) {
        const { result } = await rpc(await call(REPORT_TOOL, args));
        expect(promised.parse(result.structuredContent)).toEqual(
          result.structuredContent,
        );
      }

      expect(
        promised.safeParse({ answer: { state: "found", report: { funds: 1 } } })
          .success,
      ).toBe(false);
    });

    it("answers only the fields that were asked for", async () => {
      const { answer } = await readReport({
        fields: ["report.figures.debitCents", "report.mark"],
      });

      expect(answer).toEqual({
        state: "found",
        report: {
          mark: { entryId: "ffffffff-0000-4000-8000-000000000001", entries: 2 },
          figures: [{ debitCents: 2075 }],
        },
      });
    });

    it("pages through every list with a limit", async () => {
      const first = await readReport({ limit: 1 });
      expect(first.answer.report.funds).toHaveLength(1);
      expect(first.answer.report.months).toHaveLength(1);
      expect(first.nextCursor).toBeDefined();

      const second = await readReport({
        limit: 1,
        cursor: first.nextCursor ?? "",
      });

      expect(second.nextCursor).toBeUndefined();
      expect(second.answer.report.figures).toEqual([]);

      const whole = await readReport();
      expect([
        ...(first.answer.report.funds ?? []),
        ...(second.answer.report.funds ?? []),
      ]).toEqual(whole.answer.report.funds);

      const masked = await readReport({
        limit: 1,
        fields: ["report.figures"],
      });

      expect(masked.nextCursor).toBeUndefined();
    });

    it("goes on when the database answers with the same figures in another order", async () => {
      const row = z.record(z.string(), z.json());

      const { data } = z
        .object({ data: row })
        .parse(RECORDED.find(({ outcome }) => outcome === "found")?.database);

      const [figure] = z.tuple([row]).parse(data.figures);
      const other = { ...figure, debits: 1 };
      const third = { ...figure, debits: 2 };
      const seen: unknown[] = [];
      let cursor: string | undefined;

      for (const figures of [
        [figure, other, third],
        [third, other, figure],
        [other, figure, third],
      ]) {
        replies.set(REPORT_READ, says({ ...data, figures }));

        const page = await readReport({
          limit: 1,
          fields: ["report.figures.debitCents"],
          ...(cursor === undefined ? undefined : { cursor }),
        });

        seen.push(...(page.answer.report.figures ?? []));
        cursor = page.nextCursor;
      }

      expect(cursor).toBeUndefined();
      expect(new Set(seen.map((shown) => JSON.stringify(shown))).size).toBe(3);
    });

    it("goes on only with the fields of the page before", async () => {
      const fields = ["report.accounts", "report.funds"];

      const { nextCursor: cursor = "" } = await readReport({
        limit: 1,
        fields,
      });

      await expect(
        readReport({ limit: 1, cursor, fields: fields.toReversed() }),
      ).resolves.toBeDefined();

      for (const others of [{ fields: ["report.funds"] }, {}]) {
        await expect(
          refusedWith(call(REPORT_TOOL, { limit: 1, cursor, ...others })),
        ).resolves.toMatchObject({ code: "report_changed" });
      }
    });

    it("doesn't go on in a report that changed meanwhile", async () => {
      const { nextCursor: cursor = "" } = await readReport({ limit: 1 });

      const { data } = z
        .object({ data: z.record(z.string(), z.json()) })
        .parse(RECORDED.find(({ outcome }) => outcome === "found")?.database);

      replies.set(
        REPORT_READ,
        says({ ...data, mark: { entry_id: null, entries: 3 } }),
      );
      await expect(
        refusedWith(call(REPORT_TOOL, { limit: 1, cursor })),
      ).resolves.toMatchObject({ code: "report_changed" });

      replies.set(REPORT_READ, recorded("accounting.report.read", "found"));
      await expect(
        refusedWith(
          call(REPORT_TOOL, { limit: 1, cursor, lastMonth: "2026-02-01" }),
        ),
      ).resolves.toMatchObject({ code: "report_changed" });
    });

    it.each([
      [REPORT_TOOL, { limit: 501 }, "limit"],
      [REPORT_TOOL, { cursor: "0.x" }, "cursor"],
      [REPORT_TOOL, { fields: ["report.accounts.name"] }, "fields.0"],
      [REPORT_TOOL, { fields: [] }, "fields"],
      [REPORT_TOOL, { firstMonth: "0000-01-01" }, "firstMonth"],
      [REPORT_TOOL, { legalEntityId: "x" }, "legalEntityId"],
      [GAPS_TOOL, {}, "lastMonth"],
      [GAPS_TOOL, { lastMonth: "2026-01-01", limit: 501 }, "limit"],
    ])("names what is wrong with %s %o", async (name, args, field) => {
      const { code, message } = await refusedWith(call(name, args));
      expect(code).toBe("invalid_input");
      expect(message).toContain(field);
      expect(calls).toEqual(PROOF);
    });

    it.each([
      ["busy", refusal("busy"), { code: "busy", retryAfterSeconds: 2 }],
      [
        "too long",
        {
          status: 500,
          body: { code: "57014", message: "", details: "", hint: "" },
        },
        { code: "too_long" },
      ],
      [
        "an unknown month",
        says({ outcome: "refused", reason: "month_unknown" }),
        { code: "month_unknown" },
      ],
      ["not found", says({ outcome: "not_found" }), { code: "not_found" }],
    ])(
      "tells the model why it has no answer: %s",
      async (_why, reply, said) => {
        replies.set(REPORT_READ, reply);
        await expect(refusedWith(call(REPORT_TOOL))).resolves.toMatchObject(
          said,
        );
      },
    );

    it("tells the model how long to wait when the minute is used up", async () => {
      replies.set(
        "take_agent_request",
        says({ outcome: "wait", retry_after_seconds: 17 }),
      );
      await expect(refusedWith(call(REPORT_TOOL))).resolves.toMatchObject({
        code: "wait",
        retryAfterSeconds: 17,
      });
      replies.set("take_agent_request", ADMITTED);
    });

    it("answers what a report may be missing", async () => {
      const { result } = await rpc(
        await call(GAPS_TOOL, { lastMonth: "2026-02-01" }),
      );

      expect(result.structuredContent).toMatchObject({
        answer: {
          gaps: {
            entries: 2,
            currency: "usd",
            sharedCostMonths: 6,
            sharedCostMonthStarts: ["2026-02-01", "2026-01-01"],
            moreSharedCostMonths: true,
          },
        },
      });
    });

    it("gives each month once over two pages, and says on both that there are no older ones", async () => {
      const months = Array.from(
        { length: 10 },
        (_, back) => `2026-${String(10 - back).padStart(2, "0")}-01`,
      );

      const reply = RECORDED.find(
        (row) => row.handler === "accounting.report_gaps.read",
      );

      replies.set(
        "agent_read_accounting_report_gaps",
        says({
          ...z.record(z.string(), z.unknown()).parse(reply?.database.data),
          shared_cost_months: months.length,
          shared_cost_month_starts: months,
          more_shared_cost_months: false,
        }),
      );

      const pageSchema = z.object({
        answer: z.object({
          gaps: z.object({
            sharedCostMonths: z.number(),
            sharedCostMonthStarts: z.array(z.string()),
            moreSharedCostMonths: z.boolean(),
          }),
        }),
        nextCursor: z.string().optional(),
      });

      const page = async (args: { cursor?: string }) => {
        const { result } = await rpc(
          await call(GAPS_TOOL, {
            lastMonth: "2026-10-01",
            limit: 5,
            ...args,
          }),
        );

        return pageSchema.parse(result.structuredContent);
      };

      const first = await page({});
      const second = await page({ cursor: first.nextCursor });

      expect(first.nextCursor).toBeDefined();
      expect(second.nextCursor).toBeUndefined();
      expect(
        [first, second].map(
          ({ answer }) => answer.gaps.sharedCostMonthStarts.length,
        ),
      ).toEqual([5, 5]);
      expect(
        [first, second].flatMap(
          ({ answer }) => answer.gaps.sharedCostMonthStarts,
        ),
      ).toEqual(months);

      for (const { answer } of [first, second]) {
        expect(answer.gaps).toMatchObject({
          sharedCostMonths: 10,
          moreSharedCostMonths: false,
        });
      }
    });

    it.each([
      [
        "starts later",
        { opening_date: "2025-05-01" },
        {
          code: "before_opening",
          message:
            "Your books start on 1 May 2025. Choose that month or a later one.",
        },
      ],
      [
        "hasn't come to yet",
        {},
        {
          code: "month_unknown",
          message: "Your books don’t have this month yet. Choose another one.",
        },
      ],
    ])(
      "says which month to ask for when the one asked for is one the books %s",
      async (_which, more, said) => {
        replies.set(
          GAPS_READ,
          says({ outcome: "refused", reason: "month_unknown", ...more }),
        );
        await expect(
          refusedWith(call(GAPS_TOOL, { lastMonth: "2025-04-01" })),
        ).resolves.toMatchObject(said);
      },
    );

    it("says in plain words how to read an amount, and in which currency", async () => {
      const { result } = await rpc(await POST(current("tools/list")));
      const text = JSON.stringify(result);
      expect(text).toContain("Amounts are in cents: 12345 means 123.45.");
      expect(text).toContain("The answer names their currency.");
    });

    it("doesn't know a tool that belongs to a person", async () => {
      const { status, error } = await rpc(
        await call("accounting_month_change"),
      );

      expect([status, error?.code]).toEqual([200, -32_602]);
    });
  });
});
