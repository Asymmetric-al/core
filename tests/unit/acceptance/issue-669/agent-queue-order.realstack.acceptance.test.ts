import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows, readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest1-harness";

const WRITES =
  /(?:insert\s+into|update|delete\s+from|merge\s+into)\s+(?:only\s+)?authz\.(?:memberships|assignment_legal_entity_grants)\b/i;

const LOCKS_MEMBERS =
  /from\s+authz\.memberships\b[^;]*?\bfor\s+(?:no\s+key\s+)?update\b/i;

const QUEUE = /private\.(?:hold_agent_work|lock_tenant)\s*\(/;

const FIRST_LOCK =
  /\bfor\s+(?:no\s+key\s+)?(?:update|share)\b|private\.share_lock_tenant\s*\(|tenant_guard\.lock_live_assignment\s*\(|pg_advisory_xact_lock/i;

const QUEUED = [
  "tenant_guard.accept_membership_invitation(text,text)",
  "tenant_guard.change_membership_role(uuid,uuid,text,text,boolean,text,timestamp with time zone)",
  "tenant_guard.invite_member(uuid,text,text,text,boolean,text)",
  "tenant_guard.invite_worker(uuid,text,uuid,text,text,text,text,uuid,text)",
  "tenant_guard.revoke_membership(uuid,uuid,text)",
  "tenant_guard.revoke_membership_invitation(uuid,uuid,text)",
  "tenant_guard.set_assignment_legal_entity(uuid,uuid,text,uuid,boolean,text)",
  "tenant_guard.set_own_member_care(uuid,boolean,text)",
];

const NOT_QUEUED = {
  "platform.operator_handoff_target(uuid,uuid,text,text)":
    "shares memberships and locks only an invitation alone",
  "private.give_staff_their_only_legal_entity()":
    "a trigger that only gives an entity",
  "private.grant_linked_donor_membership(uuid,uuid,uuid)":
    "only adds a donor's membership",
  "tenant_guard.redeem_account_claim(uuid,text)":
    "locks the caller's own memberships and changes only the donor's",
};

const CALLERS_OF_LOCK_TENANT = [
  "private.set_tenant_deductibility_default(uuid,text)",
  "tenant_guard.accept_membership_invitation(text,text)",
  "tenant_guard.change_membership_role(uuid,uuid,text,text,boolean,text,timestamp with time zone)",
  "tenant_guard.create_member_invitation(uuid,text,text,text,boolean,text,uuid)",
  "tenant_guard.invite_member(uuid,text,text,text,boolean,text)",
  "tenant_guard.invite_worker(uuid,text,uuid,text,text,text,text,uuid,text)",
  "tenant_guard.prepare_member_invitation(uuid,text,text,text,boolean,text,uuid,text)",
  "tenant_guard.revoke_membership_invitation(uuid,uuid,text)",
  "tenant_guard.set_own_member_care(uuid,boolean,text)",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2898: who joins the agent_work queue, and when",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const bodies = new Map<string, string>();

    beforeAll(async () => {
      await db.connect();

      const { rows } = await db.query(
        `SELECT p.oid::regprocedure::text AS name,
                regexp_replace(p.prosrc, '--[^\\n]*', '', 'g') AS body
           FROM pg_proc AS p
           JOIN pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          ORDER BY p.oid::regprocedure::text COLLATE "C"`,
      );

      for (const { name, body } of readRows(rows)) {
        bodies.set(readText(name), readText(body));
      }
    });

    afterAll(() => db.end());

    const named = (matches: (body: string) => boolean) =>
      [...bodies].flatMap(([name, body]) => (matches(body) ? [name] : []));

    it("knows every function that changes a membership or its entities, or locks a membership alone", () => {
      expect(
        named((body) => WRITES.test(body) || LOCKS_MEMBERS.test(body)),
      ).toEqual([...QUEUED, ...Object.keys(NOT_QUEUED)].toSorted());
    });

    it("knows every caller of private.lock_tenant, none of which may open to an agent as it is", () => {
      expect(named((body) => /private\.lock_tenant\s*\(/.test(body))).toEqual(
        CALLERS_OF_LOCK_TENANT,
      );
    });

    it.each([...new Set([...QUEUED, ...CALLERS_OF_LOCK_TENANT])])(
      "%s takes the queue before every other lock",
      (name) => {
        const body = bodies.get(name) ?? "";
        const queue = body.search(QUEUE);
        const lock = body.search(FIRST_LOCK);
        expect(queue).toBeGreaterThan(-1);
        expect(lock === -1 || queue < lock).toBe(true);
      },
    );

    it("private.lock_tenant takes the queue before the organization's status queue and row", () => {
      const body = bodies.get("private.lock_tenant(uuid)") ?? "";
      const queue = body.indexOf("private.hold_agent_work(");
      expect(queue).toBeGreaterThan(-1);
      expect(queue).toBeLessThan(body.search(FIRST_LOCK));
    });

    it("the trigger that ends an owner's agents stays out of the queue", () => {
      expect(bodies.get("private.stop_agents_of_ended_owner()")).not.toMatch(
        /agent_work/,
      );
    });
  },
);
