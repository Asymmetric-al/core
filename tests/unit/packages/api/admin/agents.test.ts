import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { agentsSchema } from "../../../../../packages/api/src/admin/agents/answers";
import { GET as list } from "../../../../../packages/api/src/admin/agents/list";
import { POST as make } from "../../../../../packages/api/src/admin/agents/make";
import { POST as setRights } from "../../../../../packages/api/src/admin/agents/set-rights";
import { POST as stop } from "../../../../../packages/api/src/admin/agents/stop";
import { CORE } from "../oauth/program-requests";
import {
  administrator,
  callerHeaders,
  rpcFetch,
} from "./organization-funds-fixture";
import type { Caller } from "./organization-funds-fixture";

const AGENT_ID = "62000000-0000-4000-8000-000000000001";
const UPDATED = "2027-01-04T10:00:00.123456+00:00";
const END = "2027-04-04T00:00:00.000Z";

const rights = {
  agentId: AGENT_ID,
  capabilities: ["accounting.view"],
  expiresAt: END,
};

const books = {
  agent_id: AGENT_ID,
  name: "Books",
  is_active: true,
  owner_membership_id: "65000000-0000-4000-8000-000000000001",
  owner_name: "Anna",
  is_own: true,
  rights: [
    { capability: "accounting.view", offered: true, held_by_owner: false },
  ],
  expires_at: END,
  made_at: "2027-01-04T09:00:00.654321+00:00",
  updated_at: UPDATED,
  stopped_at: null,
  stop_cause: null,
} satisfies Json;

type Body = Readonly<Record<string, string | readonly string[] | null>>;

type Answer = { data: Json } | { error: { code: string; hint?: string } };

function call(path: string, body?: Body) {
  const headers = new Headers(callerHeaders(administrator));
  const address = `${CORE}/api/admin/agents${path}`;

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

describe("AL-2310: an administrator makes an agent, limits it and stops it", () => {
  const calls: { name: string; args: Json }[] = [];
  let answer: Answer = { data: null };
  let proof: string | null = "password";
  let website: Json = [];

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

        if (name === "organization_website_host") {
          return { data: website, error: null };
        }

        calls.push({ name, args });

        return "data" in answer
          ? { data: answer.data, error: null }
          : { data: null, error: { message: "refused", ...answer.error } };
      }),
    );
  };

  const sends = {
    list: () => list(call("")),
    make: () => make(call("", { ...rights, name: "Books" })),
    "set rights": () =>
      setRights(call("/rights", { ...rights, updatedAt: UPDATED })),
    stop: () => stop(call("/stop", { agentId: AGENT_ID, reason: null })),
  };

  beforeEach(() => {
    calls.length = 0;
    proof = "password";
    website = [{ host: "give.sample-mission.org" }];
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", CORE);
    serve();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("lists the agents, and goes on from the key it gave", async () => {
    answer = {
      data: {
        agents: [books],
        next: {
          is_active: false,
          made_at: books.made_at,
          agent_id: AGENT_ID,
        },
      },
    };

    const first = await list(call(""));
    expect(first.headers.get("cache-control")).toBe("no-store");

    const { next, ...shown } = agentsSchema.parse(await first.json());

    expect(shown).toEqual({
      canConnect: true,
      programAddress: {
        state: "live",
        address: "https://give.sample-mission.org/api/mcp",
      },
      rightsToGive: ["accounting.view"],
      agents: [
        {
          id: AGENT_ID,
          name: "Books",
          isActive: true,
          isOwn: true,
          ownerName: "Anna",
          rights: [
            {
              capability: "accounting.view",
              isOffered: true,
              isHeldByOwner: false,
            },
          ],
          expiresAt: END,
          updatedAt: UPDATED,
          stoppedAt: null,
          stopCause: null,
        },
      ],
    });

    await list(call(`?${new URLSearchParams({ after: next ?? "" })}`));

    expect(calls.map(({ args }) => args)).toEqual([
      { p_tenant_id: administrator.tenantId },
      {
        p_tenant_id: administrator.tenantId,
        p_after_is_active: false,
        p_after_made_at: books.made_at,
        p_after_agent_id: AGENT_ID,
      },
    ]);
    expect((await list(call("?after=live~1~2"))).status).toBe(404);
    expect(calls).toHaveLength(2);
  });

  it("has no address for programs while the organization has no website", async () => {
    answer = { data: { agents: [], next: null } };
    website = [];

    await expect((await list(call(""))).json()).resolves.toMatchObject({
      canConnect: true,
      programAddress: { state: "none" },
    });
  });

  it("says so when it can't read the organization's website", async () => {
    answer = { data: { agents: [], next: null } };

    for (const unread of [null, [{ host: 1 }]]) {
      website = unread;

      await expect((await list(call(""))).json()).resolves.toMatchObject({
        programAddress: { state: "unread" },
      });
    }
  });

  it("makes an agent and changes its rights with what the person chose", async () => {
    answer = { data: { agent_id: AGENT_ID, changed: true } };

    for (const send of [sends.make, sends["set rights"]]) {
      const saved = await send();
      expect(saved.status).toBe(200);
      await expect(saved.json()).resolves.toEqual({
        agentId: AGENT_ID,
        changed: true,
      });
    }

    const lent = {
      p_tenant_id: administrator.tenantId,
      p_agent_id: AGENT_ID,
      p_capabilities: ["accounting.view"],
      p_expires_at: END,
    };

    expect(calls).toEqual([
      { name: "make_agent", args: { ...lent, p_name: "Books" } },
      {
        name: "set_agent_rights",
        args: { ...lent, p_expected_updated_at: UPDATED },
      },
    ]);
  });

  it("asks for the password before it gives rights, and not before it stops", async () => {
    proof = null;
    answer = { data: { changed: true } };

    for (const send of [sends.make, sends["set rights"]]) {
      const refused = await send();
      expect(refused.status).toBe(403);
      await expect(refused.json()).resolves.toMatchObject({
        code: "FRESH_PROOF_REQUIRED",
      });
    }

    expect(calls).toEqual([]);
    expect((await sends.stop()).status).toBe(200);
  });

  it("makes no agent while connections are off, and still limits and stops", async () => {
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "false");
    answer = { data: { agent_id: AGENT_ID, changed: true } };
    const refused = await sends.make();
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toMatchObject({
      code: "AGENT_CONNECTIONS_OFF",
    });
    expect((await sends["set rights"]()).status).toBe(200);
    expect((await sends.stop()).status).toBe(200);
    answer = { data: { agents: [], next: null } };
    await expect((await sends.list()).json()).resolves.toEqual({
      canConnect: false,
      programAddress: null,
      rightsToGive: ["accounting.view"],
      agents: [],
      next: null,
    });
  });

  it("stops one agent, with the reason or without", async () => {
    answer = { data: { changed: true } };
    await sends.stop();
    await stop(call("/stop", { agentId: AGENT_ID, reason: " A lost laptop " }));
    expect(calls.map(({ args }) => args)).toEqual(
      [null, "A lost laptop"].map((reason) => ({
        p_tenant_id: administrator.tenantId,
        p_agent_id: AGENT_ID,
        p_reason: reason,
      })),
    );
  });

  it("is for an administrator's session only", async () => {
    serve({ ...administrator, isTenantAdmin: false });

    for (const send of Object.values(sends)) {
      expect((await send()).status).toBe(403);
    }

    expect(calls).toEqual([]);
  });

  it("says that somebody else changed the agent", async () => {
    answer = { error: { code: "40001" } };
    const refused = await sends["set rights"]();
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toMatchObject({
      code: "AGENT_CHANGED",
    });
  });

  it("refuses a body it doesn't know, before any command", async () => {
    const bodies = [
      make(call("", rights)),
      make(call("", { ...rights, name: "Books", expiresAt: "tomorrow" })),
      make(call("", { ...rights, name: "Books", tenantId: AGENT_ID })),
      setRights(call("/rights", rights)),
      stop(call("/stop", { agentId: AGENT_ID })),
    ];

    for (const refused of await Promise.all(bodies)) {
      expect(refused.status).toBe(400);
    }

    expect(calls).toEqual([]);
  });
});
