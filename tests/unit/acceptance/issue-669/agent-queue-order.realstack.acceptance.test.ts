import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows, readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest1-harness";
import { BEGIN_AGENT_COMMAND } from "./agent-proof-harness";
import { agentEntries, reachOf } from "./agent-reach";

const WRITES =
  /(?:insert\s+into|update|delete\s+from|merge\s+into)\s+(?:only\s+)?authz\.(?:memberships|assignment_legal_entity_grants)\b/i;

const LOCKS_MEMBERS =
  /\b(?:from|join)\s+authz\.memberships\b[^;]*?\bfor\s+(?:no\s+key\s+)?update\b/i;

const NEEDS_ORGANIZATION =
  /\b(?:from|join)\s+public\.tenants\b[^;]*?\bfor\s+(?:no\s+key\s+)?update\b|\b(?:insert\s+into|update|delete\s+from|merge\s+into)\s+(?:only\s+)?public\.tenants\b/i;

const QUEUES = {
  organization:
    /private\.(?:hold_agent_work_for_organization|lock_tenant)\s*\(/,
  members: /private\.hold_agent_work_for_members\s*\(/,
  agent: /private\.hold_agent_work\s*\(/,
};

const FIRST_LOCK =
  /\bfor\s+(?:no\s+key\s+)?(?:update|share)\b|\b(?:insert\s+into|update|delete\s+from|merge\s+into)\s+(?:only\s+)?[a-z_]+\.[a-z_]+|private\.share_lock_tenant\s*\(|tenant_guard\.lock_live_assignment\s*\(|pg_advisory_xact_lock/i;

const QUEUED = {
  "tenant_guard.accept_membership_invitation(text,text)": "organization",
  "tenant_guard.change_membership_role(uuid,uuid,text,text,boolean,text,timestamp with time zone)":
    "organization",
  "tenant_guard.invite_member(uuid,text,text,text,boolean,text)":
    "organization",
  "tenant_guard.invite_worker(uuid,text,uuid,text,text,text,text,uuid,text)":
    "organization",
  "tenant_guard.revoke_membership(uuid,uuid,text)": "members",
  "tenant_guard.revoke_membership_invitation(uuid,uuid,text)": "organization",
  "tenant_guard.set_assignment_legal_entity(uuid,uuid,text,uuid,boolean,text)":
    "members",
  "tenant_guard.set_own_member_care(uuid,boolean,text)": "organization",
} as const satisfies Record<string, keyof typeof QUEUES>;

const NOT_QUEUED = {
  "platform.operator_handoff_target(uuid,uuid,text,text)":
    "shares memberships; the organization, which it locks alone, is in the list below",
  "private.give_staff_their_only_legal_entity()":
    "a trigger that only gives an entity",
  "private.grant_linked_donor_membership(uuid,uuid,uuid)":
    "only adds a donor's membership",
  "tenant_guard.redeem_account_claim(uuid,text)":
    "locks the caller's own memberships and changes only the donor's",
};

const ORGANIZATION_ALONE = {
  "platform.issue_admin_invitation(uuid,text,text,text)":
    "an operator's; no queue yet",
  "platform.operator_handoff_target(uuid,uuid,text,text)":
    "an operator's, for issue_operator_handoff; no queue yet",
  "platform.provision_tenant(text,text,text,text,text,text,text)":
    "makes the organization, so nobody works in it yet",
  "platform.set_tenant_status(uuid,text,text)":
    "takes tenant_status alone; closing an active organization has no queue yet, so suspend first",
  "private.lock_tenant(uuid)": "takes the organization's queue",
  "private.set_tenant_deductibility_default(uuid,text)":
    "takes the organization's queue through private.lock_tenant",
  "attach_backfilled_donor_avatar(uuid,uuid,uuid,uuid,text)":
    "a backfill for the service key alone; no queue yet",
};

const AGENT_COMMANDS = {
  "tenant_guard.make_agent(uuid,uuid,text,text[],timestamp with time zone)":
    "agent",
  "tenant_guard.set_agent_rights(uuid,uuid,text[],timestamp with time zone,timestamp with time zone)":
    "agent",
  "tenant_guard.stop_agent(uuid,uuid,text)": "agent",
} as const satisfies Record<string, keyof typeof QUEUES>;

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
                regexp_replace(COALESCE(pg_get_function_sqlbody(p.oid), p.prosrc), '--[^\\n]*', '', 'g') AS body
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
      ).toEqual(
        [...Object.keys(QUEUED), ...Object.keys(NOT_QUEUED)].toSorted(),
      );
    });

    it("knows every caller of private.lock_tenant, none of which may open to an agent as it is", () => {
      expect(named((body) => /private\.lock_tenant\s*\(/.test(body))).toEqual(
        CALLERS_OF_LOCK_TENANT,
      );
    });

    it("knows every function that changes the organization's row or locks it alone", () => {
      expect(named((body) => NEEDS_ORGANIZATION.test(body))).toEqual(
        Object.keys(ORGANIZATION_ALONE).toSorted(),
      );
    });

    it("knows every function that takes a queue alone, each its own one", () => {
      const taken = Object.fromEntries(
        [...bodies].flatMap(([name, body]) => {
          const queues = Object.entries(QUEUES).flatMap(([queue, call]) =>
            call.test(body) ? [queue] : [],
          );

          return queues.length > 0 ? [[name, queues.join(" and ")]] : [];
        }),
      );

      expect(taken).toEqual({
        ...QUEUED,
        ...AGENT_COMMANDS,
        ...Object.fromEntries(
          CALLERS_OF_LOCK_TENANT.map((name) => [name, "organization"]),
        ),
        "private.lock_tenant(uuid)": "organization",
      });
    });

    it.each([
      ...new Set([
        ...Object.keys(QUEUED),
        ...Object.keys(AGENT_COMMANDS),
        ...CALLERS_OF_LOCK_TENANT,
        "private.lock_tenant(uuid)",
      ]),
    ])("%s takes its queue before every other lock and every write", (name) => {
      const body = bodies.get(name) ?? "";

      const queue = Math.min(
        ...Object.values(QUEUES)
          .map((call) => body.search(call))
          .filter((place) => place > -1),
      );

      const lock = body.search(FIRST_LOCK);
      expect(queue).toBeLessThan(Number.POSITIVE_INFINITY);
      expect(lock === -1 || queue < lock).toBe(true);
    });

    it("an agent's request shares the three queues in the order of the rows", () => {
      const body = bodies.get("private.share_agent_work(uuid)") ?? "";

      expect(
        [...body.matchAll(/xact_lock_shared\(\s*[^']*'(?<key>\w+):'/g)].map(
          ({ groups }) => groups?.key,
        ),
      ).toEqual([
        "agent_work_organization",
        "agent_work_members",
        "agent_work",
      ]);
    });

    it("no agent's entry reaches a function that takes a queue alone, locks the organization or a membership alone, or changes a membership", async () => {
      const entries = await agentEntries(db);
      const { reached } = await reachOf(db, entries);
      const alone = [WRITES, LOCKS_MEMBERS, NEEDS_ORGANIZATION];

      expect(entries).toContain(BEGIN_AGENT_COMMAND);
      expect(reached).toContain("private.share_agent_work(uuid)");
      expect(
        reached.filter((name) => {
          const body = bodies.get(name) ?? "";

          return [...alone, ...Object.values(QUEUES)].some((lock) =>
            lock.test(body),
          );
        }),
      ).toEqual([]);
    });

    it("the opening of an agent's entry locks nothing before lock_live_agent has joined the queues", () => {
      const opening = bodies.get(BEGIN_AGENT_COMMAND) ?? "";
      const proof = opening.indexOf("tenant_guard.lock_live_agent(");
      expect(proof).toBeGreaterThan(-1);
      expect(proof).toBeLessThan(opening.search(FIRST_LOCK));
    });

    it("the trigger that ends an owner's agents stays out of the queue", () => {
      expect(bodies.get("private.stop_agents_of_ended_owner()")).not.toMatch(
        /agent_work|lock_tenant/,
      );
    });
  },
);
