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
  /\bfor\s+(?:no\s+key\s+)?(?:update|share)\b|\b(?:insert\s+into|update|delete\s+from|merge\s+into)\s+(?:only\s+)?[a-z_]+\.[a-z_]+|private\.share_lock_tenant\s*\(|tenant_guard\.lock_live_a(?:gent|ssignment)\s*\(|private\.lock_own_agent_request\s*\(|pg_advisory_xact_lock/i;

const CHANGES_ADDRESS =
  /\b(?:update|delete\s+from|merge\s+into)\s+(?:only\s+)?public\.(?:site_domains|sites)\b|\binsert\s+into\s+public\.(?:site_domains|sites)\b[^;]*?\bdo\s+update\b/i;

const CHANGES_NO_LIVE_ADDRESS = {
  "platform.release_fenced_site_domain(uuid,text,bigint,text,timestamp with time zone,jsonb)":
    "deletes only a fenced claim, whose address the fence already took away",
  "platform.record_domain_attachment(uuid,text,text)":
    "records who attached a name; an active name stays active",
  "private.activate_site_domain(uuid,text,uuid,uuid)":
    "makes a name active, and fills the main address only while it is empty",
  "private.claim_site_domain(uuid,uuid,timestamp with time zone,jsonb)":
    "changes only a name that is not active yet",
  "private.record_site_domain_check(uuid,bigint,timestamp with time zone,text,uuid,uuid,jsonb)":
    "the proofs that come before a name is active",
  "private.save_website_recheck(uuid,bigint,timestamp with time zone,boolean,boolean,boolean,text,timestamp with time zone)":
    "the result of a check and nothing else",
  "tenant_guard.set_site_identity(uuid,uuid,text,boolean)":
    "a Site's name and footer",
  "tenant_guard.set_site_status(uuid,uuid,text)":
    "a default Site cannot be switched off (sites_check)",
};

const ERASE = "private.erase_person(uuid,uuid,uuid,uuid,uuid,text)";
const CLOSE = "public.close_account(uuid,uuid)";

const QUEUED = {
  [ERASE]: "members",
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
  "private.end_memberships(uuid,uuid[])":
    "only erase_person and close_account call this helper, after taking each membership queue",
  "platform.operator_handoff_target(uuid,uuid,text,text)":
    "shares memberships; the organization, which it locks alone, is in the list below",
  "private.give_staff_their_only_legal_entity()":
    "a trigger that only gives an entity",
  "private.grant_linked_donor_membership(uuid,uuid,uuid)":
    "only adds a donor's membership",
  "private.lock_donor_move(uuid,uuid,boolean)":
    "locks every membership of one login, staff rows included, in id order to recheck a donor move; waits up to its lock limit",
  "private.transfer_donor_rights(uuid,uuid,uuid,boolean,text,text)":
    "moves only the donor membership between logins in one organization",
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
  "private.support_mail_places(timestamp with time zone)":
    "reads whether the organization is active and locks only the oldest held row for each address (FOR UPDATE OF c)",
  "public.crm_duplicate_scans_due(integer)":
    "only the scan rows are locked for update, to rotate the next offer",
  "public.attach_backfilled_donor_avatar(uuid,uuid,uuid,uuid,text)":
    "a backfill for the service key alone; no queue yet",
  "public.expire_support_mail(integer)":
    "the service job reads whether the organization is active and locks only the message and its custody row",
  "public.mail_receiving_due(text,integer)":
    "the receiving job, for the service key alone; it reads whether the organization is active and locks only receiving rows and messages (FOR UPDATE OF)",
  "public.support_mail_page(integer,uuid[],timestamp with time zone)":
    "the mail schedule, for the service key alone; it reads whether the organization is active and locks only kept mail and reviews (FOR UPDATE OF)",
};

const AGENT_COMMANDS = {
  "tenant_guard.allow_agent_connection(uuid,uuid,uuid,uuid,text[],bytea)":
    "agent",
  "tenant_guard.end_agent_connection(uuid,uuid)": "agent",
  "tenant_guard.end_program_connections(uuid,text)": "agent",
  "tenant_guard.make_agent(uuid,uuid,text,text[],timestamp with time zone)":
    "agent",
  "tenant_guard.set_agent_rights(uuid,uuid,text[],timestamp with time zone,timestamp with time zone)":
    "agent",
  "tenant_guard.stop_agent(uuid,uuid,text)": "agent",
  "tenant_guard.stop_all_agents(uuid,text)": "agent",
} as const satisfies Record<string, keyof typeof QUEUES>;

const ADDRESS_COMMANDS = {
  "platform.fence_site_domain(uuid,text,bigint,text,text)": "agent",
  "platform.replace_site_primary_domain(uuid,uuid,text,bigint,text,text,text)":
    "agent",
  "tenant_guard.fence_site_domain(uuid,text,bigint,text,text)": "agent",
  "tenant_guard.replace_site_primary_domain(uuid,uuid,text,bigint,text,text,text)":
    "agent",
} as const satisfies Record<string, keyof typeof QUEUES>;

const FENCE_ADDRESS =
  "private.fence_site_domain(uuid,text,bigint,text,text,uuid,uuid)";

const REPLACE_ADDRESS =
  "private.replace_site_primary_domain(uuid,uuid,text,bigint,text,text,text,uuid,uuid)";

const TAKES_LIVE_ADDRESS = {
  [FENCE_ADDRESS]:
    "fences a live name; takes no queue itself, its callers hold the agent queue",
  [REPLACE_ADDRESS]:
    "may fence the old main address; takes no queue itself, its callers hold the agent queue",
};

const CALLS_TAKES_LIVE_ADDRESS =
  /\bprivate\.(?:fence_site_domain|replace_site_primary_domain)\s*\(/i;

const LOST_ADDRESS = "private.end_connections_of_lost_address()";

const OWN_REQUESTS_FIRST = new Map([
  [
    "tenant_guard.allow_agent_connection(uuid,uuid,uuid,uuid,text[],bytea)",
    /v_request := private\.lock_own_agent_request\(v_ctx, p_request_id\);/,
  ],
  [
    "tenant_guard.end_program_connections(uuid,text)",
    /PERFORM 1\s+FROM authz\.agent_authorization_requests AS request\s[^;]+FOR UPDATE;/,
  ],
]);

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
        [CLOSE]: "members",
        ...AGENT_COMMANDS,
        ...ADDRESS_COMMANDS,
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
        ...Object.keys(ADDRESS_COMMANDS),
        END_LIVE,
        ...CALLERS_OF_LOCK_TENANT,
        "private.lock_tenant(uuid)",
      ]),
    ])("%s takes its queue before every other lock and every write", (name) => {
      const body = bodyOf(name).replace(OWN_REQUESTS_FIRST.get(name) ?? "", "");

      const queue = Math.min(
        ...Object.values(QUEUES)
          .map((call) => body.search(call))
          .filter((place) => place > -1),
      );

      const lock = body.search(FIRST_LOCK);
      expect(queue).toBeLessThan(Number.POSITIVE_INFINITY);
      expect(lock === -1 || queue < lock).toBe(true);
    });

    it("only erasure and closure end memberships, after queuing every affected organization", () => {
      expect(
        named((body) => /private\.end_memberships\s*\(/.test(body)),
      ).toEqual([ERASE, CLOSE]);

      const erasure = bodyOf(ERASE);

      expect(
        erasure.indexOf("private.hold_agent_work_for_members(p_tenant_id)"),
      ).toBeGreaterThanOrEqual(0);
      expect(erasure.indexOf("private.end_memberships(")).toBeGreaterThan(
        erasure.search(QUEUES.members),
      );

      const closure = bodyOf(CLOSE);
      const before = closure.slice(0, closure.search(QUEUES.members));

      expect(before).toMatch(/array_agg\(t.id ORDER BY t.id\)/i);
      expect(before).toMatch(
        /FOREACH v_tenant IN ARRAY v_tenants LOOP\s*PERFORM\s*$/i,
      );
      expect(before).not.toMatch(WRITES);
      expect(before).not.toMatch(LOCKS_MEMBERS);
      expect(closure).toMatch(
        /private\.hold_agent_work_for_members\(v_tenant\);\s*PERFORM private\.share_lock_tenant\(v_tenant\);\s*END LOOP;/i,
      );
      expect(closure.indexOf("private.end_memberships(")).toBeGreaterThan(
        closure.search(QUEUES.members),
      );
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
      ).toEqual([
        LOST_ADDRESS,
        END_LIVE,
        "tenant_guard.end_agent_connection(uuid,uuid)",
        "tenant_guard.end_program_connections(uuid,text)",
      ]);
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

    it.each(["private.stop_agents_of_ended_owner()", LOST_ADDRESS])(
      "the trigger %s stays out of the queue",
      (name) => {
        expect(bodyOf(name)).not.toMatch(/agent_work|lock_tenant/);
      },
    );

    it.each([...OWN_REQUESTS_FIRST])(
      "%s locks only the person's requests before its queue",
      (name, ownRequests) => {
        const body = bodyOf(name);
        const found = body.search(ownRequests);
        expect(found).toBeGreaterThan(-1);
        expect(found).toBeLessThan(body.search(QUEUES.agent));
      },
    );

    it("whoever holds the queue never waits for a program's request", () => {
      const body = bodyOf("tenant_guard.end_program_connections(uuid,text)");
      const queued = body.slice(body.search(QUEUES.agent));
      expect(queued).toMatch(/FOR UPDATE NOWAIT/);
      expect(queued.replaceAll("FOR UPDATE NOWAIT", "")).not.toMatch(
        /\bfor\s+(?:no\s+key\s+)?(?:update|share)\b/i,
      );
    });

    it("knows every function that changes a Site or its names, and which of them take a live address away", () => {
      expect(named((body) => CHANGES_ADDRESS.test(body))).toEqual(
        [
          ...Object.keys(CHANGES_NO_LIVE_ADDRESS),
          ...Object.keys(TAKES_LIVE_ADDRESS),
        ].toSorted(),
      );
    });

    it("only the queued commands, and the replacement they run, call a function that takes a live address away", () => {
      expect(named((body) => CALLS_TAKES_LIVE_ADDRESS.test(body))).toEqual(
        [...Object.keys(ADDRESS_COMMANDS), REPLACE_ADDRESS].toSorted(),
      );
    });

    it.each(Object.keys(ADDRESS_COMMANDS))(
      "%s holds the agent queue before it takes the address away",
      (name) => {
        const body = bodyOf(name);
        const queue = body.search(QUEUES.agent);
        expect(queue).toBeGreaterThan(-1);
        expect(queue).toBeLessThan(body.search(CALLS_TAKES_LIVE_ADDRESS));
      },
    );

    it.each(Object.keys(TAKES_LIVE_ADDRESS))(
      "no request may run %s itself",
      async (name) => {
        const { rows } = await db.query(
          `SELECT role FROM unnest(ARRAY['public', 'anon', 'authenticated', 'service_role']) AS role
          WHERE has_function_privilege(role, $1::regprocedure, 'EXECUTE')`,
          [name],
        );

        expect(rows).toEqual([]);
      },
    );
  },
);
