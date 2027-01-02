import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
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
import { z } from "zod";

import {
  DATA_TOOLS_KEYS,
  keysOfLevel,
} from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { asServiceWithin } from "../issue-2547/database-world";
import { dayFromNow } from "../issue-2555/hold-world";
import {
  FILE,
  checkRows,
  MATCHES,
  pressConfirm,
  saved,
  sendFile,
  stage,
  start,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import {
  confirmedImport,
  nextEvent,
  peopleFile,
} from "../issue-2557/job-scenarios";
import { addMember, callAs, realWorld } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { nameSheetRow, rowsOf, uploadWorkbook } from "../issue-2564/harness";
import { ALL_COUNT_KEYS } from "../issue-2598/run-world";
import { migrationBody } from "../issue-2674/harness";
import { pendingDataToolsWrappers } from "../shared/data-tools-commands";
import { giveImportRights } from "./import-rights";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const prepare = ["imports.prepare"] as const;
const read = ["imports.prepare", "imports.view"] as const;
const run = ["imports.run"] as const;
const legal = ["imports.switch"] as const;

const commands = {
  start_data_import: prepare,
  discard_data_import: prepare,
  start_data_import_upload: prepare,
  record_data_import_upload_part: prepare,
  finish_data_import_upload: prepare,
  cancel_data_import_upload: prepare,
  record_data_import_file: prepare,
  request_data_import_file_read: prepare,
  confirm_data_import_file_encoding: prepare,
  read_data_import_header: prepare,
  read_data_import_first_rows: prepare,
  record_data_import_value: prepare,
  record_data_import_columns: prepare,
  set_data_import_column_clear: prepare,
  set_data_import_column_mode: prepare,
  request_data_import_plan: prepare,
  open_data_import_plan: prepare,
  stage_data_import_rows: prepare,
  finish_data_import_plan: prepare,
  register_imports_source_namespace: prepare,
  decide_import_address_holder: prepare,
  decide_import_review_rows: prepare,
  read_import_file_values: prepare,
  read_import_option_values: prepare,
  read_import_people: read,
  read_import_people_restrictions: read,
  read_import_review_rows: read,
  read_import_review_records: read,
  read_import_duplicates: read,
  edit_import_problem_rows: prepare,
  confirm_data_import: run,
  end_data_import: run,
  resume_data_import: run,
  change_remembered_mapping: keysOfLevel("manage"),
  read_remembered_mappings: ["imports.view"],
  rename_data_import: keysOfLevel("manage"),
  read_held_import_rows: keysOfLevel("manage"),
  leave_out_held_import_row: keysOfLevel("manage"),
  bring_in_held_import_row: keysOfLevel("manage"),
  read_held_review_status: keysOfLevel("manage"),
  stop_held_review: keysOfLevel("manage"),
  read_data_import: read,
  read_data_import_file: read,
  read_data_import_plan: read,
  read_data_import_outcomes: read,
  read_data_import_problems: read,
  count_data_import_people: read,
  read_imports_source_namespace: read,
  list_imports_source_namespaces: read,
  read_data_imports: ["imports.view"],
  read_imports_switches: DATA_TOOLS_KEYS,
  place_import_legal_hold: legal,
  release_import_legal_hold: legal,
  list_import_legal_holds: legal,
  prepare_import_reversal: ["imports.reverse"],
  confirm_import_reversal: ["imports.reverse"],
  stop_import_reversal: ["imports.reverse"],
  resume_import_reversal: ["imports.reverse"],
  read_import_reversals: ["imports.view", "imports.prepare", "imports.reverse"],
  read_reversal_items: ["imports.prepare", "imports.reverse"],
} satisfies Record<string, readonly DataToolsKey[]>;

const needed = new Map<string, readonly DataToolsKey[]>(
  Object.entries(commands),
);

const needsEveryRight = new Set([
  "rename_data_import",
  "change_remembered_mapping",
  "read_held_import_rows",
  "leave_out_held_import_row",
  "bring_in_held_import_row",
  "read_held_review_status",
  "stop_held_review",
]);

const jobs = [
  {
    subject: "import_file",
    name: "read_import_file_job",
    need: "imports.prepare",
  },
  {
    subject: "import_plan",
    name: "read_import_plan_job",
    need: "imports.prepare",
  },
  { subject: "import", name: "read_import_job", need: "imports.run" },
] as const;

const holders: { name: string; rights: readonly DataToolsKey[] }[] = [
  ...DATA_TOOLS_KEYS.map((key) => ({ name: key, rights: [key] })),
  { name: "View", rights: keysOfLevel("view") },
  { name: "Manage", rights: keysOfLevel("manage") },
  { name: "Admin", rights: keysOfLevel("admin") },
  { name: "imports.commit only", rights: [] },
];

const MARKED_FILE = [
  "FirstRowFern",
  "First name,Last name,Email,HeadingFern",
  "SampleFern,Reyes,cellfern@example.org,38",
  "Ben,Okoro,ben@example.org,41",
].join("\n");

const NO_COUNTS = Object.fromEntries(ALL_COUNT_KEYS.map((key) => [key, 0]));

const MARKS =
  /people of may\.(?:csv|xlsx)|SheetFern|FirstRowFern|HeadingFern|SampleFern|cellfern/iu;

const delegatedNames = new Set([
  "decide_import_address_holder",
  "read_held_import_rows",
  "leave_out_held_import_row",
  "bring_in_held_import_row",
  "read_held_review_status",
  "stop_held_review",
  "read_import_option_values",
  "read_import_people",
  "read_import_people_restrictions",
  "read_import_file_values",
  "read_import_review_rows",
  "read_import_review_records",
  "read_import_duplicates",
  "edit_import_problem_rows",
  "decide_import_review_rows",
  "prepare_import_reversal",
  "confirm_import_reversal",
  "stop_import_reversal",
  "resume_import_reversal",
  "read_import_reversals",
  "read_reversal_items",
]);

const directInput = (
  tenant: string,
  id: string,
  revision: number,
  upload: string,
) =>
  new Map(
    Object.entries({
      p_tenant_id: tenant,
      p_target: "people_import",
      p_state: "on",
      p_on: true,
      p_gates: "[]",
      p_needs_reversal: false,
      p_gate_id: "rehearsal",
      p_evidence_reference: "fixture",
      p_import_id: id,
      p_upload_id: upload,
      p_expected_revision: revision,
      p_operation_id: randomUUID(),
      p_plan_revision: 1,
      p_header_row: 2,
      p_read_revision: 1,
      p_may_wait: true,
      p_left_out_fields: "[]",
      p_omitted_rows: "[]",
      p_after_row: 0,
      p_limit: 20,
      p_page: 1,
      p_page_size: 10,
      p_needs_attention: false,
      p_outcome: "added",
      p_kind: "people_import",
      p_file_name: "other.csv",
      p_file_type: "csv",
      p_file_bytes: 120,
      p_profile_id: "staff-import",
      p_profile_version: "1",
      p_columns: JSON.stringify(MATCHES),
      p_confirmed: true,
      p_separator: null,
      p_text_encoding: null,
      p_expected_name_version: 0,
      p_name: "Spring letter",
      p_wish: "cancel",
      p_source_system: "sitestacker",
      p_installation: "Main-01",
      p_mode: "live",
      p_review_on: dayFromNow(90),
      p_reason: "litigation",
      p_scope: "import",
      p_hold_id: randomUUID(),
      p_namespace_id: randomUUID(),
    }),
  );

const otherWays = new Map<string, readonly Record<string, Json>[]>([
  [
    "record_data_import_columns",
    [
      {
        p_columns: JSON.stringify({ choices: true, columns: MATCHES }),
        p_confirmed: false,
      },
      {
        p_columns: JSON.stringify({ fileChoice: true }),
        p_confirmed: false,
        p_header_row: 3,
      },
    ],
  ],
]);

const platformCommands = [
  "change_imports_sweep",
  "change_imports_switch",
  "imports_sweep_settings",
  "imports_switches",
  "record_global_imports_gate_evidence",
  "record_imports_gate_evidence",
  "set_import_reversal_everywhere",
];

const otherReaders = ["admin_workflow_run_summaries"];

const directlyCallable = async (db: Client) => {
  const { rows } = await db.query(`
    select p.proname as name,coalesce(p.proargnames[:p.pronargs],'{}') as args from pg_proc p
     where p.pronamespace='public'::regnamespace
       and (p.proname like '%import%' or exists (
         select from pg_proc g
          where (g.oid=p.oid or (g.pronamespace='tenant_guard'::regnamespace and g.proname=p.proname))
            and g.prosrc ~ 'imports_migration_|private\\.import_'))
       and has_function_privilege('authenticated',p.oid,'execute')
       and p.proname not in ('commit_import','confirm_import_addresses','issue_import_upload','read_active_import',
           'read_import_batch','resume_import','reverse_import','start_import_dry_run','import_bank_statement')`);

  return z
    .array(z.object({ name: z.string(), args: z.array(z.string()) }))
    .parse(rows);
};

const catalog = async (db: Client) => {
  const { rows } = await db.query(`
    select p.proname as name, p.proargnames as args,
           has_function_privilege('authenticated',p.oid,'execute') as member,
           has_function_privilege('anon',p.oid,'execute') as anon,
           has_function_privilege('service_role',p.oid,'execute') as worker
      from pg_proc p join pg_proc g on g.proname = p.proname
     where p.pronamespace = 'public'::regnamespace and g.pronamespace = 'tenant_guard'::regnamespace
       and (p.proname like '%import%' or p.proname like '%remembered_mapping%'
            or p.proname in ('read_held_review_status','stop_held_review','read_reversal_items'))
       and (p.proargnames && array['p_tenant_id','p_membership_id','p_actor_user_id']::text[] or g.prosrc like '%imports.%')
       and p.proname not in ('commit_import','confirm_import_addresses','issue_import_upload','read_active_import',
           'read_import_batch','resume_import','reverse_import','start_import_dry_run','create_imported_person',
           'write_imported_person','import_bank_statement')
  `);

  return z
    .array(
      z.object({
        name: z.string(),
        args: z.array(z.string()),
        member: z.boolean(),
        anon: z.boolean(),
        worker: z.boolean(),
      }),
    )
    .parse(rows);
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies the import rights database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-2543 import rights by assignment", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  beforeEach(async () => {
    await db.query("begin");
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(() => db.end());

  const sweep = async (
    member: Parameters<typeof callAs>[1],
    input: ReadonlyMap<string, Json>,
    digest: string,
  ) => {
    const installed = await directlyCallable(db);

    expect(installed.map((entry) => entry.name).sort()).toEqual(
      [
        ...platformCommands,
        ...otherReaders,
        ...Object.keys(commands).filter(
          (name) =>
            !pendingDataToolsWrappers.has(`public.${name}`) &&
            !delegatedNames.has(name),
        ),
      ].sort(),
    );

    const answered = new Map<string, string[]>();

    for (const { name, args } of installed) {
      const ways = [{}, ...(otherWays.get(name) ?? [])];

      for (const [place, way] of ways.entries()) {
        const given = new Map([...input, ...Object.entries(way)]);
        const label = place === 0 ? name : `${name} ${place}`;

        const values = Object.fromEntries(
          args.map((key) => [key, given.get(key) ?? null]),
        );

        const outcomes: string[] = [];
        await db.query("savepoint before_call");

        for (const attempt of ["first", "replay"]) {
          const answer = await callAs(db, member, name, values, "public");
          const tried = `${label} ${attempt}`;

          expect.soft(JSON.stringify(answer), tried).not.toMatch(MARKS);
          expect.soft(JSON.stringify(answer), tried).not.toContain(digest);
          expect.soft(answer, tried).not.toMatchObject({ code: "42883" });
          outcomes.push(
            "code" in answer
              ? (answer.code ?? "")
              : (z.object({ outcome: z.string() }).safeParse(answer.data).data
                  ?.outcome ?? ""),
          );
        }

        answered.set(label, outcomes);
        await db.query("rollback to savepoint before_call");
        await db.query("release savepoint before_call");
      }
    }

    return answered;
  };

  it("covers every Data Tools member and delegated command exactly once", async () => {
    const installed = await catalog(db);
    expect(installed.map((c) => c.name).sort()).toEqual(
      Object.keys(commands).sort(),
    );

    for (const { name, args, ...grants } of installed) {
      const delegated = args.includes("p_membership_id");
      expect(grants, name).toEqual({
        member: !delegated && !pendingDataToolsWrappers.has(`public.${name}`),
        anon: false,
        worker: delegated,
      });
    }
  });

  it.each(holders)("checks every command for $name", async ({ rights }) => {
    const world = await realWorld(db);
    const member = await addMember(db, world.A, { admin: rights.length === 0 });
    await giveImportRights(db, member.user, member.tenant, rights);

    await turnOn(world);
    const prepared = stage(world);
    saved(
      await prepared.commands.confirmColumns(prepared.caller(), {
        ...target(await toColumns(prepared)),
        columns: MATCHES,
        source: { name: "North list" },
        rememberSource: true,
      }),
    );

    const { rows } = await db.query(
      "select id from public.imports_migration_remembered_mappings where tenant_id=$1",
      [world.A],
    );

    const mapping = z.object({ id: z.guid() }).parse(rows[0]);

    const input = new Map(
      Object.entries({
        p_tenant_id: world.A,
        p_actor_user_id: member.user,
        p_membership_id: member.assignment ?? null,
        p_operation_id: randomUUID(),
        p_import_id: randomUUID(),
        p_import_ids: [randomUUID()],
        p_wish: "cancel",
        p_left_out_fields: "[]",
        p_kind: "people_import",
        p_page: 1,
        p_page_size: 10,
        p_needs_attention: false,
        p_source_system: "sitestacker",
        p_installation: "Main-01",
        p_mode: "live",
        "set_data_import_column_clear.p_action": "take_back",
        "set_data_import_column_mode.p_mode": "ignore",
        p_review_on: dayFromNow(90),
        p_reason: "litigation",
        p_scope: "import",
        p_hold_id: randomUUID(),
        p_expected_revision: 1,
        p_mapping_id: mapping.id,
        p_expected_sequence: 0,
        p_expected_version: 1,
        p_activity: "renamed",
        p_search: "",
        p_expected_name_version: 0,
        p_name: "Spring letter",
        p_reversal_id: randomUUID(),
        p_expected_import_revision: 1,
        p_counts: JSON.stringify(NO_COUNTS),
        "read_reversal_items.p_version": 1,
        "read_reversal_items.p_limit": 20,
        "read_import_people_restrictions.p_people": [randomUUID()],
        "read_import_people_restrictions.p_row_numbers": [2],
        "read_import_people_restrictions.p_left_out_fields": ["no_contact"],
      }),
    );

    const holds = (key: DataToolsKey) => rights.includes(key);

    for (const { name, args } of await catalog(db)) {
      const values = Object.fromEntries(
        args.map((key) => [
          key,
          input.get(`${name}.${key}`) ?? input.get(key) ?? null,
        ]),
      );

      const answer = args.includes("p_membership_id")
        ? await asServiceWithin(db, name, values)
        : await callAs(db, member, name, values);

      const keys = needed.get(name) ?? [];

      const allowed = needsEveryRight.has(name)
        ? keys.every(holds)
        : keys.some(holds);

      const status = "code" in answer ? answer.code : "answered";

      const expected =
        allowed || name === "read_import_file_values" ? "answered" : "42501";

      expect.soft(status, name).toBe(expected);
    }
  });

  it.each([
    ...DATA_TOOLS_KEYS.map((key) => ({ name: key, rights: [key] })),
    { name: "three separate keys", rights: keysOfLevel("manage") },
    { name: "no keys", rights: [] },
  ])(
    "never answers $name directly with file values, even on replay",
    async ({ rights }) => {
      const world = await realWorld(db);
      const member = world.staffOf(world.A);

      await turnOn(world);
      const s = stage(world);

      const workbook = await uploadWorkbook(s, {
        sheets: [
          {
            name: "SheetFern",
            rows: rowsOf(MARKED_FILE.split("\n").map((row) => row.split(","))),
          },
        ],
      });

      const mapped = saved(await nameSheetRow(s, workbook, 1, 2));

      const columns = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      const { id, revision, file } = await checkRows(s, target(columns));

      const { rows: shown } = await db.query(
        "select header_reads,file_sha256 from public.imports_migration_uploads where tenant_id=$1 and id=$2",
        [world.A, file?.id],
      );

      const [{ file_sha256: digest }] = z
        .tuple([z.object({ file_sha256: z.string().length(64) })])
        .parse(shown);

      for (const mark of [
        "FirstRowFern",
        "HeadingFern",
        "SampleFern",
        "cellfern",
      ]) {
        expect(JSON.stringify(shown)).toContain(mark);
      }

      await giveImportRights(db, member.user, world.A, rights);

      const answered = await sweep(
        member,
        directInput(world.A, id, revision, file?.id ?? ""),
        digest,
      );

      const holds = (key: DataToolsKey) => rights.some((held) => held === key);
      const both = ["recorded", "existing"];

      expect({
        confirm: answered.get("confirm_data_import"),
        columns: answered.get("record_data_import_columns"),
        choices: answered.get("record_data_import_columns 1"),
        fileChoice: answered.get("record_data_import_columns 2"),
        rename: answered.get("rename_data_import"),
      }).toEqual({
        confirm: holds("imports.run") ? both : ["42501", "42501"],
        columns: holds("imports.prepare") ? both : ["42501", "42501"],
        choices: holds("imports.prepare") ? both : ["42501", "42501"],
        fileChoice: holds("imports.prepare") ? both : ["42501", "42501"],
        rename: keysOfLevel("manage").every(holds) ? both : ["42501", "42501"],
      });
    },
  );

  it.each([
    ...DATA_TOOLS_KEYS.map((key) => ({ name: key, rights: [key] })),
    { name: "three separate keys", rights: keysOfLevel("manage") },
    { name: "no keys", rights: [] },
  ])(
    "never answers $name with file values of a stopped import, even on replay",
    async ({ rights }) => {
      const world = await realWorld(db);
      const member = world.staffOf(world.A);

      await turnOn(world);

      const s = await confirmedImport(
        world,
        peopleFile(102, MARKED_FILE.split("\n").slice(0, 3).join("\n")),
      );

      await s.start();
      await s.run(nextEvent(s));

      const stopped = await s.commands.end(s.caller(), {
        operationId: randomUUID(),
        importId: s.id,
        wish: "stop",
      });

      if (stopped.outcome !== "refused" && stopped.job !== undefined) {
        await sendJob(stopped.job, s.box.dispatcher);
      }

      await s.drain();

      const { rows } = await db.query(
        "select revision, file_id, status, file_sha256 from public.imports_migration_imports where tenant_id=$1 and id=$2",
        [world.A, s.id],
      );

      const [{ revision, file_id: fileId, status, file_sha256: digest }] = z
        .tuple([
          z.object({
            revision: z.int(),
            file_id: z.string(),
            status: z.string(),
            file_sha256: z.string().length(64),
          }),
        ])
        .parse(rows);

      expect(status).toBe("needs_attention");
      await giveImportRights(db, member.user, world.A, rights);

      const answered = await sweep(
        member,
        directInput(world.A, s.id, revision, fileId),
        digest,
      );

      expect(answered.get("resume_data_import")).toEqual(
        rights.some((held) => held === "imports.run")
          ? ["recorded", "existing"]
          : ["42501", "42501"],
      );
    },
  );

  it("gives file values only to the server for the current upload and live preparer", async () => {
    const world = await realWorld(db);

    await turnOn(world);
    const s = stage(world);
    const { id, file } = await toReview(s, MARKED_FILE);
    const other = await toReview(stage(world));
    const member = world.staffOf(world.A);
    const outside = world.staffOf(world.B);

    const wanted = {
      p_actor_user_id: member.user,
      p_membership_id: member.assignment ?? null,
      p_import_id: id,
      p_upload_id: file?.id ?? null,
      p_part: "file",
      p_read_revision: null,
      p_header_row: null,
    };

    const obtain = async (changes: Partial<typeof wanted> = {}) => {
      await db.query("select set_config('app.current_tenant_id', '', true)");

      return await asServiceWithin(db, "read_import_file_values", {
        ...wanted,
        ...changes,
      });
    };

    const missing = { data: { outcome: "not_found" } };

    await expect(
      callAs(db, member, "read_import_file_values", wanted),
    ).resolves.toMatchObject({ code: "42501" });

    const shown = await obtain();

    for (const mark of ["people of may.csv", "HeadingFern", "SampleFern"]) {
      expect(JSON.stringify(shown)).toContain(mark);
    }

    await expect(obtain({ p_membership_id: randomUUID() })).resolves.toEqual(
      missing,
    );
    await expect(obtain({ p_actor_user_id: outside.user })).resolves.toEqual(
      missing,
    );
    await expect(
      obtain({
        p_membership_id: outside.assignment ?? null,
        p_actor_user_id: outside.user,
      }),
    ).resolves.toEqual(missing);
    await expect(obtain({ p_import_id: other.id })).resolves.toEqual(missing);
    await expect(obtain({ p_import_id: randomUUID() })).resolves.toEqual(
      missing,
    );
    const runner = ["imports.view", "imports.run"] as const;

    await giveImportRights(db, member.user, world.A, runner);
    await expect(obtain()).resolves.toEqual(missing);

    const compared = z
      .object({
        data: z.object({
          file: z.object({
            file_sha256: z.string().length(64),
            samples: z.null(),
            sheets: z.null(),
          }),
          plan_digest: z.string(),
        }),
      })
      .parse(await obtain({ p_part: "check" }));

    expect(compared.data.plan_digest).toBe(compared.data.file.file_sha256);
    expect(JSON.stringify(compared)).not.toMatch(MARKS);
    await giveImportRights(db, member.user, world.A, ["imports.view"]);
    await expect(obtain({ p_part: "check" })).resolves.toEqual(missing);
    await giveImportRights(db, member.user, world.A, prepare);
    await expect(obtain({ p_part: "check" })).resolves.toMatchObject(compared);

    await giveImportRights(db, member.user, world.A, runner);
    expect((await pressConfirm(s, id)).outcome).toBe("recorded");
    await expect(obtain({ p_part: "check" })).resolves.toEqual(missing);
    await giveImportRights(db, member.user, world.A, ["imports.view"]);
    await expect(obtain({ p_part: "check" })).resolves.toEqual(missing);
    await giveImportRights(db, member.user, world.A, prepare);
    await expect(obtain({ p_part: "check" })).resolves.toMatchObject(compared);

    await world.endAssignment(world.A);
    await expect(obtain()).resolves.toEqual(missing);
  });

  it("does not borrow another ministry's grant, guess between assignments or keep a revoked one", async () => {
    const world = await realWorld(db);
    const member = world.staffOf(world.A);

    const ask = (tenant: string, assignment?: string) =>
      callAs(
        db,
        { tenant, user: member.user, assignment },
        "read_data_import",
        { p_tenant_id: tenant, p_import_id: randomUUID() },
      );

    await db.query(
      `insert into authz.memberships (tenant_id,user_id,role,staff_role) values ($1,$2,'staff','hr'),($3,$2,'staff','hr')`,
      [world.B, member.user, world.A],
    );
    await expect(ask(world.B)).resolves.toMatchObject({ code: "42501" });
    await expect(ask(world.A)).resolves.toMatchObject({ code: "42501" });
    await expect(ask(world.A, member.assignment)).resolves.toMatchObject({
      data: { outcome: "not_found" },
    });
    await db.query(
      "update authz.memberships set is_active=false, revoked_at=now() where id=$1",
      [member.assignment],
    );
    await expect(ask(world.A, member.assignment)).resolves.toMatchObject({
      code: "42501",
    });
  });

  it("names the acting assignment on both append-only facts", async () => {
    const world = await realWorld(db);
    const member = world.staffOf(world.A);
    const id = randomUUID();
    await expect(
      callAs(db, member, "place_import_legal_hold", {
        p_tenant_id: world.A,
        p_operation_id: id,
        p_reason: "litigation",
        p_scope: "ministry",
        p_import_id: null,
        p_review_on: dayFromNow(90),
      }),
    ).resolves.toHaveProperty("data");
    await expect(
      callAs(db, member, "release_import_legal_hold", {
        p_tenant_id: world.A,
        p_operation_id: randomUUID(),
        p_hold_id: id,
        p_reason: "matter_ended",
      }),
    ).resolves.toHaveProperty("data");

    const { rows } = await db.query(
      `select placed_by, placed_assignment_id, placed_at is not null as placed,
              released_by, released_assignment_id, released_at is not null as released
      from public.imports_migration_legal_holds h join public.imports_migration_legal_hold_releases r on r.hold_id=h.id where h.id=$1`,
      [id],
    );

    expect(rows).toEqual([
      {
        placed_by: member.user,
        placed_assignment_id: member.assignment,
        placed: true,
        released_by: member.user,
        released_assignment_id: member.assignment,
        released: true,
      },
    ]);
    await expect(
      db.query(
        migrationBody(
          "supabase/migrations/rollback_20270357366710_al2543_import_rights.sql",
        ),
      ),
    ).rejects.toThrow("A Legal hold records a member assignment");
  });

  async function request(world: RealWorld, subject: string) {
    const s = stage(world);

    if (subject === "import_file") {
      await sendFile(s, target(await start(s)), FILE);
    } else if (subject === "import_plan") {
      const mapped = await toColumns(s);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      await startCheck(s, target(confirmed));
    } else {
      await confirmedImport(world);
    }

    return z
      .string()
      .parse(
        (await world.work.requests()).find(
          (row) => row.subject_type === subject,
        )?.id,
      );
  }

  it.each(jobs)(
    "rechecks the acting assignment in $name",
    async ({ name, need, subject }) => {
      const world = await realWorld(db);
      await turnOn(world);
      const member = world.staffOf(world.A);
      const id = await request(world, subject);

      for (const { name: label, rights } of holders) {
        await db.query("savepoint attempt");
        await db.query(
          "update authz.memberships set is_tenant_admin = $2 where id = $1",
          [member.assignment, rights.length === 0],
        );
        await giveImportRights(db, member.user, world.A, rights);
        await expect(
          world.work.rpc(name, { p_dispatch_request_id: id }),
          label,
        ).resolves.toMatchObject({
          data: { outcome: rights.includes(need) ? "found" : "authority_lost" },
        });
        await db.query("rollback to savepoint attempt");
      }
    },
  );

  it("records a row download only for a person with Prepare", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const { id } = await confirmedImport(world);
    const member = world.staffOf(world.A);

    for (const { name: label, rights } of holders) {
      await db.query("savepoint attempt");
      await db.query(
        "update authz.memberships set is_tenant_admin = $2 where id = $1",
        [member.assignment, rights.length === 0],
      );
      await giveImportRights(db, member.user, world.A, rights);

      const answer = await world.work.rpc("record_export_audit", {
        p_membership_id: member.assignment ?? null,
        p_actor_user_id: member.user,
        p_action: "import_rows_downloaded",
        p_resource_type: "import",
        p_resource_id: id,
        p_details: { planRevision: 1, rowCount: 2, heldCount: 0 },
        p_ip_address: null,
        p_user_agent: null,
      });

      expect
        .soft("code" in answer ? answer.code : "recorded", label)
        .toBe(rights.includes("imports.prepare") ? "recorded" : "42501");
      await db.query("rollback to savepoint attempt");
    }
  });

  it("opens a finished import, its rows and its results for a person with View only", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = await confirmedImport(world);
    await s.start();
    await s.drain();

    s.take("imports.prepare");
    s.take("imports.run");
    await giveImportRights(db, world.staffOf(world.A).user, world.A, [
      "imports.view",
    ]);

    const rows = { importId: s.id, planRevision: 1, group: "new" };
    const results = { importId: s.id, outcome: "added" };

    const answers = [
      await s.view(),
      await s.queries.readRows(s.caller(), rows),
      await s.queries.readOutcomes(s.caller(), results),
    ];

    for (const answer of answers) {
      expect.soft(answer).not.toMatchObject({ outcome: "refused" });
    }

    await giveImportRights(db, world.staffOf(world.A).user, world.A, []);

    for (const refused of [
      await s.queries.readRows(s.caller(), rows),
      await s.queries.readOutcomes(s.caller(), results),
    ]) {
      expect
        .soft(refused)
        .toMatchObject({ outcome: "refused", code: "access_refused" });
    }
  });

  it("stops between chunks when only the database loses Run", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = await confirmedImport(world, peopleFile(101), 1);

    await s.start();
    await s.run(nextEvent(s));

    await giveImportRights(db, world.staffOf(world.A).user, world.A, [
      "imports.prepare",
    ]);
    await s.drain();

    expect(s.asked).toHaveLength(100);
    await expect(s.view()).resolves.toMatchObject({
      status: { code: "needs_attention" },
      outcomes: { written: 100 },
    });
  });
});
