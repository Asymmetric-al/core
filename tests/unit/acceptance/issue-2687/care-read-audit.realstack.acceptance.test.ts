import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { readRow, readRows } from "../../../fixtures/pg-results";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { migrationBody } from "../issue-2674/harness";
import { fixture, insertFixture, run } from "../issue-2677/sealed-care-fixture";
import type { Call, Person } from "../issue-2677/sealed-care-fixture";
import { ADMIN_URL, IN_MIGRATE_JOB, keepAs } from "../issue-2678/harness";

const DIRECTORY = "supabase/migrations";
const REFUSED = { code: "42501", r: null };
const NO_ASSIGNMENT = { code: "22004", r: null };
const NOT_FOUND = { code: "P0002", r: null };
const PROFILE = "read_member_care_profile";
const OVERVIEW = "read_member_care_overview";

function sqlOf(suffix: string, rollback = false) {
  const [name, ...others] = readdirSync(DIRECTORY).filter(
    (file) =>
      file.endsWith(suffix) && file.startsWith("rollback_") === rollback,
  );

  if (!name || others.length > 0) {
    throw new Error(`Expected one file ending in ${suffix}`);
  }

  return migrationBody(`${DIRECTORY}/${name}`);
}

const SEALED_SUFFIX = "_al2687_sealed_care_read_audit.sql";
const READERS_SUFFIX = "_al2687_care_readers.sql";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-2687 WP14: each care read is recorded", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  let id = fixture();

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    id = fixture();
    await db.query("begin");
    await insertFixture(db, id);
    await db.query(
      `insert into public.member_care_activities (tenant_id, missionary_id, author_user_id, author_name_snapshot, type, title, description, occurred_at) values
         ($1, $2, $3, 'Lee Lead', 'check_in', null, 'Word-activity', '2026-03-01T10:00:00.123456Z'),
         ($1, $2, $3, 'Lee Lead', 'pastoral_note', 'Care thread update', 'Word-thread', '2026-03-02T10:00:00Z')`,
      [id.TA, id.WORKER, id.LEAD],
    );
    await db.query(
      `insert into public.member_care_goals (tenant_id, missionary_id, title, status) values
         ($1, $2, 'Word-goal', 'active'), ($1, $2, 'Word-done', 'completed'), ($3, $4, 'Word-bravo', 'active')`,
      [id.TA, id.WORKER, id.TB, id.WB],
    );
    await db.query(
      "insert into public.member_care_requirements (tenant_id, missionary_id, activity_type, interval_days, notes) values ($1, $2, 'check_in', 30, 'Word-schedule')",
      [id.TA, id.WORKER],
    );
    await db.query(
      `insert into public.member_care_private_notes (tenant_id, missionary_id, author_user_id, author_name_snapshot, content) values
         ($1, $2, $3, 'Lee Lead', 'Word-own'), ($1, $2, $4, 'Cam Counselor', 'Word-other')`,
      [id.TA, id.WORKER, id.LEAD, id.COUN],
    );
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    await db.end();
  });

  const call = (
    who: Person,
    fn: string,
    args: readonly unknown[],
    opts: Call = {},
  ) => run(db, id, who, fn, args, opts);

  const profile = (who: Person, worker = "WORKER", opts: Call = {}) =>
    call(who, PROFILE, [id[worker], null, null, null], opts);

  async function ok(
    who: Person,
    fn: string,
    args: readonly unknown[],
    opts: Call = {},
  ) {
    const answer = await call(who, fn, args, opts);
    expect(answer.code, answer.message).toBeNull();

    return readRow(answer.r);
  }

  async function recorded() {
    const { rows } = await db.query(
      `select tenant_id, sensitivity_category, actor_user_id, membership_id, record_ref, action, access_basis, grant_id, reason, origin
         from private.sensitive_read_audit where tenant_id = any($1::uuid[]) order by read_at, id`,
      [[id.TA, id.TB]],
    );

    return readRows(rows);
  }

  const line = (who: Person, record: unknown, origin: string) => ({
    tenant_id: id.TA,
    sensitivity_category: "care",
    actor_user_id: id[who],
    membership_id: id[`m${who}`],
    record_ref: record,
    action: "view",
    access_basis: "care_access",
    grant_id: null,
    reason: null,
    origin,
  });

  async function sealedCase() {
    const { id: caseId } = await ok("LEAD", "start_sealed_care_case", [
      id.WORKER,
      "Support after a loss",
    ]);

    await ok("LEAD", "add_sealed_care_entry", [caseId, "Word-sealed", null]);

    return caseId;
  }

  it("a profile answers the worker's care content and the caller's own notes, and records one line without any of it", async () => {
    const toTheMicrosecond: unknown =
      expect.stringContaining("10:00:00.123456");

    const answer = await ok("LEAD", PROFILE, [id.WORKER, null, null, null]);

    expect(answer).toMatchObject({
      person: { id: id.WORKER },
      open_goals: 1,
      sections: {
        activities: {
          has_more: false,
          rows: [
            {
              title: null,
              description: "Word-activity",
              occurred_at: toTheMicrosecond,
            },
          ],
        },
        thread: { rows: [{ description: "Word-thread" }] },
        privateNotes: { rows: [{ content: "Word-own" }] },
        requirements: { rows: [{ notes: "Word-schedule" }] },
      },
    });
    expect(JSON.stringify(answer)).toContain("Word-goal");
    expect(JSON.stringify(answer)).not.toMatch(/Word-(other|bravo)/u);

    const lines = await recorded();
    expect(lines).toEqual([line("LEAD", id.WORKER, "member_care_profile")]);
    expect(JSON.stringify(lines)).not.toContain("Word-");
  });

  it("every read is a line of its own, and an older page of one section is a read", async () => {
    await db.query(
      `insert into public.member_care_activities (tenant_id, missionary_id, author_user_id, type, description, occurred_at)
       select $1, $2, $3, 'check_in', 'Older ' || n, timestamptz '2026-01-01' + n * interval '1 minute' from generate_series(1, 60) n`,
      [id.TA, id.WORKER, id.LEAD],
    );

    const first = await ok("LEAD", PROFILE, [id.WORKER, null, null, null]);
    const page = readRow(readRow(first.sections).activities);
    const rows = readRows(Array.isArray(page.rows) ? page.rows : []);
    expect(rows).toHaveLength(50);
    expect(page.has_more).toBe(true);

    const last = readRow(rows.at(-1));

    const older = await ok("LEAD", PROFILE, [
      id.WORKER,
      "activities",
      last.occurred_at,
      last.id,
    ]);

    const next = readRow(readRow(older.sections).activities);
    expect(Object.keys(readRow(older.sections))).toEqual(["activities"]);
    expect(next.has_more).toBe(false);
    const nextRows = readRows(Array.isArray(next.rows) ? next.rows : []);
    expect(nextRows).toHaveLength(11);
    expect(
      new Set([...rows, ...nextRows].map((row) => String(row.id))).size,
    ).toBe(61);
    await expect(recorded()).resolves.toHaveLength(2);
  });

  it("counts the open goals outside the page, and the directory holds every goal past a thousand", async () => {
    await db.query(
      `insert into public.member_care_goals (tenant_id, missionary_id, title, status, updated_at)
       select $1, $2, 'Goal ' || n, case when n <= 60 then 'pending' else 'completed' end, timestamptz '2026-01-01'
         from generate_series(1, 1002) n`,
      [id.TA, id.WORKER],
    );

    await expect(
      ok("LEAD", PROFILE, [id.WORKER, null, null, null]),
    ).resolves.toMatchObject({
      open_goals: 61,
      sections: { goals: { has_more: true } },
    });

    const directory = await ok("LEAD", OVERVIEW, [false]);
    expect(directory.goals).toHaveLength(1004);
    await expect(recorded()).resolves.toHaveLength(3);
  });

  it("the directory and the dashboard record each worker in the answer, once, and nobody else's", async () => {
    const directory = await ok("LEAD", OVERVIEW, [false]);
    expect(directory).toMatchObject({ activities: null, last_contacts: null });
    expect(JSON.stringify(directory)).not.toContain("Word-bravo");

    const lines = await recorded();
    expect(lines).toHaveLength(2);
    expect(lines).toEqual(
      expect.arrayContaining([
        line("LEAD", id.WORKER, "member_care_directory"),
        line("LEAD", id.PLAIN, "member_care_directory"),
      ]),
    );

    const firstOfMarch: unknown = expect.stringContaining("2026-03-01");
    const dashboard = await ok("COUN", OVERVIEW, [true]);
    expect(JSON.stringify(dashboard.activities)).toContain("Word-thread");
    expect(
      readRow(readRow(dashboard.last_contacts)[String(id.WORKER)]),
    ).toEqual({ check_in: firstOfMarch });
    expect(JSON.stringify(dashboard)).not.toMatch(/Word-(own|other|bravo)/u);
    expect((await recorded()).slice(2)).toEqual(
      expect.arrayContaining([
        line("COUN", id.WORKER, "member_care_dashboard"),
        line("COUN", id.PLAIN, "member_care_dashboard"),
      ]),
    );
  });

  it("when the line cannot be written, nothing is read", async () => {
    const caseId = await sealedCase();
    await db.query(
      `create function pg_temp.refuse() returns trigger language plpgsql as $$ begin raise exception 'no line' using errcode = 'XX000'; end $$`,
    );
    await db.query(
      "create trigger aaa_refuse before insert on private.sensitive_read_audit for each row execute function pg_temp.refuse()",
    );

    for (const [fn, args] of [
      [PROFILE, [id.WORKER, null, null, null]],
      [OVERVIEW, [true]],
      ["sealed_care_case", [caseId, null]],
    ] as const) {
      await expect(call("LEAD", fn, args)).resolves.toMatchObject({
        code: "XX000",
        r: null,
      });
    }

    await expect(recorded()).resolves.toEqual([]);
  });

  it("an administrator with Security Clearance, and staff whose access ended, read nothing and leave no line", async () => {
    await expect(profile("ADM")).resolves.toMatchObject(REFUSED);
    await expect(call("ADM", OVERVIEW, [true])).resolves.toMatchObject(REFUSED);
    await db.query(
      "update authz.memberships set is_active = false where id = $1",
      [id.mLEAD],
    );
    await expect(profile("LEAD")).resolves.toMatchObject(NO_ASSIGNMENT);
    await expect(
      call("LEAD", OVERVIEW, [true], { schema: "tenant_guard" }),
    ).resolves.toMatchObject(REFUSED);
    await expect(recorded()).resolves.toEqual([]);
  });

  it("clearance given to the care role opens no more care, and taken from administrators leaves care as it was", async () => {
    await db.query(
      `insert into authz.security_clearance_roles (tenant_id, role_key, holds, changed_at, changed_by) values
         ($1, 'staff:development', true, now(), $2), ($1, 'staff:member_care', false, now(), $2)`,
      [id.TA, id.ADM],
    );
    await expect(profile("ADM")).resolves.toMatchObject(REFUSED);
    await expect(profile("LEAD")).resolves.toMatchObject({ code: null });
    await expect(
      call("LEAD", "reveal_worker_identity", [id.TA, id.WORKER, "Visa"]),
    ).resolves.toMatchObject(REFUSED);
  });

  it("another organization's worker, or its organization, is refused on both sides", async () => {
    await expect(profile("LEAD", "WB")).resolves.toMatchObject(NOT_FOUND);
    await expect(profile("UB")).resolves.toMatchObject(NOT_FOUND);
    await expect(
      profile("LEAD", "WB", { tenant: "TB" }),
    ).resolves.toMatchObject(NO_ASSIGNMENT);

    for (const [fn, args] of [
      [PROFILE, [id.WB, null, null, null]],
      [OVERVIEW, [true]],
    ] as const) {
      await expect(
        call("LEAD", fn, args, { tenant: "TB", schema: "tenant_guard" }),
      ).resolves.toMatchObject(REFUSED);
    }

    await expect(recorded()).resolves.toEqual([]);
  });

  it("an unknown section or half a page mark is refused", async () => {
    for (const args of [
      [id.WORKER, "sealed", "2026-01-01", randomUUID()],
      [id.WORKER, "goals", "2026-01-01", null],
      [id.WORKER, null, "2026-01-01", randomUUID()],
    ]) {
      await expect(call("LEAD", PROFILE, args)).resolves.toMatchObject({
        code: "22023",
      });
    }

    await expect(recorded()).resolves.toEqual([]);
  });

  it("a platform operator without an assignment in the organization reads no care", async () => {
    id.OPERATOR = randomUUID();
    await db.query("insert into auth.users (id) values ($1)", [id.OPERATOR]);
    await db.query(
      "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'acc2687', 'fixture operator')",
      [id.OPERATOR],
    );

    for (const attempted of [
      `${PROFILE}('${id.TA}', '${id.WORKER}', null, null, null)`,
      `${OVERVIEW}('${id.TA}', true)`,
      `read_sensitive_reads('${id.TA}', 'care', null, null)`,
    ]) {
      await expect(
        keepAs(db, id)(
          "authenticated",
          {
            sub: "OPERATOR",
            aal: "aal2",
            headers: { "x-asym-tenant": String(id.TA) },
          },
          `select tenant_guard.${attempted} as r`,
        ),
      ).resolves.toMatchObject({ code: "42501", rows: [] });
    }

    await expect(recorded()).resolves.toEqual([]);
  });

  it("each opening of a sealed case is recorded, also the second of a day, and an emergency says so", async () => {
    const caseId = await sealedCase();
    await ok("LEAD", "sealed_care_case", [caseId, null]);
    await ok("LEAD", "sealed_care_case", [caseId, null]);
    await expect(
      call("OUT", "sealed_care_case", [caseId, null]),
    ).resolves.toMatchObject(NOT_FOUND);
    await ok("OUT", "start_sealed_care_emergency", [
      id.WORKER,
      "She called in tears and nobody on the team can be reached.",
    ]);
    await ok("OUT", "sealed_care_case", [caseId, null]);

    await expect(recorded()).resolves.toEqual([
      line("LEAD", caseId, "sealed_care_case"),
      line("LEAD", caseId, "sealed_care_case"),
      line("OUT", caseId, "sealed_care_case_emergency"),
    ]);
  });

  it("the care list shows who opened a worker to member care access only, and no sign of a sealed case to anybody", async () => {
    const caseId = await sealedCase();
    await ok("LEAD", "sealed_care_case", [caseId, null]);
    await ok("LEAD", PROFILE, [id.WORKER, null, null, null]);

    for (const who of ["OUT", "LEAD"] as const) {
      const list = await ok(who, "read_sensitive_reads", ["care", null, null]);
      expect(list).toMatchObject({
        has_more: false,
        reads: [
          {
            user_id: id.LEAD,
            party_id: id.WORKER,
            origin: "member_care_profile",
          },
        ],
      });
      expect(JSON.stringify(list)).not.toMatch(/sealed/u);
      expect(JSON.stringify(list)).not.toContain(String(caseId));
    }

    await expect(
      ok("ADM", "read_sensitive_reads", ["security", null, null]),
    ).resolves.toEqual({ has_more: false, reads: [] });
    await expect(
      call("ADM", "read_sensitive_reads", ["care", null, null]),
    ).resolves.toMatchObject(REFUSED);
    await expect(
      call("LEAD", "read_sensitive_reads", ["security", null, null]),
    ).resolves.toMatchObject(REFUSED);
    await expect(
      ok("UB", "read_sensitive_reads", ["care", null, null]),
    ).resolves.toEqual({ has_more: false, reads: [] });
  });

  it("the filter on one grant still answers security reads, and is refused for care", async () => {
    for (const person of ["LEAD", "ADM"] as const) {
      await expect(
        call(person, "read_sensitive_reads", [
          "care",
          null,
          null,
          randomUUID(),
        ]),
      ).resolves.toMatchObject({ code: "22023" });
    }

    await db.query(
      "insert into private.party_restricted (party_id, tenant_id, legal_name) values ($1, $2, 'Word-legal')",
      [id.WORKER, id.TA],
    );
    await expect(
      ok("ADM", "reveal_worker_identity", [id.TA, id.WORKER, "Visa"]),
    ).resolves.toBeTruthy();
    await expect(
      ok("ADM", "read_sensitive_reads", ["security", null, null, null]),
    ).resolves.toMatchObject({ reads: [{ party_id: id.WORKER }] });
    await expect(
      ok("ADM", "read_sensitive_reads", ["security", null, null, randomUUID()]),
    ).resolves.toEqual({ has_more: false, reads: [] });
  });

  it("only signed-in callers run the readers, and nobody but the guard writes a line", async () => {
    const { rows } = await db.query(
      `select p.oid::regprocedure::text as name, r.role
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        cross join unnest(array['anon', 'authenticated', 'service_role']) r (role)
        where n.nspname in ('public', 'tenant_guard')
          and p.proname in ('${PROFILE}', '${OVERVIEW}', 'record_care_reads')
          and has_function_privilege(r.role, p.oid, 'EXECUTE')
        order by 1`,
    );

    expect(
      readRows(rows).map((row) => `${String(row.role)} ${String(row.name)}`),
    ).toEqual(
      [
        `authenticated ${PROFILE}(uuid,text,timestamp with time zone,uuid)`,
        `authenticated ${OVERVIEW}(boolean)`,
        `authenticated tenant_guard.${PROFILE}(uuid,uuid,text,timestamp with time zone,uuid)`,
        `authenticated tenant_guard.${OVERVIEW}(uuid,boolean)`,
      ].toSorted((a, b) => (a.slice(14) < b.slice(14) ? -1 : 1)),
    );
  });

  it("the previous release still reads the tables and the directory as before", async () => {
    await expect(
      call("LEAD", "sealed_care_cases", [id.WORKER]),
    ).resolves.toMatchObject({ code: null });

    const counted = await keepAs(db, id)(
      "authenticated",
      {
        sub: "LEAD",
        headers: {
          "x-asym-tenant": String(id.TA),
          "x-asym-assignment": String(id.mLEAD),
        },
      },
      `select (select count(*)::int from public.member_care_goals) as goals,
              (select count(*)::int from public.member_care_private_notes) as notes,
              (select count(*)::int from public.member_care_directory_rows('${id.TA}', null, 250)) as workers`,
    );

    expect(counted).toMatchObject({
      code: null,
      rows: [{ goals: 2, notes: 1, workers: 2 }],
    });
  });

  it("both files go back and forward to the same catalog", async () => {
    const before = await catalogOf(db);
    await db.query(sqlOf(READERS_SUFFIX, true));
    await db.query(sqlOf(SEALED_SUFFIX, true));
    await expect(catalogOf(db)).resolves.not.toEqual(before);
    await db.query(sqlOf(SEALED_SUFFIX));
    await db.query(sqlOf(READERS_SUFFIX));
    await expect(catalogOf(db)).resolves.toEqual(before);
  });

  it("but not once a sealed opening is on record, which the older list would show to all of member care", async () => {
    const caseId = await sealedCase();
    await ok("LEAD", "sealed_care_case", [caseId, null]);
    await db.query(sqlOf(READERS_SUFFIX, true));
    await expect(db.query(sqlOf(SEALED_SUFFIX, true))).rejects.toMatchObject({
      code: "55000",
    });
  });
});
