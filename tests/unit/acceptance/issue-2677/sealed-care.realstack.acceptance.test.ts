import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client, DatabaseError } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readColumn,
  readInteger,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  laterWorkflowReaders,
  migrationBody,
} from "../issue-2674/harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import { fixtureSessionId } from "../shared/provider-session";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const MIGRATION =
  "supabase/migrations/20270357349000_al2899_sealed_care_cases.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270357349000_al2899_sealed_care_cases.sql";

const HANDOVER = "20270357366577_al2899_support_handover.sql";

const TABLES = [
  "sealed_care_cases",
  "sealed_care_emergencies",
  "sealed_care_emergency_reviews",
  "sealed_care_entries",
  "sealed_care_intake_messages",
  "sealed_care_intakes",
  "sealed_care_log",
  "sealed_care_participants",
  "sealed_care_receivers",
];

const FUNCTIONS = [
  "add_sealed_care_entry",
  "end_sealed_care_emergency",
  "review_sealed_care_emergency",
  "sealed_care_case",
  "sealed_care_case_intakes",
  "sealed_care_case_log",
  "sealed_care_cases",
  "sealed_care_intake",
  "sealed_care_intakes",
  "sealed_care_people",
  "sealed_care_receiving",
  "sealed_care_reviews",
  "set_sealed_care_case_closed",
  "set_sealed_care_intake_closed",
  "set_sealed_care_participant",
  "set_sealed_care_receiver",
  "start_sealed_care_case",
  "start_sealed_care_case_from_intake",
  "start_sealed_care_emergency",
  "take_over_sealed_care_case",
];

const REQUESTED = new Set([
  "add_sealed_care_entry",
  "start_sealed_care_case",
  "start_sealed_care_emergency",
]);

const REASON = "She called in tears and nobody on the team can be reached.";
const NOTE = "Lantern-word: first conversation.";

const PEOPLE = {
  LEAD: ["TA", "member_care", false, "Lee Lead"],
  COUN: ["TA", "member_care", false, "Cam Counselor"],
  OUT: ["TA", "member_care", false, "Ode Outsider"],
  SECOND: ["TA", "member_care", false, "Sol Second"],
  SELF: ["TA", "member_care", false, "Wyn Worker"],
  ADM: ["TA", "development", true, "Ari Admin"],
  UB: ["TB", "member_care", false, "Bo Bravo"],
} as const;

type Person = keyof typeof PEOPLE;

type FixtureIds = Record<string, string>;

type Call = {
  schema?: "public" | "tenant_guard";
  proof?: boolean;
  tenant?: "TA" | "TB";
  assignment?: string;
  request?: string | null;
};

type Answer = {
  code: string | null;
  message: string;
  hint: unknown;
  r: unknown;
};

function fixture(): FixtureIds {
  const people = Object.keys(PEOPLE);

  const names = [
    "TA",
    "TB",
    "WORKER",
    "PLAIN",
    "WB",
    ...people,
    ...people.map((person) => `m${person}`),
  ];

  return Object.fromEntries(names.map((name) => [name, randomUUID()]));
}

async function insertFixture(db: Client, id: FixtureIds) {
  for (const tenant of ["TA", "TB"]) {
    await db.query(
      "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2899', 'acc2899-' || $1::uuid::text)",
      [id[tenant]],
    );
    await db.query(
      `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
       values ($1, $1, 'Entity', 'US', 'usd', 'Entity')`,
      [id[tenant]],
    );
  }

  for (const [person, [tenant, role, admin, name]] of Object.entries(PEOPLE)) {
    await db.query("insert into auth.users (id) values ($1)", [id[person]]);
    await db.query("delete from authz.memberships where user_id = $1", [
      id[person],
    ]);
    await db.query(
      "update public.profiles set display_name = $2 where user_id = $1",
      [id[person], name],
    );
    await db.query(
      `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
       values ($1, $2, $3, 'staff', $4, $5)`,
      [id[`m${person}`], id[person], id[tenant], role, admin],
    );
  }

  for (const [worker, tenant] of [
    ["WORKER", "TA"],
    ["PLAIN", "TA"],
    ["WB", "TB"],
  ] as const) {
    await db.query(
      "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Fixture')",
      [id[worker], id[tenant]],
    );
    await db.query(
      `insert into public.missionaries (id, tenant_id, legal_entity_id, party_id)
       values ($1, $2, $2, $1)`,
      [id[worker], id[tenant]],
    );
  }

  await db.query(
    `insert into public.account_links (tenant_id, user_id, party_id, linked_via)
     values ($1, $2, $3, 'account_claim')`,
    [id.TA, id.SELF, id.WORKER],
  );
}

async function actAs(db: Client, id: FixtureIds, who: Person, opts: Call) {
  const user = readText(id[who]);
  const tenant = readText(id[opts.tenant ?? PEOPLE[who][0]]);
  const session = await fixtureSessionId(db, "authenticated", user, tenant);

  if (opts.proof === false) {
    await db.query(
      "delete from private.staff_session_proofs where session_id = $1",
      [session],
    );
  }

  await db.query("set local role authenticated");
  await db.query(
    `select set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true)`,
    [
      JSON.stringify({
        session_id: session,
        sub: user,
        role: "authenticated",
        aal: "aal1",
      }),
      JSON.stringify({
        "x-asym-tenant": tenant,
        "x-asym-assignment": opts.assignment ?? id[`m${who}`],
      }),
    ],
  );
}

async function run(
  db: Client,
  id: FixtureIds,
  who: Person,
  fn: string,
  given: readonly unknown[],
  opts: Call = {},
): Promise<Answer> {
  const { request = randomUUID() } = opts;

  const args = REQUESTED.has(fn)
    ? [given[0], request, ...given.slice(1)]
    : given;

  await db.query("savepoint call");

  try {
    await actAs(db, id, who, opts);

    const all =
      opts.schema === "tenant_guard"
        ? [id[opts.tenant ?? PEOPLE[who][0]], ...args]
        : [...args];

    const result = await db.query(
      `select ${opts.schema ?? "public"}.${fn}(${all.map((_, index) => `$${index + 1}`).join(", ")}) as r`,
      all,
    );

    await db.query("reset role");
    await db.query(
      `select set_config('request.jwt.claims', '', true),
              set_config('request.headers', '', true),
              set_config('app.current_tenant_id', '', true)`,
    );
    await db.query("release savepoint call");

    return {
      code: null,
      message: "",
      hint: null,
      r: readColumn(result.rows[0], "r"),
    };
  } catch (error) {
    await db.query("rollback to savepoint call");

    if (!(error instanceof DatabaseError)) {
      throw error;
    }

    return {
      code: error.code ?? "?",
      message: error.message,
      hint: error.hint ?? null,
      r: null,
    };
  }
}

const NO_ASSIGNMENT = { code: "22004", r: null };

const NOT_FOUND = { code: "P0002", message: "Not found" };

describe.skipIf(!ADMIN_URL)(
  "AL-2899: sealed Member Care cases (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let id: FixtureIds = {};

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function tx(body: () => Promise<void>) {
      id = fixture();
      await db.query("begin");

      try {
        await insertFixture(db, id);
        await body();
      } finally {
        await db.query("rollback");
      }
    }

    const call = (
      who: Person,
      fn: string,
      args: readonly unknown[] = [],
      opts: Call = {},
    ) => run(db, id, who, fn, args, opts);

    async function ok(
      who: Person,
      fn: string,
      args: readonly unknown[] = [],
      opts: Call = {},
    ) {
      const answer = await call(who, fn, args, opts);
      expect(answer.code, answer.message).toBeNull();

      return readRow(answer.r);
    }

    async function startCase(worker = "WORKER") {
      const { id: caseId } = await ok("LEAD", "start_sealed_care_case", [
        id[worker],
        "Support after a loss",
      ]);

      return readText(caseId);
    }

    async function startCaseWithCounselor() {
      const caseId = await startCase();
      await ok("LEAD", "set_sealed_care_participant", [
        caseId,
        id.COUN,
        "counselor",
      ]);
      await ok("LEAD", "add_sealed_care_entry", [caseId, NOTE, null]);

      return caseId;
    }

    const emergency = (who: Person, worker = "WORKER") =>
      ok(who, "start_sealed_care_emergency", [id[worker], REASON]);

    const openCase = (who: Person, caseId: string, opts: Call = {}) =>
      call(who, "sealed_care_case", [caseId, null], opts);

    async function reviews(who: Person) {
      const { reviews: items } = await ok(who, "sealed_care_reviews");

      return readRows(Array.isArray(items) ? items : []);
    }

    async function actions(caseId: string) {
      const { rows } = await db.query(
        `select l.action, p.display_name as actor from private.sealed_care_log l
           join public.profiles p on p.user_id = l.actor_user_id
          where l.case_id = $1 order by l.logged_at, l.id`,
        [caseId],
      );

      return readRows(rows).map(
        (row) => `${readText(row.actor)}: ${readText(row.action)}`,
      );
    }

    async function endAccess(person: Person) {
      await db.query(
        "update authz.memberships set is_active = false where id = $1",
        [id[`m${person}`]],
      );
    }

    async function move(emergencyId: unknown, back: string) {
      await db.query(
        `update private.sealed_care_emergencies
            set started_at = started_at - $2::interval, expires_at = expires_at - $2::interval
          where id = $1`,
        [emergencyId, back],
      );
    }

    it("lets nobody reach the tables but the guard, which cannot delete or rewrite a note", async () => {
      const { rows } = await db.query(
        `select c.relname, c.relrowsecurity and c.relforcerowsecurity as forced,
                (select array_agg(p.polname::text) from pg_policy p where p.polrelid = c.oid) as policies,
                (select array_agg(distinct a.grantee::regrole::text || ' ' || a.privilege_type order by a.grantee::regrole::text || ' ' || a.privilege_type)
                   from aclexplode(c.relacl) a where a.grantee <> c.relowner) as grants
           from pg_class c where c.relnamespace = 'private'::regnamespace
            and c.relkind = 'r' and c.relname like 'sealed\\_care\\_%'
          order by c.relname collate "C"`,
      );

      expect(rows).toEqual(
        TABLES.map((relname) => ({
          relname,
          forced: true,
          policies: ["tenant_guard_isolation"],
          grants: ["tenant_guard INSERT", "tenant_guard SELECT"],
        })),
      );

      const columns = await db.query(
        `select table_name || '.' || column_name as c from information_schema.column_privileges
          where table_schema = 'private' and table_name like 'sealed\\_care\\_%'
            and grantee = 'tenant_guard' and privilege_type = 'UPDATE' order by 1`,
      );

      expect(readRows(columns.rows).map((row) => row.c)).toEqual([
        "sealed_care_cases.closed_at",
        "sealed_care_emergencies.ended_at",
        "sealed_care_emergency_reviews.review_note",
        "sealed_care_emergency_reviews.reviewed_at",
        "sealed_care_emergency_reviews.reviewed_by",
        "sealed_care_emergency_reviews.taken_over_at",
        "sealed_care_intakes.case_id",
        "sealed_care_intakes.closed_at",
        "sealed_care_intakes.closed_by",
        "sealed_care_intakes.last_arrived_at",
        "sealed_care_intakes.linked_at",
        "sealed_care_intakes.linked_by",
        "sealed_care_intakes.reply_waiting_since",
        "sealed_care_participants.left_at",
        "sealed_care_participants.removed_by",
        "sealed_care_receivers.ended_at",
        "sealed_care_receivers.ended_by",
      ]);
    });

    it("lets signed-in people only call the commands and the reads, and the service key none of them", async () => {
      const { rows } = await db.query(
        `select p.pronamespace::regnamespace::text as schema, p.proname as name,
                has_function_privilege('authenticated', p.oid, 'execute') as signed_in,
                has_function_privilege('anon', p.oid, 'execute')
                  or has_function_privilege('service_role', p.oid, 'execute') as others
           from pg_proc p where p.proname like '%sealed\\_care\\_%'
          order by p.proname collate "C", 1`,
      );

      const called = readRows(rows).filter((row) => row.signed_in === true);
      expect(
        called.map((row) => `${readText(row.schema)}.${readText(row.name)}`),
      ).toEqual(
        FUNCTIONS.flatMap((name) => [`public.${name}`, `tenant_guard.${name}`]),
      );
      expect(readRows(rows).filter((row) => row.others !== false)).toEqual([]);
    });

    it("opens a case to its participants, with who can see it and its notes in order", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        await ok("COUN", "add_sealed_care_entry", [
          caseId,
          "She sleeps again.",
          1,
        ]);
        const seen = await ok("COUN", "sealed_care_case", [caseId, null]);
        expect(seen).toMatchObject({
          id: caseId,
          personnel_id: id.WORKER,
          purpose: "Support after a loss",
          closed_at: null,
          standing: "counselor",
          can_take_over: false,
          emergency: null,
          emergency_people: [],
          next_before_no: null,
          people: [
            {
              user_id: id.LEAD,
              name: "Lee Lead",
              care_role: "lead",
              has_access: true,
              is_you: false,
            },
            {
              user_id: id.COUN,
              name: "Cam Counselor",
              care_role: "counselor",
              has_access: true,
              is_you: true,
            },
          ],
          entries: [
            {
              entry_no: 2,
              corrects_no: 1,
              author_name: "Cam Counselor",
              content: "She sleeps again.",
            },
            {
              entry_no: 1,
              corrects_no: null,
              author_name: "Lee Lead",
              content: NOTE,
            },
          ],
        });
        await expect(
          ok("COUN", "sealed_care_cases", [id.WORKER]),
        ).resolves.toMatchObject({
          cases: [{ id: caseId, standing: "counselor" }],
          emergency: null,
        });
      }));

    it.each<{ who: Person; opts?: Call }>([
      { who: "OUT" },
      { who: "SELF" },
      { who: "OUT", opts: { schema: "tenant_guard" } },
    ])(
      "answers $who about a sealed case as about no case: every read and command, whole answer",
      ({ who, opts }) =>
        tx(async () => {
          const before = {
            cases: await call(who, "sealed_care_cases", [id.WORKER], opts),
            reviews: await call(who, "sealed_care_reviews", [], opts),
          };

          const sealed = await startCaseWithCounselor();
          const none = randomUUID();

          expect(before.cases.r).toEqual({ cases: [], emergency: null });
          await expect(
            call(who, "sealed_care_cases", [id.WORKER], opts),
          ).resolves.toEqual(before.cases);
          await expect(
            call(who, "sealed_care_cases", [id.PLAIN], opts),
          ).resolves.toEqual(before.cases);
          await expect(
            call(who, "sealed_care_reviews", [], opts),
          ).resolves.toEqual(before.reviews);

          for (const [fn, args] of [
            ["sealed_care_case", [null]],
            ["sealed_care_case_log", [null, null]],
            ["sealed_care_people", []],
            ["add_sealed_care_entry", ["Hello", null]],
            ["add_sealed_care_entry", ["Hello", 1]],
            ["set_sealed_care_participant", [id.OUT, "lead"]],
            ["set_sealed_care_participant", [id.COUN, null]],
            ["set_sealed_care_case_closed", [true]],
            ["take_over_sealed_care_case", []],
            ["review_sealed_care_emergency", ["Read it", false]],
            ["end_sealed_care_emergency", []],
          ] as const) {
            const closed = await call(who, fn, [sealed, ...args], opts);
            const unknown = await call(who, fn, [none, ...args], opts);
            expect(closed, fn).toEqual(unknown);
            expect(closed, fn).toMatchObject(
              fn === "end_sealed_care_emergency"
                ? { code: null, r: { changed: false } }
                : NOT_FOUND,
            );
          }
        }),
    );

    it("refuses an administrator without Member Care access, another organization and the service key", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        await expect(openCase("ADM", caseId)).resolves.toMatchObject({
          code: "42501",
        });
        await expect(
          call("ADM", "sealed_care_cases", [id.WORKER]),
        ).resolves.toMatchObject({ code: "42501" });
        await expect(
          call("ADM", "start_sealed_care_emergency", [id.WORKER, REASON]),
        ).resolves.toMatchObject({ code: "42501" });
        await expect(openCase("UB", caseId)).resolves.toMatchObject(NOT_FOUND);
        await expect(
          call("UB", "sealed_care_cases", [id.WORKER]),
        ).resolves.toMatchObject(NOT_FOUND);
        await expect(
          openCase("UB", caseId, { tenant: "TA" }),
        ).resolves.toMatchObject(NO_ASSIGNMENT);

        for (const sql of [
          `select public.sealed_care_case('${caseId}', null)`,
          `select public.start_sealed_care_emergency('${id.WORKER}', '${randomUUID()}', '${REASON}')`,
          "select * from private.sealed_care_entries",
        ]) {
          await db.query("savepoint service");
          await db.query("set local role service_role");
          await expect(db.query(sql)).rejects.toMatchObject({ code: "42501" });
          await db.query("rollback to savepoint service");
        }
      }));

    it("gives an administrator with a Member Care role what any other carer sees", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        const care = randomUUID();
        await db.query(
          `insert into authz.memberships (id, user_id, tenant_id, role, staff_role)
           values ($1, $2, $3, 'staff', 'member_care')`,
          [care, id.ADM, id.TA],
        );
        await expect(
          openCase("ADM", caseId, { assignment: care }),
        ).resolves.toMatchObject(NOT_FOUND);
        await expect(
          ok("ADM", "sealed_care_cases", [id.WORKER], { assignment: care }),
        ).resolves.toEqual({ cases: [], emergency: null });
        await expect(openCase("ADM", caseId)).resolves.toMatchObject({
          code: "42501",
        });
      }));

    it("never puts a person on a case about themselves, also when their login is linked later", () =>
      tx(async () => {
        const own = { code: "55000", hint: "SEALED_CARE_OWN_RECORD" };

        for (const fn of [
          ["start_sealed_care_case", "Why"],
          ["start_sealed_care_emergency", REASON],
        ] as const) {
          await expect(
            call("SELF", fn[0], [id.WORKER, fn[1]]),
          ).resolves.toMatchObject(own);
        }

        const caseId = await startCaseWithCounselor();
        await expect(
          call("SELF", "start_sealed_care_emergency", [id.WORKER, REASON]),
        ).resolves.toMatchObject(own);
        await expect(
          call("LEAD", "set_sealed_care_participant", [
            caseId,
            id.SELF,
            "carer",
          ]),
        ).resolves.toMatchObject({ code: "55000", hint: "SEALED_CARE_PERSON" });
        const { people } = await ok("LEAD", "sealed_care_people", [caseId]);
        expect(people).toEqual([
          { user_id: id.OUT, name: "Ode Outsider" },
          { user_id: id.SECOND, name: "Sol Second" },
        ]);
        await db.query(
          `insert into public.account_links (tenant_id, user_id, party_id, linked_via)
           values ($1, $2, $3, 'account_claim')`,
          [id.TA, id.COUN, id.WORKER],
        );
        await expect(openCase("COUN", caseId)).resolves.toMatchObject(
          NOT_FOUND,
        );
      }));

    it("lets only a lead change who is on the case, close it and read its log, and keeps one lead", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        const leadOnly = { code: "55000", hint: "SEALED_CARE_LEAD_ONLY" };
        await expect(
          call("COUN", "set_sealed_care_participant", [
            caseId,
            id.OUT,
            "carer",
          ]),
        ).resolves.toMatchObject(leadOnly);
        await expect(
          call("COUN", "set_sealed_care_case_closed", [caseId, true]),
        ).resolves.toMatchObject(leadOnly);
        await expect(
          call("COUN", "sealed_care_case_log", [caseId, null, null]),
        ).resolves.toMatchObject(NOT_FOUND);

        for (const role of [null, "carer"]) {
          await expect(
            call("LEAD", "set_sealed_care_participant", [
              caseId,
              id.LEAD,
              role,
            ]),
          ).resolves.toMatchObject({
            code: "55000",
            hint: "SEALED_CARE_LAST_LEAD",
          });
        }

        for (const person of [id.ADM, id.UB, randomUUID()]) {
          await expect(
            call("LEAD", "set_sealed_care_participant", [
              caseId,
              person,
              "carer",
            ]),
          ).resolves.toMatchObject({
            code: "55000",
            hint: "SEALED_CARE_PERSON",
          });
        }

        await ok("LEAD", "set_sealed_care_participant", [
          caseId,
          id.COUN,
          "lead",
        ]);
        await expect(
          ok("LEAD", "set_sealed_care_participant", [caseId, id.COUN, "lead"]),
        ).resolves.toEqual({ changed: false });
        await ok("COUN", "set_sealed_care_participant", [
          caseId,
          id.LEAD,
          null,
        ]);
        await expect(openCase("LEAD", caseId)).resolves.toMatchObject(
          NOT_FOUND,
        );

        const { rows } = await db.query(
          `select care_role, left_at is not null as ended from private.sealed_care_participants
            where case_id = $1 and user_id = $2 order by joined_at`,
          [caseId, id.COUN],
        );

        expect(rows).toEqual([
          { care_role: "counselor", ended: true },
          { care_role: "lead", ended: false },
        ]);
        await expect(actions(caseId)).resolves.toEqual([
          "Lee Lead: case_started",
          "Lee Lead: participant_added",
          "Lee Lead: entry_added",
          "Lee Lead: participant_changed",
          "Cam Counselor: participant_removed",
        ]);

        const log = await ok("COUN", "sealed_care_case_log", [
          caseId,
          null,
          null,
        ]);

        expect(log).toMatchObject({
          has_more: false,
          items: [
            {
              action: "participant_removed",
              actor_name: "Cam Counselor",
              person_name: "Lee Lead",
              care_role: "lead",
            },
            { action: "participant_changed" },
            { action: "entry_added" },
            { action: "participant_added" },
            { action: "case_started" },
          ],
        });
        expect(JSON.stringify(log)).not.toContain(NOTE);
      }));

    it("counts only a lead who still has Member Care access as the lead that stays", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        await ok("LEAD", "set_sealed_care_participant", [
          caseId,
          id.COUN,
          "lead",
        ]);
        await endAccess("COUN");
        await expect(
          call("LEAD", "set_sealed_care_participant", [caseId, id.LEAD, null]),
        ).resolves.toMatchObject({ hint: "SEALED_CARE_LAST_LEAD" });
      }));

    it("closes the case for a participant the moment their Member Care access ends", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        await endAccess("COUN");
        const other = randomUUID();
        await db.query(
          `insert into authz.memberships (id, user_id, tenant_id, role, staff_role)
           values ($1, $2, $3, 'staff', 'finance')`,
          [other, id.COUN, id.TA],
        );
        await expect(
          openCase("COUN", caseId, { assignment: other }),
        ).resolves.toMatchObject({ code: "42501" });
        await expect(openCase("COUN", caseId)).resolves.toMatchObject(
          NO_ASSIGNMENT,
        );
        await expect(
          ok("LEAD", "sealed_care_case", [caseId, null]),
        ).resolves.toMatchObject({
          people: [
            { name: "Lee Lead", has_access: true },
            { name: "Cam Counselor", has_access: false },
          ],
        });
      }));

    it("keeps notes, pages them, and takes none that is empty, too long, about nothing or in a closed case", () =>
      tx(async () => {
        const caseId = await startCase();

        for (let index = 1; index <= 51; index += 1) {
          await ok("LEAD", "add_sealed_care_entry", [
            caseId,
            `Note ${index}`,
            null,
          ]);
        }

        const first = await ok("LEAD", "sealed_care_case", [caseId, null]);
        expect(first.next_before_no).toBe(2);
        await expect(
          ok("LEAD", "sealed_care_case", [caseId, 2]),
        ).resolves.toMatchObject({
          next_before_no: null,
          entries: [{ entry_no: 1, content: "Note 1" }],
        });

        for (const args of [
          [" \n ", null],
          ["x".repeat(20_001), null],
          ["Correction", 99],
        ]) {
          await expect(
            call("LEAD", "add_sealed_care_entry", [caseId, ...args]),
          ).resolves.toMatchObject({ code: "22023" });
        }

        await ok("LEAD", "set_sealed_care_case_closed", [caseId, true]);
        await expect(
          call("LEAD", "add_sealed_care_entry", [caseId, "Late", null]),
        ).resolves.toMatchObject({ hint: "SEALED_CARE_CLOSED" });
        await expect(openCase("OUT", caseId)).resolves.toMatchObject(NOT_FOUND);
        await ok("LEAD", "set_sealed_care_case_closed", [caseId, false]);
        await ok("LEAD", "add_sealed_care_entry", [caseId, "Again", null]);
      }));

    it("stores a note once when it is sent again, and refuses its request id for anything else", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        const same = { request: randomUUID() };

        const send = (who: Person, text: string, corrects: number | null) =>
          call(who, "add_sealed_care_entry", [caseId, text, corrects], same);

        const saved = { code: null, r: { entry_no: 2 } };
        await expect(send("COUN", "Once", 1)).resolves.toMatchObject(saved);
        await expect(send("COUN", " Once\n", 1)).resolves.toMatchObject(saved);

        for (const [who, text, corrects] of [
          ["COUN", "Twice", 1],
          ["COUN", "Once", null],
          ["LEAD", "Once", 1],
        ] as const) {
          await expect(send(who, text, corrects)).resolves.toMatchObject({
            hint: "SEALED_CARE_REQUEST_REUSED",
          });
        }

        await ok("LEAD", "set_sealed_care_case_closed", [caseId, true]);
        await expect(send("COUN", "Once", 1)).resolves.toMatchObject(saved);
        await expect(
          ok("LEAD", "sealed_care_case", [caseId, null]),
        ).resolves.toMatchObject({
          entries: [{ entry_no: 2 }, { entry_no: 1 }],
        });

        const seen = await actions(caseId);
        expect(
          seen.filter((line) => line === "Cam Counselor: entry_added"),
        ).toHaveLength(1);
      }));

    it.each([
      {
        fn: "start_sealed_care_case",
        text: "Support after a loss",
        table: "sealed_care_cases",
      },
      {
        fn: "start_sealed_care_emergency",
        text: REASON,
        table: "sealed_care_emergencies",
      },
    ])(
      "answers a repeated $fn with the first one",
      async ({ fn, text, table }) =>
        await tx(async () => {
          await startCase();
          const same = { request: randomUUID() };
          const first = await ok("OUT", fn, [id.WORKER, text], same);
          await expect(ok("OUT", fn, [id.WORKER, text], same)).resolves.toEqual(
            first,
          );

          for (const args of [
            [id.WORKER, `${text} And more.`],
            [id.PLAIN, text],
          ]) {
            await expect(call("OUT", fn, args, same)).resolves.toMatchObject({
              hint: "SEALED_CARE_REQUEST_REUSED",
            });
          }

          await expect(
            call("OUT", fn, [id.WORKER, text], { request: null }),
          ).resolves.toMatchObject({ code: "22023" });

          const other = await ok("SECOND", fn, [id.WORKER, text], same);
          expect(other.id).not.toBe(first.id);

          const { rows } = await db.query(
            `select count(*)::int as n from private.${table} where request_id = $1`,
            [same.request],
          );

          expect(rows).toEqual([{ n: 2 }]);
        }),
    );

    it("asks emergency access for a fresh sign-in and a reason in a full sentence", () =>
      tx(async () => {
        await startCase();
        await expect(
          call("OUT", "start_sealed_care_emergency", [id.WORKER, REASON], {
            proof: false,
          }),
        ).resolves.toMatchObject({
          code: "42501",
          hint: "FRESH_PROOF_REQUIRED",
        });

        for (const reason of [
          null,
          "",
          "urgent",
          `a${" ".repeat(60)}b`,
          "!".repeat(60),
          "x".repeat(1001),
        ]) {
          await expect(
            call("OUT", "start_sealed_care_emergency", [id.WORKER, reason]),
          ).resolves.toMatchObject({ code: "22023" });
        }

        await ok("OUT", "start_sealed_care_emergency", [
          id.WORKER,
          `  ${REASON.replaceAll(" ", " \n ")} `,
        ]);

        const { rows } = await db.query(
          "select reason, expires_at - started_at = interval '24 hours' as day from private.sealed_care_emergencies where user_id = $1",
          [id.OUT],
        );

        expect(rows).toEqual([{ reason: REASON, day: true }]);
      }));

    it("opens the worker's cases read only for 24 hours, and not a minute longer", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        const plain = await startCase("PLAIN");
        await expect(openCase("OUT", caseId)).resolves.toMatchObject(NOT_FOUND);
        const use = await emergency("OUT");
        expect(use.opened).toBe(1);
        await expect(
          ok("OUT", "sealed_care_cases", [id.WORKER]),
        ).resolves.toMatchObject({
          cases: [{ id: caseId, standing: "emergency" }],
          emergency: { id: use.id, opened: 1 },
        });
        await expect(
          ok("OUT", "sealed_care_case", [caseId, null]),
        ).resolves.toMatchObject({
          standing: "emergency",
          can_take_over: false,
          emergency: { id: use.id },
          entries: [{ content: NOTE }],
        });
        await expect(
          ok("LEAD", "sealed_care_case", [caseId, null]),
        ).resolves.toMatchObject({
          emergency_people: [{ name: "Ode Outsider", is_you: false }],
        });
        await expect(openCase("OUT", plain)).resolves.toMatchObject(NOT_FOUND);
        await expect(openCase("SECOND", caseId)).resolves.toMatchObject(
          NOT_FOUND,
        );
        await expect(
          call("OUT", "add_sealed_care_entry", [caseId, "Hello", null]),
        ).resolves.toMatchObject({ hint: "SEALED_CARE_READ_ONLY" });
        await expect(
          call("OUT", "set_sealed_care_participant", [caseId, id.OUT, "lead"]),
        ).resolves.toMatchObject({ hint: "SEALED_CARE_LEAD_ONLY" });
        await expect(
          call("OUT", "sealed_care_case_log", [caseId, null, null]),
        ).resolves.toMatchObject(NOT_FOUND);

        await move(use.id, "23 hours 59 minutes");
        await expect(openCase("OUT", caseId)).resolves.toMatchObject({
          code: null,
        });
        await move(use.id, "2 minutes");
        await expect(openCase("OUT", caseId)).resolves.toMatchObject(NOT_FOUND);
        await expect(
          ok("OUT", "sealed_care_cases", [id.WORKER]),
        ).resolves.toEqual({ cases: [], emergency: null });
      }));

    it("covers the cases there are when it starts, and ends when the person ends it or loses access", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        const use = await emergency("OUT");
        const later = await startCase();
        await expect(openCase("OUT", later)).resolves.toMatchObject(NOT_FOUND);
        await expect(
          ok("SECOND", "end_sealed_care_emergency", [use.id]),
        ).resolves.toEqual({ changed: false });
        await expect(
          ok("OUT", "end_sealed_care_emergency", [use.id]),
        ).resolves.toEqual({ changed: true });
        await expect(openCase("OUT", caseId)).resolves.toMatchObject(NOT_FOUND);
        await emergency("SECOND");
        await endAccess("SECOND");
        await expect(openCase("SECOND", caseId)).resolves.toMatchObject(
          NO_ASSIGNMENT,
        );
      }));

    it("tells every participant at once, and nobody else, until one of them reviews it", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        await expect(reviews("LEAD")).resolves.toEqual([]);
        await emergency("OUT");

        for (const who of ["LEAD", "COUN"] as const) {
          await expect(reviews(who)).resolves.toMatchObject([
            {
              person_name: "Ode Outsider",
              reason: REASON,
              case_id: caseId,
              case_purpose: "Support after a loss",
              taken_over: false,
            },
          ]);
        }

        for (const who of ["OUT", "SECOND", "SELF", "UB"] as const) {
          await expect(reviews(who)).resolves.toEqual([]);
        }

        const [item] = await reviews("COUN");
        await expect(
          call("OUT", "review_sealed_care_emergency", [
            item?.id,
            "Fine",
            false,
          ]),
        ).resolves.toMatchObject(NOT_FOUND);
        await expect(
          call("COUN", "review_sealed_care_emergency", [item?.id, " ", false]),
        ).resolves.toMatchObject({ code: "22023" });
        await ok("COUN", "review_sealed_care_emergency", [
          item?.id,
          "I spoke with Ode.",
          false,
        ]);
        await expect(reviews("LEAD")).resolves.toEqual([]);
        await expect(
          call("LEAD", "review_sealed_care_emergency", [
            item?.id,
            "Me too",
            false,
          ]),
        ).resolves.toMatchObject(NOT_FOUND);
      }));

    it("keeps the reviews of two cases apart, so that neither shows the other", () =>
      tx(async () => {
        const first = await startCase();

        const { id: second } = await ok("SECOND", "start_sealed_care_case", [
          id.WORKER,
          "Another matter",
        ]);

        await expect(emergency("OUT")).resolves.toMatchObject({ opened: 2 });
        const [mine] = await reviews("LEAD");
        const theirs = await reviews("SECOND");
        expect(mine).toMatchObject({ case_id: first });
        expect(theirs).toMatchObject([{ case_id: second }]);
        await ok("LEAD", "review_sealed_care_emergency", [
          mine?.id,
          "Seen",
          false,
        ]);
        await expect(reviews("SECOND")).resolves.toEqual(theirs);
      }));

    it("says when there is no case, and still records it and asks another carer to review it", () =>
      tx(async () => {
        const use = await emergency("OUT", "PLAIN");
        expect(use.opened).toBe(0);
        const [item] = await reviews("SECOND");
        expect(item).toMatchObject({
          person_name: "Ode Outsider",
          reason: REASON,
          case_id: null,
          case_purpose: null,
          taken_over: null,
        });
        await expect(reviews("OUT")).resolves.toEqual([]);

        const { rows } = await db.query(
          "select action, case_id from private.sealed_care_log where emergency_id = $1",
          [use.id],
        );

        expect(rows).toEqual([{ action: "emergency_started", case_id: null }]);
        await ok("SECOND", "review_sealed_care_emergency", [
          item?.id,
          "Asked",
          null,
        ]);
        await expect(reviews("LEAD")).resolves.toEqual([]);
      }));

    it("lets another carer review when no participant is left, in the same words as for no case, but never the worker", () =>
      tx(async () => {
        await startCaseWithCounselor();
        await endAccess("LEAD");
        await endAccess("COUN");
        await emergency("OUT");
        await emergency("OUT", "PLAIN");
        const items = await reviews("SECOND");
        expect(items).toHaveLength(2);

        const told = items.map(
          ({ id: _id, started_at: _start, ends_at: _end, ...rest }) => rest,
        );

        expect(told[0]).toEqual(told[1]);
        await expect(reviews("SELF")).resolves.toHaveLength(1);
      }));

    it("gives a carer outside the cases one item for one use, however many cases it covers, and one review settles it", () =>
      tx(async () => {
        await startCase();
        await ok("COUN", "start_sealed_care_case", [id.WORKER, "Another"]);
        await endAccess("LEAD");
        await endAccess("COUN");
        const use = await emergency("OUT");
        expect(use.opened).toBe(2);
        await emergency("OUT", "PLAIN");
        const items = await reviews("SECOND");

        const told = items.map(
          ({ id: _id, started_at: _start, ends_at: _end, ...rest }) => rest,
        );

        expect(told).toHaveLength(2);
        expect(told[0]).toEqual(told[1]);
        await expect(reviews("SELF")).resolves.toHaveLength(1);

        for (const item of items) {
          await expect(
            ok("SECOND", "review_sealed_care_emergency", [
              item.id,
              "Asked",
              null,
            ]),
          ).resolves.toEqual({ changed: true });
        }

        await expect(reviews("SECOND")).resolves.toEqual([]);

        const { rows } = await db.query(
          `select count(*)::int as n, count(reviewed_by)::int as reviewed,
                  (select count(*)::int from private.sealed_care_log l where l.emergency_id = $1 and l.action = 'emergency_reviewed') as logged
             from private.sealed_care_emergency_reviews where emergency_id = $1`,
          [use.id],
        );

        expect(rows).toEqual([{ n: 2, reviewed: 2, logged: 2 }]);
      }));

    it("shows a participant only the item of their own case when the use covers another case too", () =>
      tx(async () => {
        const mine = await startCase();
        await ok("COUN", "start_sealed_care_case", [id.WORKER, "Another"]);
        await endAccess("COUN");
        await emergency("OUT");
        const items = await reviews("LEAD");
        expect(items).toMatchObject([{ case_id: mine }]);
        await expect(reviews("SECOND")).resolves.toMatchObject([
          { case_id: null },
        ]);
        await ok("LEAD", "review_sealed_care_emergency", [
          items[0]?.id,
          "Ok",
          false,
        ]);
        await expect(reviews("LEAD")).resolves.toEqual([]);
        await expect(reviews("SECOND")).resolves.toEqual([]);
      }));

    it("lets a person who took a case over change its people or close it only after somebody reviewed their access", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        await endAccess("LEAD");
        await emergency("OUT");
        await ok("OUT", "take_over_sealed_care_case", [caseId]);
        await expect(
          ok("OUT", "sealed_care_case", [caseId, null]),
        ).resolves.toMatchObject({ standing: "lead", awaits_review: true });

        for (const [fn, args] of [
          ["set_sealed_care_participant", [id.COUN, null]],
          ["set_sealed_care_participant", [id.COUN, "carer"]],
          ["set_sealed_care_participant", [id.SECOND, "carer"]],
          ["set_sealed_care_case_closed", [true]],
        ] as const) {
          await expect(
            call("OUT", fn, [caseId, ...args]),
          ).resolves.toMatchObject({ hint: "SEALED_CARE_REVIEW_FIRST" });
        }

        await ok("OUT", "add_sealed_care_entry", [caseId, "I lead now", null]);
        const [item] = await reviews("COUN");
        expect(item).toMatchObject({ case_id: caseId, taken_over: true });
        await ok("COUN", "review_sealed_care_emergency", [
          item?.id,
          "Right",
          true,
        ]);
        await expect(
          ok("OUT", "sealed_care_case", [caseId, null]),
        ).resolves.toMatchObject({ awaits_review: false });
        await ok("OUT", "set_sealed_care_participant", [
          caseId,
          id.SECOND,
          "carer",
        ]);
        await ok("OUT", "set_sealed_care_case_closed", [caseId, true]);
      }));

    it("lets the person with emergency access take over a case without a live lead, on record and for review", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        await emergency("OUT");
        await expect(
          call("OUT", "take_over_sealed_care_case", [caseId]),
        ).resolves.toMatchObject({ hint: "SEALED_CARE_HAS_LEAD" });
        await expect(
          call("COUN", "take_over_sealed_care_case", [caseId]),
        ).resolves.toMatchObject({ hint: "SEALED_CARE_HAS_LEAD" });
        await endAccess("LEAD");
        await expect(
          ok("OUT", "sealed_care_case", [caseId, null]),
        ).resolves.toMatchObject({ can_take_over: true });
        await ok("OUT", "take_over_sealed_care_case", [caseId]);
        await expect(
          ok("OUT", "sealed_care_case", [caseId, null]),
        ).resolves.toMatchObject({ standing: "lead", can_take_over: false });
        await expect(reviews("COUN")).resolves.toMatchObject([
          { case_id: caseId, taken_over: true },
        ]);
        await expect(reviews("OUT")).resolves.toEqual([]);
        await expect(actions(caseId)).resolves.toContain(
          "Ode Outsider: case_taken_over",
        );
      }));

    it("takes a case over only on a use that still waits for its review", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        await endAccess("LEAD");
        await emergency("OUT");
        const [first] = await reviews("COUN");
        await ok("COUN", "review_sealed_care_emergency", [
          first?.id,
          "Needed",
          false,
        ]);
        await expect(
          ok("OUT", "sealed_care_case", [caseId, null]),
        ).resolves.toMatchObject({
          standing: "emergency",
          can_take_over: false,
        });
        const before = await actions(caseId);
        await expect(
          call("OUT", "take_over_sealed_care_case", [caseId]),
        ).resolves.toMatchObject({
          code: "55000",
          hint: "SEALED_CARE_USE_REVIEWED",
        });
        await expect(actions(caseId)).resolves.toEqual(before);

        await emergency("OUT");
        await expect(
          ok("OUT", "sealed_care_case", [caseId, null]),
        ).resolves.toMatchObject({ can_take_over: true });
        await ok("OUT", "take_over_sealed_care_case", [caseId]);

        for (const [fn, args] of [
          ["set_sealed_care_participant", [id.SECOND, "carer"]],
          ["set_sealed_care_case_closed", [true]],
        ] as const) {
          await expect(
            call("OUT", fn, [caseId, ...args]),
          ).resolves.toMatchObject({ hint: "SEALED_CARE_REVIEW_FIRST" });
        }

        const [second, ...rest] = await reviews("COUN");
        expect(second).toMatchObject({ case_id: caseId, taken_over: true });
        expect(second?.id).not.toBe(first?.id);
        expect(rest).toEqual([]);
        await ok("COUN", "review_sealed_care_emergency", [
          second?.id,
          "Right",
          true,
        ]);
        await ok("OUT", "set_sealed_care_case_closed", [caseId, true]);
      }));

    it("settles a participant's review only when it says what the use has become", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        await endAccess("LEAD");
        await emergency("OUT");
        const [item] = await reviews("COUN");
        await ok("OUT", "take_over_sealed_care_case", [caseId]);

        for (const seen of [false, null]) {
          await expect(
            call("COUN", "review_sealed_care_emergency", [
              item?.id,
              "Needed",
              seen,
            ]),
          ).resolves.toMatchObject({
            code: "55000",
            hint: "SEALED_CARE_REVIEW_CHANGED",
          });
        }

        await expect(reviews("COUN")).resolves.toMatchObject([
          { id: item?.id, taken_over: true },
        ]);
        await expect(
          ok("OUT", "sealed_care_case", [caseId, null]),
        ).resolves.toMatchObject({ awaits_review: true });
      }));

    it.each([null, false, true])(
      "answers a carer outside the case the same whatever they send about it (%s)",
      (seen) =>
        tx(async () => {
          const caseId = await startCaseWithCounselor();
          await endAccess("LEAD");
          await endAccess("COUN");
          await emergency("OUT");
          await ok("OUT", "take_over_sealed_care_case", [caseId]);
          const [item] = await reviews("SECOND");
          expect(item).toMatchObject({ case_id: null, taken_over: null });
          await expect(
            ok("SECOND", "review_sealed_care_emergency", [
              item?.id,
              "Asked",
              seen,
            ]),
          ).resolves.toEqual({ changed: true });
        }),
    );

    it("logs every opening in an emergency, and a participant's once a day", () =>
      tx(async () => {
        const caseId = await startCaseWithCounselor();
        await emergency("OUT");
        await openCase("COUN", caseId);
        await openCase("COUN", caseId);
        await openCase("OUT", caseId);
        await openCase("OUT", caseId);
        await db.query(
          "update private.sealed_care_log set opened_on = opened_on - 1 where case_id = $1 and opened_on is not null",
          [caseId],
        );
        await openCase("COUN", caseId);
        const seen = await actions(caseId);
        expect(
          seen.filter((line) => line === "Cam Counselor: case_opened"),
        ).toHaveLength(2);
        expect(
          seen.filter(
            (line) => line === "Ode Outsider: case_opened_in_emergency",
          ),
        ).toHaveLength(2);
      }));

    it("leaves the shared care records, the worker, the timeline and the audit log as they were", () =>
      tx(async () => {
        async function shared() {
          const { rows } = await db.query(
            `select
               (select count(*) from public.audit_logs where tenant_id = $1)::int as audit,
               (select count(*) from public.crm_command_logs where tenant_id = $1)::int as commands,
               (select count(*) from public.member_care_activities where tenant_id = $1)::int as activities,
               (select count(*) from public.member_care_private_notes where tenant_id = $1)::int as notes,
               (select count(*) from public.crm_notes where tenant_id = $1)::int as crm_notes,
               (select count(*) from public.notification_queue where tenant_id = $1)::int as queue,
               (select count(*) from public.mission_control_attention_items where tenant_id = $1)::int as attention,
               (select to_jsonb(m) from public.missionaries m where m.id = $2) as worker,
               (select to_jsonb(p) from public.parties p where p.id = $2) as party`,
            [id.TA, id.WORKER],
          );

          await db.query("savepoint directory");
          await actAs(db, id, "OUT", {});

          const directory = await db.query(
            "select * from public.member_care_directory_rows($1, null, 250) order by id",
            [id.TA],
          );

          await db.query("rollback to savepoint directory");

          return { counts: rows, directory: directory.rows };
        }

        const before = await shared();
        expect(before.directory).toHaveLength(2);
        const caseId = await startCaseWithCounselor();
        await emergency("OUT");
        await openCase("OUT", caseId);
        await ok("LEAD", "set_sealed_care_case_closed", [caseId, true]);
        await expect(shared()).resolves.toEqual(before);
      }));

    it("keeps a worker with a sealed case when an import is undone, with the answer of any later change", () =>
      tx(async () => {
        const batch = randomUUID();
        const reversal = randomUUID();
        await db.query("set local session_replication_role = replica");
        await db.query(
          `insert into private.import_batches (tenant_id, id, source, request_id, object_key, created_by, actor_id, assignment_id, state, phase, attempt, lease_until, committed_at)
           values ($1::uuid, $2::uuid, 'legacy', $3, $1::uuid::text || '/' || $2::uuid::text || '/input.ndjson', $4, $4, $5, 'reversing', 'reverse', 1, now() + interval '1 hour', now())`,
          [id.TA, batch, reversal, id.ADM, id.mADM],
        );
        await db.query("set local session_replication_role = origin");

        const workers = [
          readText(id.WORKER),
          readText(id.PLAIN),
          randomUUID(),
          randomUUID(),
        ];

        for (const [index, worker] of workers.entries()) {
          if (index > 1) {
            await db.query(
              "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Fixture')",
              [worker, id.TA],
            );
            await db.query(
              "insert into public.missionaries (id, tenant_id, legal_entity_id, party_id) values ($1, $2, $2, $1)",
              [worker, id.TA],
            );
          }

          await db.query(
            `insert into private.import_bindings (tenant_id, source, external_id, kind, row_hash, batch_id, row_no, target_id, party_id)
             values ($1, 'legacy', $2, 'worker', repeat('a', 64), $3, $4, $5, $5)`,
            [id.TA, `w${index}`, batch, index + 1, worker],
          );
        }

        await startCase("PLAIN");
        id.THIRD = readText(workers[2]);
        await ok("LEAD", "start_sealed_care_emergency", [id.THIRD, REASON]);
        await db.query(
          `insert into public.member_care_activities (tenant_id, missionary_id, type, description, author_user_id)
           values ($1, $2, 'check_in', 'Called', $3)`,
          [id.TA, id.WORKER, id.LEAD],
        );
        await db.query("delete from public.account_links where user_id = $1", [
          id.SELF,
        ]);

        const outcomes: unknown[] = [];

        for (const [index, worker] of workers.entries()) {
          await db.query("savepoint undo");
          await db.query("set local role tenant_guard");
          await db.query("select tenant_guard.enter($1)", [id.TA]);

          const { rows } = await db.query(
            "select tenant_guard.archive_import_person($1, $2, $3) as r",
            [id.TA, batch, index + 1],
          );

          outcomes.push({
            ...readRow(readColumn(rows[0], "r")),
            target_id: readColumn(rows[0], "r", "target_id") === worker,
          });
          await db.query("rollback to savepoint undo");
        }

        const later = { result: "skipped", target_id: true };
        expect(outcomes).toEqual([
          later,
          later,
          later,
          { result: "archived", target_id: true },
        ]);
        await db.query("savepoint removal");
        await expect(
          db.query("delete from public.missionaries where id = $1", [id.PLAIN]),
        ).rejects.toMatchObject({
          code: "23503",
          table: "sealed_care_cases",
        });
        await db.query("rollback to savepoint removal");
      }));

    it("goes back only without records, says so, and goes forward again", async () => {
      const rollback = /^BEGIN;$([\s\S]*)^COMMIT;$/m.exec(
        readFileSync(ROLLBACK, "utf-8"),
      )?.[1];

      const down = readText(rollback);
      await db.query("begin");

      try {
        await db.query(laterWorkflowReaders.back);
        await db.query(
          migrationBody(`supabase/migrations/rollback_${HANDOVER}`),
        );
        id = fixture();
        await insertFixture(db, id);
        await db.query("savepoint records");
        await emergency("OUT", "PLAIN");
        await expect(db.query(down)).rejects.toThrow(
          "Sealed Member Care records exist: this migration cannot be rolled back",
        );
        await db.query("rollback to savepoint records");
        await db.query(down);

        const left = await db.query(
          "select count(*)::int as n from pg_proc where proname like '%sealed\\_care%' or proname = 'care_worker_is_user'",
        );

        expect(readInteger(readColumn(left.rows[0], "n"))).toBe(0);
        await db.query(migrationBody(MIGRATION));
        await db.query(migrationBody(`supabase/migrations/${HANDOVER}`));
        await db.query(laterWorkflowReaders.forward);
        await startCaseWithCounselor();
      } finally {
        await db.query("rollback");
      }
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2899: two people at the same sealed case (real stack)",
  () => {
    const id = fixture();
    const db = new Client({ connectionString: ADMIN_URL });
    const other = new Client({ connectionString: ADMIN_URL });
    let caseId = "";

    beforeAll(async () => {
      await db.connect();
      await other.connect();
      await insertFixture(db, id);
      await db.query("begin");

      const started = await run(db, id, "LEAD", "start_sealed_care_case", [
        id.WORKER,
        "Support after a loss",
      ]);

      caseId = readText(readRow(started.r).id);
      await run(db, id, "LEAD", "set_sealed_care_participant", [
        caseId,
        id.COUN,
        "lead",
      ]);
      await db.query("commit");
    });

    afterAll(async () => {
      const committed = {
        tenants: [id.TA, id.TB].map(readText),
        users: Object.keys(PEOPLE).map((person) => readText(id[person])),
      };

      try {
        await removeTenantsAndLogins(db, committed);

        const left = await leftovers(db, committed);
        const { orphans } = await foreignKeyOrphans(db);

        assert.deepEqual(left, {});
        assert.deepEqual(orphans, []);
      } finally {
        await db.end();
        await other.end();
      }
    });

    async function waiting(client: Client) {
      const { rows } = await client.query("select pg_backend_pid() as pid");

      return readInteger(readColumn(rows[0], "pid"));
    }

    async function untilBlocked(watcher: Client, pid: number) {
      await expect
        .poll(
          async () => {
            const { rows } = await watcher.query(
              "select cardinality(pg_blocking_pids($1)) > 0 as blocked",
              [pid],
            );

            return readColumn(rows[0], "blocked");
          },
          { timeout: 20_000 },
        )
        .toBe(true);
    }

    it("does not make somebody outside wait for a case that is in use", async () => {
      await db.query("begin");
      await other.query("begin");

      try {
        await run(db, id, "LEAD", "add_sealed_care_entry", [
          caseId,
          "In use",
          null,
        ]);
        await other.query("set local lock_timeout = '2s'");
        await expect(
          run(other, id, "OUT", "add_sealed_care_entry", [
            caseId,
            "Hello",
            null,
          ]),
        ).resolves.toMatchObject(NOT_FOUND);
      } finally {
        await db.query("rollback");
        await other.query("rollback");
      }
    });

    it("refuses a note when access ended while it was being saved", async () => {
      await db.query("begin");
      await other.query("begin");
      const pid = await waiting(other);

      try {
        await db.query("select private.lock_tenant($1)", [id.TA]);
        await db.query(
          "update authz.memberships set is_active = false where id = $1",
          [id.mCOUN],
        );

        const saving = run(other, id, "COUN", "add_sealed_care_entry", [
          caseId,
          "Too late",
          null,
        ]);

        await untilBlocked(db, pid);
        await db.query("commit");
        await expect(saving).resolves.toMatchObject({ code: "42501" });
      } finally {
        await db.query("rollback");
        await other.query("rollback");
        await db.query(
          "update authz.memberships set is_active = true where id = $1",
          [id.mCOUN],
        );
      }
    });

    it("keeps one lead when two leads remove each other at the same moment", async () => {
      await db.query("begin");
      await other.query("begin");
      const pid = await waiting(other);

      try {
        const first = await run(db, id, "LEAD", "set_sealed_care_participant", [
          caseId,
          id.COUN,
          null,
        ]);

        expect(first).toMatchObject({ code: null, r: { changed: true } });

        const second = run(other, id, "COUN", "set_sealed_care_participant", [
          caseId,
          id.LEAD,
          null,
        ]);

        await untilBlocked(db, pid);
        await db.query("commit");
        await expect(second).resolves.toMatchObject(NOT_FOUND);
        await other.query("commit");

        const { rows } = await db.query(
          "select user_id from private.sealed_care_participants where case_id = $1 and left_at is null",
          [caseId],
        );

        expect(rows).toEqual([{ user_id: id.LEAD }]);
      } finally {
        await db.query("rollback");
        await other.query("rollback");
      }
    });

    async function done(
      client: Client,
      who: Person,
      fn: string,
      args: readonly unknown[],
    ) {
      const answer = await run(client, id, who, fn, args);
      expect(answer.code, answer.message).toBeNull();

      return readRow(answer.r);
    }

    async function caseInAnEmergency() {
      await db.query("begin");

      const { id: started } = await done(db, "LEAD", "start_sealed_care_case", [
        id.PLAIN,
        "Support after a loss",
      ]);

      await done(db, "LEAD", "set_sealed_care_participant", [
        started,
        id.COUN,
        "counselor",
      ]);

      const use = await done(db, "SECOND", "start_sealed_care_emergency", [
        id.PLAIN,
        REASON,
      ]);

      await db.query("commit");

      return { sealed: readText(started), use: readText(use.id) };
    }

    async function whileHeld(
      hold: () => Promise<object>,
      ask: () => Promise<Answer>,
      meanwhile: () => Promise<object> = async () => ({}),
    ) {
      await db.query("begin");
      await other.query("begin");
      const pid = await waiting(other);

      try {
        await hold();
        const asked = ask();
        await untilBlocked(db, pid);
        await meanwhile();
        await db.query("commit");
        const answer = await asked;
        await other.query("commit");

        return answer;
      } finally {
        await db.query("rollback");
        await other.query("rollback");
      }
    }

    async function openings(sealed: string, who: Person) {
      const { rows } = await db.query(
        `select action from private.sealed_care_log
          where case_id = $1 and actor_user_id = $2 and action like 'case_opened%'
          order by logged_at, id`,
        [sealed, id[who]],
      );

      return readRows(rows).map((row) => row.action);
    }

    it("does not open a case to a person who was removed while it was opening", async () => {
      const { sealed } = await caseInAnEmergency();

      const answer = await whileHeld(
        () =>
          done(db, "LEAD", "set_sealed_care_participant", [
            sealed,
            id.COUN,
            null,
          ]),
        () => run(other, id, "COUN", "sealed_care_case", [sealed, null]),
      );

      expect(answer).toMatchObject(NOT_FOUND);
      await expect(openings(sealed, "COUN")).resolves.toEqual([]);
    });

    it("does not open a case when emergency access ended while it was opening", async () => {
      const { sealed, use } = await caseInAnEmergency();

      const answer = await whileHeld(
        async () => {
          await done(db, "LEAD", "add_sealed_care_entry", [sealed, NOTE, null]);
          await db.query(
            "update private.sealed_care_emergencies set ended_at = clock_timestamp() where user_id = $1 and id <> $2 and ended_at is null",
            [id.SECOND, use],
          );

          return await done(db, "SECOND", "end_sealed_care_emergency", [use]);
        },
        () => run(other, id, "SECOND", "sealed_care_case", [sealed, null]),
      );

      expect(answer).toMatchObject(NOT_FOUND);
      await expect(openings(sealed, "SECOND")).resolves.toEqual([]);
    });

    it("opens a case as what the person is to it after the wait, and logs that", async () => {
      const { sealed } = await caseInAnEmergency();

      const answer = await whileHeld(
        () =>
          done(db, "LEAD", "set_sealed_care_participant", [
            sealed,
            id.SECOND,
            "carer",
          ]),
        () => run(other, id, "SECOND", "sealed_care_case", [sealed, null]),
      );

      expect(answer).toMatchObject({ code: null, r: { standing: "carer" } });
      await expect(openings(sealed, "SECOND")).resolves.toContain(
        "case_opened",
      );
    });

    async function reviewAndTakeOver(
      judge: (sealed: string, itemId: unknown) => Promise<void>,
    ) {
      const { sealed } = await caseInAnEmergency();
      await db.query("begin");
      const { reviews } = await done(db, "COUN", "sealed_care_reviews", []);
      await db.query("commit");

      const item = readRows(Array.isArray(reviews) ? reviews : []).find(
        (review) => review.case_id === sealed,
      );

      await db.query(
        "update authz.memberships set is_active = false where id = $1",
        [id.mLEAD],
      );

      try {
        await judge(sealed, item?.id);
      } finally {
        await db.query(
          "update authz.memberships set is_active = true where id = $1",
          [id.mLEAD],
        );
      }
    }

    async function reviewRow(itemId: unknown) {
      const { rows } = await db.query(
        "select taken_over_at is not null as taken_over, reviewed_by from private.sealed_care_emergency_reviews where id = $1",
        [itemId],
      );

      return readRows(rows);
    }

    it("leaves the review open when the case is taken over while it is being reviewed", () =>
      reviewAndTakeOver(async (sealed, itemId) => {
        const answer = await whileHeld(
          () =>
            db.query(
              "select 1 from private.sealed_care_cases where id = $1 for update",
              [sealed],
            ),
          () =>
            run(other, id, "COUN", "review_sealed_care_emergency", [
              itemId,
              "Right",
              false,
            ]),
          () => done(db, "SECOND", "take_over_sealed_care_case", [sealed]),
        );

        expect(answer).toMatchObject({ hint: "SEALED_CARE_REVIEW_CHANGED" });
        await expect(reviewRow(itemId)).resolves.toEqual([
          { taken_over: true, reviewed_by: null },
        ]);
      }));

    it("refuses a take-over when the use is reviewed while it is being asked", () =>
      reviewAndTakeOver(async (sealed, itemId) => {
        const answer = await whileHeld(
          () =>
            done(db, "COUN", "review_sealed_care_emergency", [
              itemId,
              "Right",
              false,
            ]),
          () =>
            run(other, id, "SECOND", "take_over_sealed_care_case", [sealed]),
        );

        expect(answer).toMatchObject({ hint: "SEALED_CARE_USE_REVIEWED" });
        await expect(reviewRow(itemId)).resolves.toEqual([
          { taken_over: false, reviewed_by: id.COUN },
        ]);

        const { rows } = await db.query(
          "select 1 from private.sealed_care_participants where case_id = $1 and user_id = $2",
          [sealed, id.SECOND],
        );

        expect(rows).toEqual([]);
      }));

    it("starts one case when the same request arrives twice at the same moment", async () => {
      const same = { request: randomUUID() };
      const args = [id.PLAIN, "Sent twice"];
      let first: Answer | null = null;

      const second = await whileHeld(
        async () => {
          first = await run(
            db,
            id,
            "LEAD",
            "start_sealed_care_case",
            args,
            same,
          );

          return first;
        },
        () => run(other, id, "LEAD", "start_sealed_care_case", args, same),
      );

      expect(second).toMatchObject({ code: null });
      expect(second).toEqual(first);
    });
  },
);
