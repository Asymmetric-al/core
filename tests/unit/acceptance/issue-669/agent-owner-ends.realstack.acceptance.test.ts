import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  enterAs,
  inTx,
  outcomeOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import {
  acceptAs,
  endAssignment,
} from "../issue-3581/assignment-legal-entities-harness";
import {
  LENDABLE,
  LIVE,
  administrators,
  agentAudits,
  agentRow,
  changeRole,
  insertLiveAgents,
  made,
  makeAgent,
  setRights,
  stopAgent,
  stoppedBy,
} from "./agent-commands-harness";
import { REFUSED, accountOf, actAsAgent, memberOf, one } from "./nhi-harness";

const WRITERS = [
  "private.end_memberships(uuid,uuid[])",
  "private.grant_linked_donor_membership(uuid,uuid,uuid)",
  "private.outside_journal_apply_identity(bigint,text,uuid,uuid,uuid,timestamp with time zone,boolean,uuid,uuid)",
  "private.outside_journal_end_donor_account(uuid,uuid,uuid)",
  "private.transfer_donor_rights(uuid,uuid,uuid,boolean,text,text)",
  "tenant_guard.accept_membership_invitation(text,text)",
  "tenant_guard.change_membership_role(uuid,uuid,text,text,boolean,text,timestamp with time zone)",
  "tenant_guard.redeem_account_claim(uuid,text)",
  "tenant_guard.revoke_membership(uuid,uuid,text)",
  "tenant_guard.set_own_member_care(uuid,boolean,text)",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-2310: an agent ends with its owner", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("follows Anna as the ticket tells it: refused rights, Ben's stop, her move, her return and a new agent", () =>
    inTx(db, async () => {
      const { anna, ben, tenant } = await administrators(db);
      await expect(
        makeAgent(db, anna, { capabilities: ["sites.manage"] }),
      ).resolves.toMatchObject({ hint: "AGENT_RIGHT_NOT_OFFERED" });
      const books = await made(db, anna);
      await expect(
        setRights(db, ben, books.id, {
          capabilities: [],
          version: books.version,
        }),
      ).resolves.toMatchObject({ hint: "AGENT_NOT_YOURS" });

      const claim = {
        tenant,
        agent: books.id,
        owner: anna.assignment,
        epoch: 0,
        capability: LENDABLE,
      };

      await expect(actAsAgent(db, claim)).resolves.toMatchObject({ ok: true });

      const moved = await changeRole(db, ben, anna.assignment, {
        staffRole: "development",
        isAdmin: true,
      });

      expect(moved).not.toBe(anna.assignment);
      await expect(agentRow(db, books.id)).resolves.toEqual(
        stoppedBy("owner_changed"),
      );

      await expect(
        changeRole(db, ben, moved, { staffRole: "finance", isAdmin: true }),
      ).resolves.toBe(anna.assignment);
      await expect(agentRow(db, books.id)).resolves.toEqual(
        stoppedBy("owner_changed"),
      );

      for (const epoch of [0, 1]) {
        await expect(
          actAsAgent(db, { ...claim, epoch }),
        ).resolves.toMatchObject(REFUSED);
      }

      await expect(made(db, anna)).resolves.toMatchObject({
        changed: true,
        name: "Books",
      });
    }));

  it("ends when the owner leaves, and stays ended when they accept a new invitation to the same team", () =>
    inTx(db, async () => {
      const { anna, ben, tenant } = await administrators(db);
      const agent = await made(db, anna);
      await endAssignment(db, ben, anna.assignment);
      await expect(agentRow(db, agent.id)).resolves.toEqual(
        stoppedBy("owner_left"),
      );
      expect((await agentAudits(db, tenant)).at(-1)).toEqual({
        user_id: ben.user,
        action: "agent_stopped",
        resource_type: "service_account",
        resource_id: agent.id,
        details: {
          automatic: true,
          name: "Books",
          owner_membership_id: anna.assignment,
          owner_user_id: anna.user,
          stop_cause: "owner_left",
        },
        acted_by_agent: null,
        token_id: null,
        human_owner_id: null,
      });

      const { email } = await one(
        db,
        "SELECT email FROM auth.users WHERE id = $1",
        [anna.user],
      );

      await expect(
        acceptAs(db, ben, { user: anna.user, email: readText(email) }),
      ).resolves.toBe(anna.assignment);
      await expect(agentRow(db, agent.id)).resolves.toEqual(
        stoppedBy("owner_left"),
      );
    }));

  it.each([
    ["a live donor membership", "'donor', NULL, true, NULL"],
    ["an ended membership of another team", "'staff', 'hr', false, now()"],
  ])("says that the owner left when all they keep is %s", (_, kept) =>
    inTx(db, async () => {
      const { anna, ben, tenant } = await administrators(db);
      const agent = await made(db, anna);
      await role(db, null);
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, revoked_at)
         VALUES ($1, $2, ${kept})`,
        [anna.user, tenant],
      );
      await endAssignment(db, ben, anna.assignment);
      await expect(agentRow(db, agent.id)).resolves.toEqual(
        stoppedBy("owner_left"),
      );
    }),
  );

  it("ends when the owner stops being an administrator in the same team, and does not come back with the flag", () =>
    inTx(db, async () => {
      const { anna, ben } = await administrators(db);
      const agent = await made(db, anna);
      await expect(
        changeRole(db, ben, anna.assignment, {
          staffRole: "finance",
          isAdmin: false,
        }),
      ).resolves.toBe(anna.assignment);
      await expect(agentRow(db, agent.id)).resolves.toEqual(
        stoppedBy("owner_changed"),
      );

      await changeRole(db, ben, anna.assignment, {
        staffRole: "finance",
        isAdmin: true,
      });
      await expect(agentRow(db, agent.id)).resolves.toEqual(
        stoppedBy("owner_changed"),
      );
    }));

  it("stops all agents of that owner and nobody else's, one record each, and leaves a stopped one as it was", () =>
    inTx(db, async () => {
      const { anna, ben, tenant } = await administrators(db);
      const elsewhere = await administrators(db);
      const agents = await insertLiveAgents(db, anna, 3);
      const earlier = await made(db, anna, { name: "Earlier" });
      outcomeOf(await stopAgent(db, ben, earlier.id));
      const kept = await made(db, ben, { name: "Ben's" });
      const foreign = await made(db, elsewhere.anna);
      await endAssignment(db, ben, anna.assignment);

      for (const agent of agents) {
        await expect(agentRow(db, agent)).resolves.toEqual(
          stoppedBy("owner_left"),
        );
      }

      await expect(agentRow(db, earlier.id)).resolves.toEqual(
        stoppedBy("person"),
      );
      await expect(agentRow(db, kept.id)).resolves.toEqual(LIVE);
      await expect(agentRow(db, foreign.id)).resolves.toEqual(LIVE);

      const automatic = (await agentAudits(db, tenant)).filter(
        ({ details }) => readRow(details).automatic === true,
      );

      expect(automatic.map(({ resource_id }) => resource_id)).toEqual(
        agents.toSorted(),
      );
    }));

  it("records nobody when no signed-in person made the change", () =>
    inTx(db, async () => {
      const { anna, tenant } = await administrators(db);
      const agent = await made(db, anna);
      await role(db, null);
      await db.query(
        "UPDATE authz.memberships SET revoked_at = now() WHERE id = $1",
        [anna.assignment],
      );
      await expect(agentRow(db, agent.id)).resolves.toEqual(
        stoppedBy("owner_left"),
      );
      expect((await agentAudits(db, tenant)).at(-1)).toMatchObject({
        action: "agent_stopped",
        user_id: null,
      });
    }));

  it("ends the agent of an owner who is no administrator only when their membership ends", () =>
    inTx(db, async () => {
      const { ben, tenant } = await administrators(db);
      const missionary = await memberOf(db, tenant, "missionary");
      const agent = await accountOf(db, missionary);
      await db.query(
        "UPDATE authz.memberships SET updated_at = now() WHERE id = $1",
        [missionary.assignment],
      );
      await expect(agentRow(db, agent)).resolves.toEqual(LIVE);
      await endAssignment(db, ben, missionary.assignment);
      await expect(agentRow(db, agent)).resolves.toEqual(
        stoppedBy("owner_left"),
      );
    }));

  describe("the changes that end nothing", () => {
    it("Member Care access, given and given up by the only administrator", () =>
      inTx(db, async () => {
        const { anna, ben } = await administrators(db);
        const agent = await made(db, anna);
        await endAssignment(db, anna, ben.assignment);

        for (const enabled of [true, false]) {
          outcomeOf(
            await asCaller(
              db,
              anna,
              "SELECT public.set_own_member_care($1, $2, 'Covers care') AS r",
              [anna.tenant, enabled],
            ),
          );
          await expect(agentRow(db, agent.id)).resolves.toEqual(LIVE);
        }
      }));

    it("a promotion to administrator", () =>
      inTx(db, async () => {
        const { ben, tenant } = await administrators(db);
        const owner = await staff(db, { tenant }, "finance");
        const agent = await accountOf(db, owner);
        await expect(
          changeRole(db, ben, owner.assignment, {
            staffRole: "finance",
            isAdmin: true,
          }),
        ).resolves.toBe(owner.assignment);
        await expect(agentRow(db, agent)).resolves.toEqual(LIVE);
      }));

    it("a change of role that is refused", () =>
      inTx(db, async () => {
        const { anna } = await administrators(db);
        const agent = await made(db, anna);
        await expect(
          changeRole(db, anna, anna.assignment, {
            staffRole: "hr",
            isAdmin: true,
          }),
        ).rejects.toThrow("Administrators cannot change their own role");
        await expect(agentRow(db, agent.id)).resolves.toEqual(LIVE);
      }));

    it("an invitation to another team that the owner accepts", () =>
      inTx(db, async () => {
        const { ben, tenant } = await administrators(db);
        const owner = await staff(db, { tenant }, "mobilizer");
        const agent = await accountOf(db, owner);

        const { email } = await one(
          db,
          "SELECT email FROM auth.users WHERE id = $1",
          [owner.user],
        );

        await expect(
          acceptAs(db, ben, { user: owner.user, email: readText(email) }),
        ).resolves.not.toBe(owner.assignment);
        await expect(agentRow(db, agent)).resolves.toEqual(LIVE);
      }));

    it("a donor membership that comes with a linked record, or is made live again by a claim", () =>
      inTx(db, async () => {
        const { anna, tenant } = await administrators(db);
        const agent = await made(db, anna);
        const donor = await memberOf(db, tenant, "donor");
        const donorsAgent = await accountOf(db, donor);
        const party = randomUUID();
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Anna')",
          [party, tenant],
        );
        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
          [tenant, anna.user, party],
        );
        await enterAs(db, "tenant_guard", tenant);
        await role(db, null);
        await expect(
          one(
            db,
            "SELECT private.grant_linked_donor_membership($1, $2, $3) AS granted",
            [tenant, anna.user, party],
          ),
        ).resolves.toEqual({ granted: true });
        await expect(agentRow(db, agent.id)).resolves.toEqual(LIVE);

        await db.query(
          "UPDATE authz.memberships SET is_active = true, granted_by = $2, updated_at = now() WHERE id = $1",
          [donor.assignment, donor.user],
        );
        await expect(agentRow(db, donorsAgent)).resolves.toEqual(LIVE);
      }));

    it("a donor membership that moves to a login of its own, and back", () =>
      inTx(db, async () => {
        const { anna, tenant } = await administrators(db);
        const agent = await made(db, anna);
        const party = randomUUID();
        await role(db, null);
        await db.query(
          `INSERT INTO private.core_surface_hosts (surface, host, account_zone)
           VALUES ('donor_account', 'shared.agents.test', 'give.agents.test')
           ON CONFLICT (surface) DO UPDATE SET account_zone = excluded.account_zone`,
        );
        await db.query(
          "UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1",
          [anna.user],
        );
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Anna')",
          [party, tenant],
        );
        await db.query(
          "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'Anna')",
          [tenant, party],
        );
        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
          [tenant, anna.user, party],
        );
        await db.query(
          "INSERT INTO authz.memberships (tenant_id, user_id, role) VALUES ($1, $2, 'donor')",
          [tenant, anna.user],
        );

        const step = await one(
          db,
          "SELECT target_id, address FROM private.prepare_donor_move($1, $2, false, 'Operator', 'Migration')",
          [tenant, anna.user],
        );

        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [step.target_id, step.address],
        );
        await expect(
          one(
            db,
            "SELECT private.move_donor_account($1, $2, $3, 'Operator', 'Migration') AS result",
            [tenant, anna.user, step.target_id],
          ),
        ).resolves.toEqual({ result: "moved" });
        await expect(agentRow(db, agent.id)).resolves.toEqual(LIVE);

        await expect(
          one(
            db,
            "SELECT private.move_donor_account_back($1, $2, 'Operator', 'Migration') AS result",
            [tenant, step.target_id],
          ),
        ).resolves.toEqual({ result: "back" });
        await expect(agentRow(db, agent.id)).resolves.toEqual(LIVE);
      }));
  });

  it("stops only the departing owner's agents when identity operations end a membership", () =>
    inTx(db, async () => {
      const { anna, ben, tenant } = await administrators(db);
      const departing = await made(db, anna);
      const staying = await made(db, ben, { name: "Another book" });
      await role(db, null);
      await db.query("SELECT private.end_memberships($1, $2)", [
        tenant,
        [anna.user],
      ]);
      await expect(agentRow(db, departing.id)).resolves.toEqual(
        stoppedBy("owner_left"),
      );
      await expect(agentRow(db, staying.id)).resolves.toEqual(LIVE);
    }));

  it("stops only the departing owner's agents when a replay of the outside journal ends access again", () =>
    inTx(db, async () => {
      const { anna, ben, tenant } = await administrators(db);
      const departing = await made(db, anna);
      const staying = await made(db, ben, { name: "Another book" });
      await role(db, null);
      await expect(
        one(
          db,
          `SELECT private.outside_journal_apply_identity(
             1, 'access_revoked', $1, $2, $3, now(), false, NULL, NULL) ->> 'answer' AS answer`,
          [tenant, anna.assignment, anna.user],
        ),
      ).resolves.toEqual({ answer: "applied" });
      await expect(agentRow(db, departing.id)).resolves.toEqual(
        stoppedBy("owner_left"),
      );
      await expect(agentRow(db, staying.id)).resolves.toEqual(LIVE);
    }));

  it("knows every function that writes a membership: a new one gets a case here", async () => {
    const { rows } = await db.query(
      `SELECT p.oid::regprocedure::text AS writer
         FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND p.prosrc ~* '(insert\\s+into|update)\\s+(only\\s+)?authz\\.memberships\\M'
        ORDER BY p.oid::regprocedure::text COLLATE "C"`,
    );

    expect(readRows(rows).map(({ writer }) => writer)).toEqual(WRITERS);
  });

  it("does it in a trigger that nobody can call", async () => {
    await expect(
      one(
        db,
        `SELECT p.proowner::regrole::text AS owner, p.prosecdef AS definer, p.proconfig AS config,
                ARRAY(SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                        FROM aclexplode(p.proacl) AS a) AS holders
           FROM pg_proc AS p WHERE p.oid = 'private.stop_agents_of_ended_owner()'::regprocedure`,
      ),
    ).resolves.toEqual({
      owner: "postgres",
      definer: true,
      config: ['search_path=""'],
      holders: ["postgres"],
    });
  });
});
