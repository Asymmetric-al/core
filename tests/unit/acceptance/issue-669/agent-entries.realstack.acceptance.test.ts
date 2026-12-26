import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest1-harness";
import { BEGIN_AGENT_COMMAND } from "./agent-proof-harness";
import {
  EXCHANGE_ENTRIES,
  END_LIVE,
  CLOSE_CONNECTION,
  agentEntries,
  reachOf,
} from "./agent-reach";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2898: nothing the agents' entries of this database reach asks who is signed in",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("holds for the opening and for every entry that calls it", () =>
      inTx(db, async () => {
        const entries = await agentEntries(db);
        const { asked, reached, written } = await reachOf(db, entries);

        expect(entries).toContain(BEGIN_AGENT_COMMAND);
        expect(entries).toEqual(expect.arrayContaining(EXCHANGE_ENTRIES));
        expect(asked).toEqual([]);
        expect(reached).toEqual(
          expect.arrayContaining([
            END_LIVE,
            CLOSE_CONNECTION,
            "tenant_guard.lock_live_agent(uuid,uuid,uuid,bigint,text)",
            "tenant_guard.lock_live_assignment(tenant_guard.command_context,text)",
            "authz.assignment_capabilities(uuid)",
            "private.share_agent_work(uuid)",
            "private.share_lock_tenant(uuid)",
            "private.fill_audit_agent()",
            "policy tenant_guard_isolation on public.audit_logs",
          ]),
        );
        expect(written).toEqual([
          "authz.agent_authorization_requests",
          "authz.agent_connections",
          "authz.agent_tokens",
          "public.audit_logs",
        ]);
      }));
  },
);
