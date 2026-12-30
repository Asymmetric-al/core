import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest1-harness";
import {
  AGENT_ENTRIES,
  BEGIN_AGENT_COMMAND,
  TAKE_REQUEST,
} from "./agent-proof-harness";
import {
  EXCHANGE_ENTRIES,
  END_LIVE,
  CLOSE_CONNECTION,
  OWN_ASSIGNMENTS,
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

        expect(entries).toEqual(
          [
            BEGIN_AGENT_COMMAND,
            ...AGENT_ENTRIES,
            ...EXCHANGE_ENTRIES,
          ].toSorted(),
        );
        expect(asked).toEqual([]);
        expect(reached).toEqual(
          expect.arrayContaining([
            END_LIVE,
            CLOSE_CONNECTION,
            OWN_ASSIGNMENTS,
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
          "private.agent_request_counts",
          "public.audit_logs",
        ]);
      }));

    it("names the organization, or one membership of it, wherever an entry without the opening reads memberships, so a person in the request adds no row", () =>
      inTx(db, async () => {
        const { texts: opened } = await reachOf(db, await agentEntries(db));

        const entries = (await agentEntries(db)).filter(
          (entry) =>
            entry !== BEGIN_AGENT_COMMAND &&
            !opened.get(entry)?.includes("begin_agent_command"),
        );

        const { texts } = await reachOf(db, entries);

        const reads = [...texts].flatMap(([place, text]) =>
          [...text.matchAll(/\bauthz\.memberships(?:\s+as)?\s+(\w+)/g)].map(
            ([, alias]) => ({
              place,
              isNamed: new RegExp(
                `\\b${alias}\\.(?:tenant_id = (?:p_tenant_id|\\w+\\.tenant_id)|id = p_assignment_id)\\b`,
              ).test(text),
            }),
          ),
        );

        expect(entries).toEqual([...EXCHANGE_ENTRIES, TAKE_REQUEST].toSorted());
        expect(reads.filter(({ isNamed }) => !isNamed)).toEqual([]);
        expect(reads.map(({ place }) => place)).toEqual(
          expect.arrayContaining(entries),
        );
      }));

    it("takes a token's digest, an address and months from a request, and no id of any row", () =>
      inTx(db, async () => {
        const { rows } = await db.query<{ asked: string }>(
          `SELECT pg_get_function_identity_arguments(p.oid) AS asked
             FROM pg_proc AS p
            WHERE (p.pronamespace = 'public'::regnamespace AND p.proname = ANY($1))
               OR p.oid = ANY($2::regprocedure[])`,
          [AGENT_ENTRIES.map((entry) => entry.split(/[.(]/)[1]), AGENT_ENTRIES],
        );

        expect(rows).toHaveLength(AGENT_ENTRIES.length * 2);

        for (const { asked } of rows) {
          expect(asked).toMatch(
            /^(?:p_tenant_id uuid, )?p_access_digest bytea, p_address text(?:, p_first_month date)?(?:, p_last_month date)?$/,
          );
        }
      }));
  },
);
