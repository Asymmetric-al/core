import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { POST as allow } from "../../../../../packages/api/src/admin/agents/allow-connection";
import {
  agentConnectionsSchema,
  connectionRequestSchema,
} from "../../../../../packages/api/src/admin/agents/answers";
import { GET as list } from "../../../../../packages/api/src/admin/agents/connections";
import { POST as endConnection } from "../../../../../packages/api/src/admin/agents/end-connection";
import { POST as endProgram } from "../../../../../packages/api/src/admin/agents/end-program";
import { AGENT_REFUSALS } from "../../../../../packages/api/src/admin/agents/refusals";
import { POST as refuse } from "../../../../../packages/api/src/admin/agents/refuse-connection";
import { createStartConnection } from "../../../../../packages/api/src/admin/agents/start-connection";
import { POST as stopAll } from "../../../../../packages/api/src/admin/agents/stop-all";
import { secretDigest } from "../../../../../packages/api/src/agent-access/secrets";
import {
  CHALLENGE,
  CLIENT,
  CORE,
  REDIRECT,
  RESOURCE,
} from "../oauth/program-requests";
import {
  administrator,
  callerHeaders,
  rpcFetch,
} from "./organization-funds-fixture";
import type { Caller } from "./organization-funds-fixture";

const REQUEST_ID = "61000000-0000-4000-3000-000000000001";
const AGENT_ID = "5d0c1a37-9b1e-0f62-3c41-7be2a90d4e15";
const ENTITY_ID = "2832f71c-72c3-4ead-6a2b-81ac6c2814d2";
const CONNECTION_ID = "a41b7e05-33d8-cf19-5e02-90c7d1f6b83a";

const located = z.object({ location: z.string() });

const refusal = z.object({ code: z.string().optional(), error: z.string() });

type Answer = { data: Json } | { error: { code: string; hint?: string } };

const QUERY = {
  response_type: "code",
  client_id: CLIENT,
  redirect_uri: REDIRECT,
  code_challenge: CHALLENGE,
  code_challenge_method: "S256",
  resource: RESOURCE,
  scope: "accounting.view offline_access",
  state: "a b+c",
};

const started = {
  request_id: REQUEST_ID,
  is_open: true,
  expires_at: "2027-01-04T10:10:00+00:00",
  client_host: "program.example",
  client_name: null,
  capabilities_asked: ["accounting.view"],
  address: "give.example",
  legal_entities: [{ id: ENTITY_ID, name: "North" }],
} satisfies Json;

const connection = {
  connection_id: CONNECTION_ID,
  client_id: CLIENT,
  client_host: "program.example",
  client_name: "Program",
  legal_entity_name: "North",
  capabilities: ["accounting.view"],
  allowed_by_name: "Anna",
  connected_at: "2027-01-04T10:00:00+00:00",
  expires_at: "2027-04-04T10:00:00+00:00",
  refreshed_at: null,
  ended_at: null,
  end_cause: null,
} satisfies Json;

const program = {
  clientId: CLIENT,
  host: "program.example",
  name: "Program",
  redirectUris: [REDIRECT],
};

const consent = {
  requestId: REQUEST_ID,
  agentId: AGENT_ID,
  legalEntityId: ENTITY_ID,
  capabilities: ["accounting.view"],
};

function call(path: string, body?: unknown) {
  const headers = new Headers(callerHeaders(administrator));
  const address = `${CORE}/api/admin/agents/${path}`;

  if (body === undefined) {
    return new NextRequest(address, { headers });
  }

  headers.set("content-type", "application/json");

  return new NextRequest(address, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("AL-2898: a person allows, refuses and ends the connections of an agent", () => {
  const calls: { name: string; args: Json }[] = [];
  const answers = new Map<string, Answer>();

  const given = (name: string, answer: Answer) => {
    answers.set(name, answer);
  };

  let proof: string | null = "password";

  const serve = (caller: Caller = administrator) => {
    vi.stubGlobal(
      "fetch",
      rpcFetch(caller, async (name, args) => {
        if (name === "check_staff_session") {
          return {
            data: {
              state: "active",
              user_id: caller.userId,
              session_id: "50000000-0000-4000-8000-000000000001",
              proof,
            },
            error: null,
          };
        }

        calls.push({ name, args });
        const answer = answers.get(name);

        if (!answer) {
          throw new Error(`Unexpected command ${name}`);
        }

        return "data" in answer
          ? { data: answer.data, error: null }
          : { data: null, error: { message: "refused", ...answer.error } };
      }),
    );
  };

  const readDocument = vi.fn(async () => ({
    ok: true as const,
    client: program,
  }));

  const start = createStartConnection({ readDocument });

  const opened = (query: Record<string, string> = QUERY) =>
    start(
      call("connections/start", {
        requestId: REQUEST_ID,
        query: `?${new URLSearchParams(query)}`,
      }),
    );

  const routes = [
    { name: "start", command: "start_agent_connection", send: () => opened() },
    {
      name: "allow",
      command: "allow_agent_connection",
      send: () => allow(call("connections/allow", consent)),
    },
    {
      name: "refuse",
      command: "refuse_agent_connection",
      send: () => refuse(call("connections/refuse", { requestId: REQUEST_ID })),
    },
    {
      name: "end a connection",
      command: "end_agent_connection",
      send: () =>
        endConnection(call("connections/end", { connectionId: CONNECTION_ID })),
    },
    {
      name: "end a program",
      command: "end_program_connections",
      send: () => endProgram(call("programs/end", { clientId: CLIENT })),
    },
    {
      name: "stop all",
      command: "stop_all_agents",
      send: () => stopAll(call("stop-all", { reason: null })),
    },
    {
      name: "list",
      command: "list_agent_connections",
      send: () => list(call(`connections?agentId=${AGENT_ID}`)),
    },
  ];

  beforeEach(() => {
    calls.length = 0;
    answers.clear();
    proof = "password";
    readDocument.mockClear();
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", CORE);
    serve();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("starts the request with what the program asked, then reads who the program is once", async () => {
    given("start_agent_connection", { data: started });
    given("check_agent_client", {
      data: { client_name: "Program", client_host: "program.example" },
    });

    const answer = await opened();

    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const body: unknown = await answer.json();
    expect(connectionRequestSchema.parse(body)).toEqual(body);
    expect(body).toEqual({
      requestId: REQUEST_ID,
      isOpen: true,
      expiresAt: started.expires_at,
      program: { clientId: CLIENT, host: "program.example", name: "Program" },
      goesTo: { kind: "website", host: "program.example" },
      address: "give.example",
      capabilitiesAsked: ["accounting.view"],
      legalEntities: [{ id: ENTITY_ID, name: "North" }],
    });
    expect(calls).toEqual([
      {
        name: "start_agent_connection",
        args: {
          p_tenant_id: administrator.tenantId,
          p_request_id: REQUEST_ID,
          p_client_id: CLIENT,
          p_redirect_uri: REDIRECT,
          p_state: "a b+c",
          p_challenge: CHALLENGE,
          p_capabilities: ["accounting.view"],
          p_address: "give.example",
        },
      },
      {
        name: "check_agent_client",
        args: {
          p_tenant_id: administrator.tenantId,
          p_request_id: REQUEST_ID,
          p_client_name: "Program",
        },
      },
    ]);
    expect(readDocument).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ clientId: CLIENT, redirectUri: REDIRECT }),
    );
  });

  it.each([
    ["the program was read before", { client_name: "Program" }],
    ["the request is over", { is_open: false }],
  ])("reads no document when %s", async (_name, change) => {
    given("start_agent_connection", { data: { ...started, ...change } });
    expect((await opened()).status).toBe(200);
    expect(readDocument).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  it("knows Core's own command line without a document, and says it runs on this computer", async () => {
    given("start_agent_connection", {
      data: { ...started, client_host: "asym" },
    });
    given("check_agent_client", { data: { client_name: "asym" } });

    const answer = await opened({
      ...QUERY,
      client_id: "asym",
      redirect_uri: "http://127.0.0.1:43117/callback",
    });

    await expect(answer.json()).resolves.toMatchObject({
      program: { clientId: "asym", name: "asym" },
      goesTo: { kind: "this_computer" },
    });
    expect(readDocument).not.toHaveBeenCalled();
  });

  it("passes no list when the program asked for no right", async () => {
    given("start_agent_connection", {
      data: { ...started, client_name: "Program", capabilities_asked: null },
    });

    const { scope: _scope, ...query } = QUERY;
    expect((await opened(query)).status).toBe(200);
    expect(calls).toMatchObject([{ args: { p_capabilities: null } }]);
  });

  it("allows nobody a program Core can't read", async () => {
    given("start_agent_connection", { data: started });

    const unread = createStartConnection({
      readDocument: async () => ({ ok: false, reason: "unreadable" }),
    });

    const answer = await unread(
      call("connections/start", {
        requestId: REQUEST_ID,
        query: `?${new URLSearchParams(QUERY)}`,
      }),
    );

    expect(answer.status).toBe(422);
    await expect(answer.json()).resolves.toMatchObject({
      code: "AGENT_PROGRAM_UNREADABLE",
    });
    expect(calls.map(({ name }) => name)).toEqual(["start_agent_connection"]);
  });

  it("sends the person back with a new code whose digest alone reaches the database", async () => {
    given("allow_agent_connection", {
      data: { redirect_uri: `${REDIRECT}?kept=1`, state: "a b+c" },
    });

    const codes = [];

    for (let turn = 0; turn < 2; turn += 1) {
      const answer = await allow(call("connections/allow", consent));
      expect(answer.status).toBe(200);
      expect(answer.headers.get("cache-control")).toBe("no-store");
      const { location } = located.parse(await answer.json());
      const address = new URL(location);
      const code = address.searchParams.get("code") ?? "";
      const digest = secretDigest("code", code)?.toString("hex");

      expect(Object.fromEntries(address.searchParams)).toEqual({
        kept: "1",
        code,
        state: "a b+c",
        iss: CORE,
      });
      expect(digest).toMatch(/^[\da-f]{64}$/);
      expect(calls.at(-1)).toEqual({
        name: "allow_agent_connection",
        args: {
          p_tenant_id: administrator.tenantId,
          p_request_id: REQUEST_ID,
          p_agent_id: AGENT_ID,
          p_legal_entity_id: ENTITY_ID,
          p_capabilities: ["accounting.view"],
          p_code_digest: `\\x${digest}`,
        },
      });
      expect(JSON.stringify(calls)).not.toContain(code);
      codes.push(code);
    }

    expect(new Set(codes).size).toBe(2);
  });

  it("allows only behind a fresh password", async () => {
    proof = null;
    const answer = await allow(call("connections/allow", consent));
    expect(answer.status).toBe(403);
    await expect(answer.json()).resolves.toMatchObject({
      code: "FRESH_PROOF_REQUIRED",
    });
    expect(calls).toEqual([]);
  });

  it("refuses back to the program, and keeps the person here when the request was over", async () => {
    given("refuse_agent_connection", {
      data: { redirect_uri: REDIRECT, state: "a b+c" },
    });

    const refused = () =>
      refuse(call("connections/refuse", { requestId: REQUEST_ID }));

    const { location } = located.parse(await (await refused()).json());

    expect(Object.fromEntries(new URL(location).searchParams)).toEqual({
      error: "access_denied",
      state: "a b+c",
      iss: CORE,
    });

    given("refuse_agent_connection", {
      data: { redirect_uri: null, state: null },
    });
    await expect((await refused()).json()).resolves.toEqual({ location: null });
  });

  it("ends one connection, a program's connections, and every agent", async () => {
    given("end_agent_connection", {
      data: {
        changed: true,
        ended_at: "2027-01-04T10:00:00+00:00",
        end_cause: "person",
      },
    });
    given("end_program_connections", { data: { connections: 2, codes: 1 } });
    given("stop_all_agents", { data: { stopped: 3 } });

    await expect(
      (
        await endConnection(
          call("connections/end", { connectionId: CONNECTION_ID }),
        )
      ).json(),
    ).resolves.toEqual({
      changed: true,
      endedAt: "2027-01-04T10:00:00+00:00",
      endCause: "person",
    });
    await expect(
      (await endProgram(call("programs/end", { clientId: CLIENT }))).json(),
    ).resolves.toEqual({ connections: 2, codes: 1 });
    await expect(
      (await stopAll(call("stop-all", { reason: "  A lost laptop " }))).json(),
    ).resolves.toEqual({ stopped: 3 });
    await stopAll(call("stop-all", { reason: "   " }));
    expect(calls.map(({ args }) => args)).toEqual([
      { p_tenant_id: administrator.tenantId, p_connection_id: CONNECTION_ID },
      { p_tenant_id: administrator.tenantId, p_client_id: CLIENT },
      { p_tenant_id: administrator.tenantId, p_reason: "A lost laptop" },
      { p_tenant_id: administrator.tenantId, p_reason: null },
    ]);
  });

  it("lists an agent's connections", async () => {
    given("list_agent_connections", {
      data: { connections: [connection], has_more: false },
    });

    const answer = await list(call(`connections?agentId=${AGENT_ID}`));
    expect(answer.headers.get("cache-control")).toBe("no-store");
    await expect(answer.json()).resolves.toEqual({
      hasMore: false,
      connections: [
        {
          id: CONNECTION_ID,
          clientId: CLIENT,
          programHost: "program.example",
          programName: "Program",
          legalEntityName: "North",
          capabilities: ["accounting.view"],
          allowedBy: "Anna",
          connectedAt: "2027-01-04T10:00:00+00:00",
          expiresAt: "2027-04-04T10:00:00+00:00",
          refreshedAt: null,
          endedAt: null,
          endCause: null,
        },
      ],
    });
    expect((await list(call("connections?agentId=1"))).status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it.each([false, true])(
    "reports hasMore=%s when 100 connections are returned",
    async (hasMore) => {
      const connections = Array.from({ length: 100 }, (_, index) => ({
        ...connection,
        connection_id: `a41b7e05-33d8-cf19-5e02-${String(index).padStart(12, "0")}`,
        ended_at: "2027-01-05T10:00:00+00:00",
        end_cause: "person",
      }));

      given("list_agent_connections", {
        data: { connections, has_more: hasMore },
      });

      const answer = await list(call(`connections?agentId=${AGENT_ID}`));
      const body = agentConnectionsSchema.parse(await answer.json());

      expect(body.connections).toHaveLength(100);
      expect(body.hasMore).toBe(hasMore);
    },
  );

  it.each([{ connections: [] }, { connections: [], has_more: "false" }])(
    "rejects a list without a boolean has_more from the database: %j",
    async (data) => {
      vi.spyOn(console, "error").mockReturnValue();
      given("list_agent_connections", { data });

      const answer = await list(call(`connections?agentId=${AGENT_ID}`));
      expect(answer.status).toBe(500);
    },
  );

  it("requires hasMore in the public connection list", () => {
    expect(agentConnectionsSchema.safeParse({ connections: [] }).success).toBe(
      false,
    );
  });

  it("starts and allows nothing while connections are off, and still ends what is there", async () => {
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "false");
    given("refuse_agent_connection", {
      data: { redirect_uri: REDIRECT, state: null },
    });
    given("end_agent_connection", {
      data: { changed: false, ended_at: null, end_cause: null },
    });
    given("end_program_connections", { data: { connections: 0, codes: 0 } });
    given("stop_all_agents", { data: { stopped: 0 } });
    given("list_agent_connections", {
      data: { connections: [], has_more: false },
    });

    const statuses: Record<string, number> = {};

    for (const { name, send } of routes) {
      statuses[name] = (await send()).status;
    }

    expect(statuses).toEqual({
      start: 409,
      allow: 409,
      refuse: 200,
      "end a connection": 200,
      "end a program": 200,
      "stop all": 200,
      list: 200,
    });
    expect(readDocument).not.toHaveBeenCalled();
  });

  it("is for an administrator's session only", async () => {
    const finance = { ...administrator, isTenantAdmin: false };
    serve(finance);

    for (const { send } of routes) {
      expect((await send()).status).toBe(403);
    }

    expect(calls).toEqual([]);
  });

  it.each(
    Object.entries(AGENT_REFUSALS).filter(
      ([code]) => !["AGENT_BUSY", "AGENT_NOT_FOUND"].includes(code),
    ),
  )("tells the person why: %s", async (code, { status, error }) => {
    given("allow_agent_connection", { error: { code: "55000", hint: code } });

    const answer = await allow(call("connections/allow", consent));
    expect(answer.status).toBe(status);
    expect(answer.headers.get("cache-control")).toContain("no-store");
    await expect(answer.json()).resolves.toMatchObject({ code, error });
  });

  it.each([
    ["P0002", 404, "AGENT_NOT_FOUND"],
    ["55P03", 409, "AGENT_BUSY"],
    ["57014", 409, "AGENT_BUSY"],
    ["40P01", 409, "AGENT_BUSY"],
    ["42501", 403, undefined],
    ["22023", 400, undefined],
    ["XX000", 500, undefined],
  ])("answers the database's %s with %i", async (code, status, named) => {
    vi.spyOn(console, "error").mockReturnValue();

    for (const { command, send } of routes) {
      given(command, { error: { code } });
      const answer = await send();
      expect(answer.status).toBe(status);
      const body = refusal.parse(await answer.json());
      expect(body.code).toBe(named);
      expect(body.error).not.toContain("refused");
    }
  });

  it("refuses a body it doesn't know, before any command", async () => {
    const bodies = [
      allow(call("connections/allow", { ...consent, tenantId: AGENT_ID })),
      allow(call("connections/allow", { ...consent, capabilities: [] })),
      allow(call("connections/allow", { ...consent, requestId: "1" })),
      refuse(call("connections/refuse", { requestId: "1" })),
      refuse(call("connections/refuse", {})),
      endConnection(call("connections/end", { connectionId: "1" })),
      endProgram(call("programs/end", { clientId: "" })),
      stopAll(call("stop-all", {})),
      stopAll(call("stop-all", { reason: "x".repeat(501) })),
      start(call("connections/start", { requestId: REQUEST_ID })),
      start(
        call("connections/start", {
          requestId: "1",
          query: `?${new URLSearchParams(QUERY)}`,
        }),
      ),
    ];

    for (const answer of await Promise.all(bodies)) {
      expect(answer.status).toBe(400);
    }

    const incomplete = await opened({ ...QUERY, code_challenge: "" });
    expect(incomplete.status).toBe(400);
    await expect(incomplete.json()).resolves.toMatchObject({
      code: "AGENT_REQUEST_INVALID",
    });
    expect(calls).toEqual([]);
  });
});
