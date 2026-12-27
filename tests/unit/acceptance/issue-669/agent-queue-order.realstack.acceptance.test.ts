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
  readFunctions,
} from "./agent-reach";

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

const LOCKS_AGENT =
  /\b(?:from|join)\s+authz\.(?:agent_connections|service_accounts)\b[^;]*?\bfor\s+(?:no\s+key\s+)?update\b|\b(?:update|delete\s+from|merge\s+into)\s+(?:only\s+)?authz\.(?:agent_connections|service_accounts)\b/i;

const LOCKS_ALONE = [
  WRITES,
  LOCKS_AGENT,
  LOCKS_MEMBERS,
  NEEDS_ORGANIZATION,
  ...Object.values(QUEUES),
];

const FIRST_LOCK =
  /\bfor\s+(?:no\s+key\s+)?(?:update|share)\b|\b(?:insert\s+into|update|delete\s+from|merge\s+into)\s+(?:only\s+)?[a-z_]+\.[a-z_]+|private\.share_lock_tenant\s*\(|tenant_guard\.lock_live_a(?:gent|ssignment)\s*\(|pg_advisory_xact_lock/i;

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
  "private.outside_journal_apply(bigint,text,uuid,uuid,timestamp with time zone,boolean)":
    "the replay after a restore, for the database's owner alone; takes the organization before every other shared row",
  "private.set_tenant_deductibility_default(uuid,text)":
    "takes the organization's queue through private.lock_tenant",
  "public.attach_backfilled_donor_avatar(uuid,uuid,uuid,uuid,text)":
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

      await inTx(db, async () => {
        for (const { place, body } of await readFunctions(db)) {
          bodies.set(place, body);
        }
      });
    });

    afterAll(() => db.end());

    const named = (matches: (body: string) => boolean) =>
      [...bodies]
        .flatMap(([name, body]) => (matches(body) ? [name] : []))
        .toSorted();

    const bodyOf = (name: string) => {
      const body = bodies.get(name);

      if (body === undefined) {
        throw new Error(`there is no function ${name}`);
      }

      return body;
    };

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
        [END_LIVE]: "agent",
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
        END_LIVE,
        ...CALLERS_OF_LOCK_TENANT,
        "private.lock_tenant(uuid)",
      ]),
    ])("%s takes its queue before every other lock and every write", (name) => {
      const body = bodyOf(name);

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
      const body = bodyOf("private.share_agent_work(uuid)");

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

    it("knows every caller of lock_live_agent and every path to the exclusive queue", () => {
      expect(named((body) => /\block_live_agent\s*\(/i.test(body))).toEqual([
        "private.agent_exchange_refusal(authz.agent_connections,uuid,text)",
        BEGIN_AGENT_COMMAND,
      ]);
      expect(
        named((body) => /\bend_live_agent_connection\s*\(/i.test(body)),
      ).toEqual(EXCHANGE_ENTRIES.toSorted());
      expect(
        named((body) => /\bclose_agent_connection\s*\(/i.test(body)),
      ).toEqual([END_LIVE]);
      const body = bodyOf(END_LIVE);
      expect(body).toMatch(
        /private\.hold_agent_work\([^;]+;\s*PERFORM private\.share_lock_tenant\([^;]+;\s*PERFORM private\.close_agent_connection\(/i,
      );
    });

    it("allows only the end helper to take its own connection for update", () => {
      const body = bodyOf(CLOSE_CONNECTION);
      expect(body).toMatch(
        /FROM authz\.agent_connections AS c\s+WHERE c\.tenant_id = p_tenant_id AND c\.id = p_connection_id FOR UPDATE;/i,
      );
      expect(body).toMatch(
        /UPDATE authz\.agent_connections SET ended_at = [^;]+ WHERE tenant_id = p_tenant_id AND id = p_connection_id;/i,
      );
    });

    const alone = async () => {
      const entries = await agentEntries(db);
      const { texts } = await reachOf(db, entries);

      return [...texts].flatMap(([place, text]) => {
        let checked = text;

        if (place === END_LIVE) {
          checked = text.replace(
            "private.hold_agent_work(p_connection.tenant_id)",
            "",
          );
        }

        if (place === CLOSE_CONNECTION) {
          checked = text
            .replace(
              /from authz\.agent_connections as c\s+where c\.tenant_id = p_tenant_id and c\.id = p_connection_id for update;/,
              "",
            )
            .replace(
              /update authz\.agent_connections set ended_at = pg_catalog\.clock_timestamp\(\), end_cause = p_cause\s+where tenant_id = p_tenant_id and id = p_connection_id;/,
              "",
            );
        }

        return LOCKS_ALONE.some((lock) => lock.test(checked)) ? [place] : [];
      });
    };

    it("no agent's entry reaches a function that takes a queue alone, locks the organization, a membership, an agent or a connection alone, or changes one", () =>
      inTx(db, async () => {
        const entries = await agentEntries(db);
        const { reached } = await reachOf(db, entries);
        expect(entries).toContain(BEGIN_AGENT_COMMAND);
        expect(reached).toContain("private.share_agent_work(uuid)");

        const commands = await reachOf(
          db,
          entries.filter((entry) => !EXCHANGE_ENTRIES.includes(entry)),
        );

        expect(commands.reached).not.toContain(END_LIVE);
        expect(commands.reached).not.toContain(CLOSE_CONNECTION);
        await expect(alone()).resolves.toEqual([]);
      }));

    it.each([
      "PERFORM 1 FROM authz.agent_connections WHERE id = p FOR UPDATE;",
      "PERFORM 1 FROM authz.service_accounts WHERE id = p FOR NO KEY UPDATE;",
      "UPDATE authz.agent_connections SET ended_at = NULL WHERE id = p;",
      "UPDATE authz.service_accounts SET updated_at = NULL WHERE id = p;",
      "DELETE FROM authz.agent_connections WHERE id = p;",
      "DELETE FROM authz.service_accounts WHERE id = p;",
      "PERFORM 1 FROM public.tenants WHERE id = p FOR UPDATE;",
      "PERFORM private.hold_agent_work(p);",
    ])("notices an agent's entry that locks alone: %s", (text) =>
      inTx(db, async () => {
        await db.query(
          `CREATE FUNCTION tenant_guard.al2898_entry(p uuid) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $planted$
           BEGIN PERFORM tenant_guard.begin_agent_command(p, NULL, NULL, 'accounting.view'); ${text} END $planted$`,
        );
        await expect(alone()).resolves.toEqual([
          "tenant_guard.al2898_entry(uuid)",
        ]);
      }),
    );

    it("notices a command that proves an agent before it takes its queue", () => {
      const body =
        "PERFORM tenant_guard.lock_live_agent(a, b, c, 1, 'd'); PERFORM private.hold_agent_work(p);";

      expect(body.search(FIRST_LOCK)).toBe(body.indexOf("tenant_guard."));
    });

    it("the opening of an agent's entry locks nothing before lock_live_agent has joined the queues", () => {
      const opening = bodyOf(BEGIN_AGENT_COMMAND);
      const proof = opening.indexOf("tenant_guard.lock_live_agent(");
      expect(proof).toBeGreaterThan(-1);
      expect(opening.slice(0, proof)).not.toMatch(FIRST_LOCK);
    });

    it("the trigger that ends an owner's agents stays out of the queue", () => {
      expect(bodyOf("private.stop_agents_of_ended_owner()")).not.toMatch(
        /agent_work|lock_tenant/,
      );
    });
  },
);
