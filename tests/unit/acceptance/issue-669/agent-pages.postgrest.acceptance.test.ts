import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  agentConnectionsSchema,
  agentSavedSchema,
  agentStoppedSchema,
  agentsSchema,
  agentsStoppedSchema,
} from "@asym/api/admin/agents/answers";

import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import { agentWithBooks } from "./agent-reads-harness";
import type { AgentWithBooks } from "./agent-reads-harness";
import { requireLocalStack } from "./local-stack";
import { signInForReal } from "./real-sign-in";

const url = process.env.WP3_TENANT_IT_URL;
const database = process.env.WP3_TENANT_IT_DATABASE_URL;
const service = process.env.WP3_TENANT_IT_SERVICE_KEY;
const anon = process.env.WP3_TENANT_IT_ANON_KEY;
const ready = [url, database, service, anon].every(Boolean);

const CORE = "https://admin.asymmetric.al";

test.runIf(process.env.GITHUB_JOB === "local-supabase")(
  "the local-supabase job names the stack of this suite (fails, never skips)",
  () => expect(ready).toBe(true),
);

async function pageHandlers() {
  const [list, make, rights, stop, stopAll, connections] = await Promise.all([
    import("../../../../packages/api/src/admin/agents/list"),
    import("../../../../packages/api/src/admin/agents/make"),
    import("../../../../packages/api/src/admin/agents/set-rights"),
    import("../../../../packages/api/src/admin/agents/stop"),
    import("../../../../packages/api/src/admin/agents/stop-all"),
    import("../../../../packages/api/src/admin/agents/connections"),
  ]);

  return {
    list: list.GET,
    make: make.POST,
    rights: rights.POST,
    stop: stop.POST,
    stopAll: stopAll.POST,
    connections: connections.GET,
  };
}

type Body = Readonly<Record<string, string | readonly string[] | null>>;

describe.skipIf(!ready)(
  "AL-2310: the page for agents makes, changes, shows and stops agents in a real database",
  () => {
    const db = new Client({ connectionString: database });

    let world: AgentWithBooks;
    let session = "";

    let page: Awaited<ReturnType<typeof pageHandlers>>;

    beforeAll(async () => {
      assert(url && service && anon);
      requireLocalStack(url, db);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", anon);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", anon);
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", service);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", CORE);
      vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
      page = await pageHandlers();

      await db.connect();
      await db.query("BEGIN");
      world = await agentWithBooks(db, `a-${randomUUID()}.example`);
      await db.query("COMMIT");
      session = await signInForReal(
        db,
        { url, anon },
        { user: world.anna.user, tenant: world.tenant },
      );
    }, 90_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await db.query("ROLLBACK");

      const { rows } = await db.query(
        "SELECT DISTINCT user_id FROM authz.memberships WHERE tenant_id = $1",
        [world.tenant],
      );

      await removeTenantsAndLogins(db, {
        tenants: [world.tenant],
        users: readRows(rows).map(({ user_id }) => readText(user_id)),
      });
      await db.end();
    }, 60_000);

    const asked = (path: string, body?: Body) =>
      new NextRequest(`${CORE}/api/admin/agents${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          authorization: `Bearer ${session}`,
          "content-type": "application/json",
          "x-asym-role-class": "staff",
          "x-asym-tenant": world.tenant,
          "x-asym-assignment": world.anna.assignment,
        },
        body: body && JSON.stringify(body),
      });

    const listed = async () => {
      const answer = await page.list(asked(""));
      expect(answer.status).toBe(200);

      return agentsSchema.parse(await answer.json());
    };

    it("does everything an administrator can do there", async () => {
      const before = await listed();
      expect(before).toMatchObject({
        canConnect: true,
        rightsToGive: ["accounting.view"],
        agents: [
          {
            id: world.agent.id,
            isActive: true,
            isOwn: true,
            rights: [
              {
                capability: "accounting.view",
                isOffered: true,
                isHeldByOwner: true,
              },
            ],
          },
        ],
        next: null,
      });

      const programs = await page.connections(
        asked(`/connections?agentId=${world.agent.id}`),
      );

      const { connections } = agentConnectionsSchema.parse(
        await programs.json(),
      );

      expect(connections.length).toBeGreaterThan(0);

      const anyId = randomUUID().replace(/-4(.{3})-./, "-0$1-0");

      const made = await page.make(
        asked("", {
          agentId: anyId,
          name: "Monthly reports",
          capabilities: ["accounting.view"],
          expiresAt: "2100-01-01T00:00:00.000Z",
        }),
      );

      expect(agentSavedSchema.parse(await made.json())).toEqual({
        agentId: anyId,
        changed: true,
      });

      const mine = (await listed()).agents.find(({ id }) => id === anyId);
      assert(mine);
      expect(mine).toMatchObject({ name: "Monthly reports", isOwn: true });

      const fewer = {
        agentId: anyId,
        capabilities: [],
        expiresAt: null,
        updatedAt: mine.updatedAt,
      };

      const changed = await page.rights(asked("/rights", fewer));
      expect(agentSavedSchema.parse(await changed.json()).changed).toBe(true);

      const late = await page.rights(
        asked("/rights", { ...fewer, capabilities: ["accounting.view"] }),
      );

      expect(late.status).toBe(409);
      expect((await listed()).agents).toContainEqual(
        expect.objectContaining({ id: anyId, rights: [], expiresAt: null }),
      );

      const stopped = await page.stop(
        asked("/stop", { agentId: anyId, reason: null }),
      );

      expect(agentStoppedSchema.parse(await stopped.json())).toEqual({
        changed: true,
      });

      const rest = await page.stopAll(asked("/stop-all", { reason: null }));
      expect(agentsStoppedSchema.parse(await rest.json())).toEqual({
        stopped: 1,
      });

      const after = await listed();
      expect(
        after.agents.map(({ isActive, stopCause }) => [isActive, stopCause]),
      ).toEqual([
        [false, "person"],
        [false, "person"],
      ]);
    }, 60_000);
  },
);
