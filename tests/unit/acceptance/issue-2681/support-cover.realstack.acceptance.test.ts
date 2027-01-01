import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { assignConversation } from "../../../../packages/api/src/admin/support-hub/assignment";
import {
  readSupportCover,
  saveInboxCover,
  setSupportAgent,
} from "../../../../packages/api/src/admin/support-hub/cover";
import { readRow, readRows, readText } from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { RESTRICTED, supportDesks, UNNAMED } from "./support-desk-harness";
import type { Desk, Person } from "./support-desk-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const FORWARD = "supabase/migrations/20270357366795_al1668_support_cover.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270357366795_al1668_support_cover.sql";

const REFUSES_FIRST =
  "supabase/migrations/20270357366811_al1668_cover_refuses_first.sql";

const UNDO_REFUSES_FIRST =
  "supabase/migrations/rollback_20270357366811_al1668_cover_refuses_first.sql";

const LATER_MIGRATIONS = [
  "supabase/migrations/20270357366796_al1835_recorded_requests.sql",
  "supabase/migrations/20270357366797_al1835_validate_request_checks.sql",
  "supabase/migrations/20270357366798_al1668_unassigned_conversations.sql",
  REFUSES_FIRST,
  "supabase/migrations/20270357366828_al1806_support_address_setup.sql",
  "supabase/migrations/20270357366829_al1806_support_address_registration.sql",
  "supabase/migrations/20270357366830_al1806_support_address_custody.sql",
  "supabase/migrations/20270357366831_al1806_support_address_activation.sql",
  "supabase/migrations/20270357366858_al1806_mail_ends.sql",
];

const LATER_ROLLBACKS = LATER_MIGRATIONS.toReversed().flatMap((file) =>
  file.includes("_validate_")
    ? []
    : [file.replace("migrations/", "migrations/rollback_")],
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1668 who covers a Support inbox, and who has a conversation",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const desks = supportDesks(db);
    const { tenants, users, rowOf, person, newDesk, leaves, holding } = desks;
    let desk: Desk;

    const rowsOf = async (sql: string, args: unknown[] = []) =>
      readRows((await db.query(sql, args)).rows);

    const agent = (who: Person, tenant = desk.tenant) =>
      desks.agent(who, tenant);

    const restrict = (who: Person, protection = RESTRICTED) =>
      desks.restrict(who, desk.tenant, protection);

    const conversation = (of: Desk = desk) => desks.conversation(of);

    const setCover = (
      who: Person,
      people: Person[],
      expected: Person[] = [],
      { inbox = desk.inbox, requestId = randomUUID() } = {},
    ) =>
      saveInboxCover(who.ports, inbox, {
        requestId,
        userIds: people.map(({ login }) => login),
        expectedUserIds: expected.map(({ login }) => login),
      });

    const makeAgent = (
      { login }: Person,
      isAgent = true,
      { who = desk.admin, requestId = randomUUID() } = {},
    ) => setSupportAgent(who.ports, { requestId, userId: login, isAgent });

    const coveredBy = async (who = desk.ben) =>
      (await readSupportCover(who.ports)).inboxes.map(({ people }) =>
        people.map(({ name }) => name),
      );

    const agentsOf = (tenant: string) =>
      rowsOf(
        `SELECT id, user_id, name, email, is_active FROM public.support_agents
          WHERE tenant_id = $1 ORDER BY name`,
        [tenant],
      );

    const auditOf = (tenant: string) =>
      rowsOf(
        `SELECT verb, actor_profile_id, metadata FROM public.support_audit_log
          WHERE tenant_id = $1 ORDER BY created_at`,
        [tenant],
      );

    const assignees = async (id: string) =>
      (
        await rowsOf(
          `SELECT c.assignee_agent_id AS now, a.assignee_agent_id AS given, a.team_id, a.reason, a.assigned_by_profile_id AS by
             FROM public.support_conversations AS c
             LEFT JOIN public.support_assignments AS a
               ON a.tenant_id = c.tenant_id AND a.conversation_id = c.id
            WHERE c.id = $1 ORDER BY a.created_at`,
          [id],
        )
      ).filter(({ reason }) => reason !== null);

    const take = (
      who: Person,
      conversationId: string,
      assigneeAgentId: string | null,
      expectedAssigneeAgentId: string | null = null,
      requestId = randomUUID(),
    ) =>
      assignConversation(who.ports, {
        requestId,
        conversationId,
        assigneeAgentId,
        expectedAssigneeAgentId,
        reason: "manual",
      });

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      desk = await newDesk("A");
    });

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, { tenants, users });
      } finally {
        await db.end();
      }
    }, 300_000);

    describe("who is a Support agent", () => {
      it("is what an administrator says, in one row for each person, and in the history", async () => {
        const saved = await makeAgent(desk.ana);
        const [made] = await agentsOf(desk.tenant);

        expect(saved.staff).toStrictEqual([
          {
            id: desk.admin.login,
            name: "Ada",
            email: desk.admin.email,
            isAgent: false,
          },
          {
            id: desk.ana.login,
            name: "Ana",
            email: desk.ana.email,
            isAgent: true,
          },
          {
            id: desk.ben.login,
            name: "Ben",
            email: desk.ben.email,
            isAgent: false,
          },
        ]);
        expect(saved.agents).toStrictEqual([made?.id]);
        expect(made).toMatchObject({
          user_id: desk.ana.login,
          name: "Ana",
          email: desk.ana.email,
          is_active: true,
        });

        await makeAgent(desk.ana);
        const off = await makeAgent(desk.ana, false);
        expect(off.agents).toStrictEqual([]);
        await expect(agentsOf(desk.tenant)).resolves.toMatchObject([
          { id: made?.id, is_active: false },
        ]);
        await makeAgent(desk.ana);
        await expect(agentsOf(desk.tenant)).resolves.toStrictEqual([made]);

        await expect(auditOf(desk.tenant)).resolves.toStrictEqual(
          [true, false, true].map((active) => ({
            verb: "agent_changed",
            actor_profile_id: desk.admin.login,
            metadata: { userId: desk.ana.login, active },
          })),
        );
      });

      it("does not come back when an old request arrives again", async () => {
        const requestId = randomUUID();
        await makeAgent(desk.ana, true, { requestId });
        await makeAgent(desk.ana, false);

        await expect(
          makeAgent(desk.ana, true, { requestId }),
        ).resolves.toHaveProperty("agents", []);
        await expect(auditOf(desk.tenant)).resolves.toHaveLength(2);
      });

      it.each<[string, () => Promise<Person>, string]>([
        [
          "somebody who has left",
          async () => {
            await leaves(desk.ana);

            return desk.ana;
          },
          "agent_unavailable",
        ],
        [
          "a missionary",
          async () => await person(desk.tenant, "Max", { role: "missionary" }),
          "agent_unavailable",
        ],
        [
          "staff of another organization",
          async () => (await newDesk("B")).ana,
          "agent_unavailable",
        ],
        [
          "somebody without a name",
          async () => await person(desk.tenant, null),
          "agent_incomplete",
        ],
        [
          "a protected field worker, whose address would stand under their replies",
          async () => {
            await restrict(desk.ana);

            return desk.ana;
          },
          "agent_incomplete",
        ],
        [
          "somebody whose address an older agent has, because it may be somebody else",
          async () => {
            const known = await agent(desk.ana);
            await db.query(
              "UPDATE public.support_agents SET user_id = NULL, email = upper(email) WHERE id = $1",
              [known],
            );

            return desk.ana;
          },
          "agent_address_taken",
        ],
      ])("is not %s", async (_name, someone, code) => {
        const chosen = await someone();
        const before = await agentsOf(desk.tenant);

        await expect(makeAgent(chosen)).rejects.toMatchObject({ code });
        await expect(agentsOf(desk.tenant)).resolves.toStrictEqual(before);
        await expect(auditOf(desk.tenant)).resolves.toStrictEqual([]);
      });

      it("is decided by nobody but an administrator of the same organization", async () => {
        const other = await newDesk("B");

        for (const who of [
          desk.ana,
          await person(desk.tenant, "Max", { role: "missionary" }),
          {
            ...other.admin,
            ports: { ...other.admin.ports, tenantId: desk.tenant },
          },
        ]) {
          await expect(
            makeAgent(desk.ana, true, { who }),
          ).rejects.toMatchObject({ code: "42501" });
        }

        await expect(agentsOf(desk.tenant)).resolves.toStrictEqual([]);
      });
    });

    describe("who covers an inbox", () => {
      beforeEach(async () => {
        await agent(desk.ana);
        await agent(desk.ben);
      });

      it("starts with nobody, and shows every member of staff who an administrator chose", async () => {
        await expect(coveredBy()).resolves.toStrictEqual([[]]);

        const saved = await setCover(desk.admin, [
          desk.ben,
          desk.ana,
          desk.ana,
        ]);

        expect(saved.inboxes).toStrictEqual([
          {
            id: desk.inbox,
            name: "Help",
            people: [
              { id: desk.ana.login, name: "Ana" },
              { id: desk.ben.login, name: "Ben" },
            ],
          },
        ]);
        await expect(coveredBy()).resolves.toStrictEqual([["Ana", "Ben"]]);
      });

      it("gives only an administrator the staff to choose from", async () => {
        await person(desk.tenant, "Max", { role: "missionary" });
        await leaves(desk.ben);

        await expect(readSupportCover(desk.ana.ports)).resolves.toHaveProperty(
          "staff",
          null,
        );
        await expect(
          readSupportCover(desk.admin.ports),
        ).resolves.toHaveProperty("staff", [
          {
            id: desk.admin.login,
            name: "Ada",
            email: desk.admin.email,
            isAgent: false,
          },
          {
            id: desk.ana.login,
            name: "Ana",
            email: desk.ana.email,
            isAgent: true,
          },
        ]);
      });

      it("never shows the legal name or the address of a protected field worker who is staff too", async () => {
        await setCover(desk.admin, [desk.ana]);
        await restrict(desk.ana);

        await expect(coveredBy()).resolves.toStrictEqual([["Friend L"]]);

        const { staff } = await readSupportCover(desk.admin.ports);
        expect(staff).toContainEqual({
          id: desk.ana.login,
          name: "Friend L",
          email: null,
          isAgent: true,
        });
      });

      it("makes nobody a Support agent, and gives nobody a right to answer", async () => {
        const before = await agentsOf(desk.tenant);

        await expect(setCover(desk.admin, [desk.admin])).rejects.toMatchObject({
          code: "cover_unavailable",
        });
        await makeAgent(desk.ben, false);
        await expect(
          setCover(desk.admin, [desk.ana, desk.ben]),
        ).rejects.toMatchObject({ code: "cover_unavailable" });

        await expect(coveredBy()).resolves.toStrictEqual([[]]);
        await expect(agentsOf(desk.tenant)).resolves.toStrictEqual([
          before[0],
          { ...before[1], is_active: false },
        ]);
      });

      it("leaves everybody the permissions they had, those for money too", async () => {
        const permissions = () =>
          rowsOf(
            `SELECT to_jsonb(m) AS assignment, authz.assignment_capabilities(m.id) AS capabilities,
                    ARRAY(SELECT to_jsonb(g) FROM authz.assignment_legal_entity_grants AS g
                           WHERE g.assignment_id = m.id) AS legal_entities
               FROM authz.memberships AS m WHERE m.tenant_id = $1 ORDER BY m.id`,
            [desk.tenant],
          );

        const before = await permissions();
        expect(before).toHaveLength(3);

        await makeAgent(desk.admin);
        await setCover(desk.admin, [desk.admin, desk.ana]);
        await expect(coveredBy()).resolves.toStrictEqual([["Ada", "Ana"]]);
        await expect(permissions()).resolves.toStrictEqual(before);
      });

      it("says who changed it, and does nothing when it is asked again", async () => {
        const requestId = randomUUID();
        await setCover(desk.admin, [desk.ana], [], { requestId });
        await setCover(desk.admin, [desk.ana]);

        await expect(auditOf(desk.tenant)).resolves.toStrictEqual([
          {
            verb: "inbox_cover_changed",
            actor_profile_id: desk.admin.login,
            metadata: {
              inboxId: desk.inbox,
              before: [],
              after: [desk.ana.login],
            },
          },
        ]);

        await setCover(desk.admin, [desk.ben], [desk.ana]);
        await makeAgent(desk.ben, false);
        await setCover(desk.admin, [desk.ana], [], { requestId });
        await expect(coveredBy()).resolves.toStrictEqual([[]]);
      });

      it("counts nobody who has left, and lets them do nothing more", async () => {
        await setCover(desk.admin, [desk.ana, desk.ben]);
        const id = await conversation();
        const { id: ana } = readRow((await agentsOf(desk.tenant))[0]);
        await leaves(desk.ana);

        await expect(coveredBy()).resolves.toStrictEqual([["Ben"]]);
        await expect(take(desk.ana, id, readText(ana))).rejects.toMatchObject({
          code: "42501",
        });

        await makeAgent(desk.admin);
        await setCover(desk.admin, [desk.admin], [desk.ben]);
        await expect(coveredBy()).resolves.toStrictEqual([["Ada"]]);
      });

      it.each<[string, () => Promise<Person[]>, string]>([
        ["nobody", async () => [], "cover_empty"],
        [
          "somebody who has left",
          async () => {
            await leaves(desk.ana);

            return [desk.ana, desk.ben];
          },
          "cover_unavailable",
        ],
        [
          "a missionary",
          async () => {
            const max = await person(desk.tenant, "Max", {
              role: "missionary",
            });

            await agent(max);

            return [max];
          },
          "cover_unavailable",
        ],
        [
          "an agent of another organization",
          async () => {
            const other = await newDesk("B");
            await agent(other.ana, other.tenant);

            return [other.ana];
          },
          "cover_unavailable",
        ],
      ])("refuses %s, and changes nothing", async (_name, people, code) => {
        const chosen = await people();
        const before = await agentsOf(desk.tenant);

        await expect(setCover(desk.admin, chosen)).rejects.toMatchObject({
          code,
        });
        await expect(coveredBy(desk.admin)).resolves.toStrictEqual([[]]);
        await expect(agentsOf(desk.tenant)).resolves.toStrictEqual(before);
        await expect(auditOf(desk.tenant)).resolves.toStrictEqual([]);
      });

      it("refuses everybody but an administrator of the same organization", async () => {
        const other = await newDesk("B");

        for (const who of [
          desk.ana,
          await person(desk.tenant, "Max", { role: "missionary" }),
          {
            ...other.admin,
            ports: { ...other.admin.ports, tenantId: desk.tenant },
          },
        ]) {
          await expect(setCover(who, [desk.ana])).rejects.toMatchObject({
            code: "42501",
          });
        }

        await expect(setCover(other.admin, [other.ana])).rejects.toMatchObject({
          code: "P0002",
        });
        await expect(coveredBy()).resolves.toStrictEqual([[]]);
      });

      it("lets one of two administrators win, and shows the other what is there now", async () => {
        const second = await person(desk.tenant, "Eve", { admin: true });

        await holding(async (holder, waitedFor) => {
          await holder.query(
            "SELECT pg_advisory_xact_lock(hashtextextended('support_settings:' || $1, 0))",
            [desk.tenant],
          );

          const saves = [
            setCover(desk.admin, [desk.ana]),
            setCover(second, [desk.ben]),
          ];

          const answers = Promise.allSettled(saves);
          await waitedFor(2);
          await holder.query("COMMIT");

          const [one, two] = await answers;
          const winner = one?.status === "fulfilled" ? "Ana" : "Ben";
          const loser = winner === "Ana" ? two : one;
          expect(loser).toMatchObject({
            status: "rejected",
            reason: { code: "cover_changed" },
          });
          await expect(
            coveredBy(winner === "Ana" ? second : desk.admin),
          ).resolves.toStrictEqual([[winner]]);
        });

        await expect(auditOf(desk.tenant)).resolves.toHaveLength(1);
      });

      it("does not count somebody who is leaving at the same moment", async () => {
        await holding(async (holder, waitedFor) => {
          await holder.query(
            "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE user_id = $1",
            [desk.ana.login],
          );

          const saving = setCover(desk.admin, [desk.ana]).catch(
            (error: unknown) => error,
          );

          await waitedFor();
          await holder.query("COMMIT");
          await expect(saving).resolves.toMatchObject({
            code: "cover_unavailable",
          });
        });
      });
    });

    describe("who has a conversation", () => {
      it("is one change with its history: who, to whom, and the team it stays with", async () => {
        const id = await conversation();
        const ana = await agent(desk.ana);
        const team = `team-${randomUUID()}`;
        await db.query(
          "INSERT INTO public.support_teams (tenant_id, id, name, slug, initials) VALUES ($1, $2, 'Money', $2, 'MO')",
          [desk.tenant, team],
        );
        await db.query(
          "UPDATE public.support_conversations SET team_id = $2 WHERE id = $1",
          [id, team],
        );

        await take(desk.ana, id, ana);
        await take(desk.ana, id, ana);
        await take(desk.ben, id, null, ana);

        await expect(assignees(id)).resolves.toStrictEqual([
          {
            now: null,
            given: ana,
            team_id: team,
            reason: "manual",
            by: desk.ana.login,
          },
          {
            now: null,
            given: null,
            team_id: team,
            reason: "manual",
            by: desk.ben.login,
          },
        ]);
      });

      it("has one winner when two people take it at the same moment", async () => {
        const id = await conversation();
        const ana = await agent(desk.ana);
        const ben = await agent(desk.ben);
        let answers: PromiseSettledResult<void>[] = [];

        await holding(async (holder, waitedFor) => {
          await holder.query(
            "SELECT id FROM public.support_conversations WHERE id = $1 FOR UPDATE",
            [id],
          );

          const taking = Promise.allSettled([
            take(desk.ana, id, ana),
            take(desk.ben, id, ben),
          ]);

          await waitedFor(1);
          await holder.query("COMMIT");
          answers = await taking;
        });

        const history = await assignees(id);
        expect(history).toHaveLength(1);

        const winner = history[0]?.now === ana ? "Ana" : "Ben";

        expect(answers.map(({ status }) => status).toSorted()).toStrictEqual([
          "fulfilled",
          "rejected",
        ]);
        expect(
          answers.find(({ status }) => status === "rejected"),
        ).toMatchObject({
          reason: {
            code: "assignment_changed",
            message: `${winner} already has this conversation.`,
          },
        });
      });

      it("is not taken again by an old request, after somebody gave it back", async () => {
        const id = await conversation();
        const ana = await agent(desk.ana);
        const requestId = randomUUID();
        await take(desk.ana, id, ana, null, requestId);
        await take(desk.ben, id, null, ana);
        await take(desk.ana, id, ana, null, requestId);

        await expect(assignees(id)).resolves.toMatchObject([
          { now: null, given: ana },
          { now: null, given: null },
        ]);
      });

      it("stays as it was when its history can't be written", async () => {
        const [id, other] = [await conversation(), await conversation()];
        const ana = await agent(desk.ana);
        const requestId = randomUUID();
        await take(desk.ana, other, ana, null, requestId);

        await expect(
          take(desk.ana, id, ana, null, requestId),
        ).rejects.toMatchObject({ code: "23505" });
        await expect(
          rowOf(
            "SELECT assignee_agent_id FROM public.support_conversations WHERE id = $1",
            [id],
          ),
        ).resolves.toStrictEqual({ assignee_agent_id: null });
      });

      it.each([
        ["as their public pages do", RESTRICTED, "Friend L"],
        ["not at all while nothing about them is public", UNNAMED, "Somebody"],
      ])(
        "names a protected field worker who has it %s, also after they left",
        async (_, protection, shown) => {
          const id = await conversation();
          await take(desk.ana, id, await agent(desk.ana));
          await restrict(desk.ana, protection);
          const ben = await agent(desk.ben);

          const refusal = {
            code: "assignment_changed",
            message: `${shown} already has this conversation.`,
          };

          await expect(take(desk.ben, id, ben)).rejects.toMatchObject(refusal);
          await leaves(desk.ana);
          await expect(take(desk.ben, id, ben)).rejects.toMatchObject(refusal);
        },
      );

      it("never makes a removal of the same two people wait for ever", async () => {
        const caller = await person(desk.tenant, "Zoe", {
          admin: true,
          assignmentId: `f${randomUUID().slice(1)}`,
        });

        const target = await person(desk.tenant, "Abe", {
          assignmentId: `0${randomUUID().slice(1)}`,
        });

        const abe = await agent(target);
        const id = await conversation();

        for (const work of [
          () => take(caller, id, abe),
          () => makeAgent(target, false, { who: caller }),
        ]) {
          await holding(async (holder, waitedFor) => {
            const lock =
              "SELECT id FROM authz.memberships WHERE user_id = $1 FOR UPDATE";

            await holder.query(lock, [target.login]);
            const working = work();
            await waitedFor();
            await holder.query("SET LOCAL lock_timeout = '3s'");
            await holder.query(lock, [caller.login]);
            await holder.query("COMMIT");
            await working;
          });
        }

        await expect(assignees(id)).resolves.toMatchObject([{ now: abe }]);
      });

      it("is not taken from somebody the caller did not see", async () => {
        const id = await conversation();
        const ana = await agent(desk.ana);
        const ben = await agent(desk.ben);
        await take(desk.ana, id, ana);

        await expect(take(desk.ben, id, ben)).rejects.toMatchObject({
          code: "assignment_changed",
        });
        await take(desk.ben, id, ben, ana);
        await expect(take(desk.ana, id, null, ana)).rejects.toMatchObject({
          code: "assignment_changed",
        });
        await expect(assignees(id)).resolves.toMatchObject([
          { now: ben, given: ana },
          { now: ben, given: ben },
        ]);
      });

      it("goes to somebody who covers no inbox, but only to an active agent who still works here", async () => {
        const id = await conversation();
        const ana = await agent(desk.ana);
        const gone = await agent(desk.ben);
        await leaves(desk.ben);
        const other = await newDesk("B");
        const foreign = await agent(other.ana, other.tenant);
        const idle = await agent(desk.admin);
        await db.query(
          "UPDATE public.support_agents SET is_active = false WHERE id = $1",
          [idle],
        );

        for (const who of [gone, foreign, idle, "agent-unknown"]) {
          await expect(take(desk.ana, id, who)).rejects.toMatchObject({
            code: "assignee_unavailable",
          });
        }

        await take(desk.admin, id, ana);
        await expect(assignees(id)).resolves.toMatchObject([{ now: ana }]);
      });

      it("does not go to somebody who is leaving at the same moment", async () => {
        const id = await conversation();
        const ana = await agent(desk.ana);

        await holding(async (holder, waitedFor) => {
          await holder.query(
            "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE user_id = $1",
            [desk.ana.login],
          );

          const taking = take(desk.ben, id, ana).catch(
            (error: unknown) => error,
          );

          await waitedFor();
          await holder.query("COMMIT");
          await expect(taking).resolves.toMatchObject({
            code: "assignee_unavailable",
          });
        });

        await expect(assignees(id)).resolves.toStrictEqual([]);
      });

      it("does not go to an agent who is switched off while the change waits", async () => {
        const id = await conversation();
        const ana = await agent(desk.ana);

        await holding(async (holder, waitedFor) => {
          await holder.query(
            "SELECT id FROM public.support_conversations WHERE id = $1 FOR UPDATE",
            [id],
          );

          const taking = take(desk.ben, id, ana).catch(
            (error: unknown) => error,
          );

          await waitedFor();
          await makeAgent(desk.ana, false);
          await holder.query("COMMIT");
          await expect(taking).resolves.toMatchObject({
            code: "assignee_unavailable",
          });
        });

        await expect(assignees(id)).resolves.toStrictEqual([]);
      });

      it("is not changed by a missionary or by another organization", async () => {
        const id = await conversation();
        const ana = await agent(desk.ana);
        const other = await newDesk("B");

        await expect(
          take(
            await person(desk.tenant, "Max", { role: "missionary" }),
            id,
            ana,
          ),
        ).rejects.toMatchObject({ code: "42501" });
        await expect(take(other.ana, id, null)).rejects.toMatchObject({
          code: "P0002",
        });
        await expect(assignees(id)).resolves.toStrictEqual([]);
      });
    });

    describe("an organization that was not entered", () => {
      const JOINS = ["hashjoin", "mergejoin", "nestloop"];

      const answers = async (tenant: string | null) => {
        const codes: string[] = [];

        for (const join of [null, ...JOINS]) {
          for (const other of JOINS) {
            await db.query(
              `SET LOCAL enable_${other} = ${join === null || join === other ? "on" : "off"}`,
            );
          }

          await db.query("SAVEPOINT asked");

          try {
            await db.query("SELECT private.support_cover($1, false)", [tenant]);
            codes.push("answered");
          } catch (error) {
            codes.push(error instanceof Error ? error.message : "unknown");
          }

          await db.query("ROLLBACK TO asked");
        }

        return codes;
      };

      it.each([
        ["no organization", null],
        ["another organization", randomUUID()],
      ])("is refused under every plan: %s", async (_name, tenant) => {
        await db.query("BEGIN");

        try {
          await db.query(
            "SELECT pg_catalog.set_config('app.current_tenant_id', $1, true)",
            [desk.tenant],
          );
          await expect(answers(tenant)).resolves.toStrictEqual(
            [null, ...JOINS].map(() => "tenant_guard: tenant mismatch"),
          );
        } finally {
          await db.query("ROLLBACK");
        }
      });

      it("is the only thing the repair changes: down gives the first text back, once, and up again the same function", async () => {
        const cover = async () =>
          await rowsOf(
            `SELECT pg_catalog.pg_get_functiondef(p.oid) AS text, p.proowner::regrole::text AS owner, p.proacl::text AS rights
               FROM pg_catalog.pg_proc AS p
              WHERE p.pronamespace = 'private'::regnamespace AND p.proname = 'support_cover'`,
          );

        const repaired = await cover();
        expect(repaired).toHaveLength(1);
        await db.query("BEGIN");

        try {
          await db.query(migrationBody(UNDO_REFUSES_FIRST));
          const first = await cover();
          expect(first).toMatchObject([
            { owner: repaired[0]?.owner, rights: repaired[0]?.rights },
          ]);
          expect(migrationBody(FORWARD)).toContain(
            /AS \$function\$([\s\S]*)\$function\$/u.exec(
              readText(first[0]?.text),
            )?.[1],
          );
          await db.query("SAVEPOINT undone");
          await expect(
            db.query(migrationBody(UNDO_REFUSES_FIRST)),
          ).rejects.toMatchObject({ code: "55000" });
          await db.query("ROLLBACK TO undone");
          await db.query(migrationBody(REFUSES_FIRST));
          await expect(cover()).resolves.toStrictEqual(repaired);
        } finally {
          await db.query("ROLLBACK");
        }
      });
    });

    it("does not go down before the recorded requests, whose commands need it", async () => {
      await db.query("BEGIN");

      try {
        await db.query("DELETE FROM private.support_inbox_cover");
        await expect(db.query(migrationBody(ROLLBACK))).rejects.toMatchObject({
          code: "55000",
          message: "al1668: roll back 20270357366796 first",
        });
      } finally {
        await db.query("ROLLBACK");
      }
    });

    it("goes down only when nobody covers an inbox, and up again, and keeps the agents and the assignments", async () => {
      await makeAgent(desk.ana);
      await setCover(desk.admin, [desk.ana]);
      const id = await conversation();
      const [ana] = await agentsOf(desk.tenant);
      await take(desk.ana, id, readText(ana?.id));

      const functions = () =>
        rowsOf(
          `SELECT n.nspname || '.' || p.proname AS name, p.prosrc
             FROM pg_catalog.pg_proc AS p
             JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
            WHERE p.prosrc ~ 'support_(inbox_)?cover|support_staff|set_support_agent|hold_support_people|assign_support_conversation'
            ORDER BY 1`,
        );

      const before = await functions();
      expect(before.length).toBeGreaterThan(0);
      await db.query("BEGIN");

      try {
        await db.query("SAVEPOINT later");

        for (const later of LATER_ROLLBACKS.filter(
          (file) => !file.includes("_al1806_"),
        )) {
          await db.query(migrationBody(later));
        }

        await expect(db.query(migrationBody(ROLLBACK))).rejects.toMatchObject({
          code: "55000",
          message: "al1668: roll back 20270357366828 first",
        });
        await db.query("ROLLBACK TO later");

        for (const later of LATER_ROLLBACKS) {
          await db.query(migrationBody(later));
        }

        await db.query("SAVEPOINT covered");
        await expect(db.query(migrationBody(ROLLBACK))).rejects.toMatchObject({
          code: "55000",
          message: "support_cover_still_exists",
          hint: "Give this release back its pages, or delete the rows of private.support_inbox_cover once that is agreed. public.support_audit_log still says who they were.",
        });
        await db.query("ROLLBACK TO covered");
        await db.query("DELETE FROM private.support_inbox_cover");
        await db.query(migrationBody(ROLLBACK));
        await expect(functions()).resolves.toStrictEqual([]);
        await expect(agentsOf(desk.tenant)).resolves.toStrictEqual([ana]);
        await expect(assignees(id)).resolves.toHaveLength(1);
        await db.query(migrationBody(FORWARD));

        for (const later of LATER_MIGRATIONS) {
          await db.query(migrationBody(later));
        }

        await expect(functions()).resolves.toStrictEqual(before);
      } finally {
        await db.query("ROLLBACK");
      }
    });
  },
);
