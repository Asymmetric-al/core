import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { JsonObject } from "@asym/database/types";
import * as pg from "pg";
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

import { giveImportRights } from "../issue-2543/import-rights";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { asServiceWithin, LEDGER } from "../issue-2547/database-world";
import { drain } from "../issue-2547/harness";
import type { Answer } from "../issue-2547/harness";
import type { Arguments } from "../issue-2552/harness";
import {
  readImport,
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import {
  addMember,
  agePlan,
  assignmentOf,
  callAs,
  committedRows,
  FOLLOWED_IMPORT,
  inOrder,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { Member, RealWorld, Step } from "../issue-2557/real-world";
import { fileOf, knownPeople } from "../issue-2561/people";
import type { KindName } from "../issue-2561/people";
import { callerAfter, describeConfirm } from "./confirm-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const IMPORTS = "public.imports_migration_imports";
const DECISIONS = "public.imports_migration_plan_decisions";

const CHANGED = { data: { outcome: "changed_elsewhere" } };
const RECORDED = { data: { outcome: "recorded" } };
const OUT_OF_DATE = { data: { outcome: "check_out_of_date" } };

const VIEW_AND_RUN = ["imports.view", "imports.run"] as const;

const WITHHELD = {
  acting_profile_id: null,
  checking_profile_id: null,
  file_bytes: null,
  file_id: null,
  file_name: null,
  file_type: null,
  mapping_version: null,
};

const REPLIED = [...FOLLOWED_IMPORT, ...Object.keys(WITHHELD)].sort();

const importIn = (answer: Answer) =>
  z
    .object({ data: z.object({ import: z.record(z.string(), z.json()) }) })
    .parse(answer).data.import;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2571: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2571 Confirm on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const first = new pg.Client({ connectionString: ADMIN_URL });
  const second = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  const counted: Record<string, number>[] = [];

  const makeWorld = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);

    return world;
  };

  beforeAll(async () => {
    await Promise.all([db.connect(), first.connect(), second.connect()]);
  });

  beforeEach(async () => {
    counted.push(await committedRows(db));
  });

  afterEach(async () => {
    await Promise.all(
      [db, first, second].map(async (client) => await client.query("rollback")),
    );

    for (const world of worlds.splice(0)) {
      await removeWorld(db, world);
    }

    const left = await committedRows(db);

    if (!isDeepStrictEqual(left, counted.at(-1))) {
      throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
    }
  });

  afterAll(async () => {
    await Promise.all([db.end(), first.end(), second.end()]);
  });

  describeConfirm("the shared scenarios", makeWorld, async (world) => {
    await giveImportRights(db, world.assignmentOf(world.A).userId, world.A, [
      "imports.view",
      "imports.run",
    ]);
  });

  const reviewed = async (kinds: readonly KindName[]) => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    knownPeople(s);
    const { id, revision } = await toReview(s, fileOf(kinds), 1);

    return { world, s, id, revision, member: world.staffOf(world.A) };
  };

  it("View and Run without Prepare receives only check facts", async () => {
    const { world, id, member } = await reviewed(["Fresh"]);
    await giveImportRights(db, member.user, world.A, [
      "imports.view",
      "imports.run",
    ]);
    const who = { staffOf: world.A };
    const targetImport = { p_tenant_id: world.A, p_import_id: id };
    const summary = await world.backend(who, "read_data_import", targetImport);

    const file = await world.backend(
      who,
      "read_data_import_file",
      targetImport,
    );

    const plan = await world.backend(who, "read_data_import_plan", {
      ...targetImport,
      p_plan_revision: 1,
    });

    for (const detail of [summary, file, plan]) {
      expect(detail).toMatchObject({ data: { outcome: "found" } });
      expect(JSON.stringify(detail)).not.toMatch(
        /people of may|Shoe size|First name|Reyes|Fresh2x|file.example.org|"header"|"examples"/,
      );
    }
  });

  const askAs = async (member: Member, name: string, args: Arguments) => {
    await db.query("begin");

    const answer = await callAs(db, member, name, {
      p_tenant_id: member.tenant,
      ...args,
    });

    await db.query("commit");

    return answer;
  };

  const addRunner = async (
    tenant: string,
    rights: Parameters<typeof giveImportRights>[3] = VIEW_AND_RUN,
  ) => {
    const member = await addMember(db, tenant);
    await giveImportRights(db, member.user, tenant, rights);

    return member;
  };

  it("answers Confirm and End without Prepare with the fields of a follower only", async () => {
    const { world, id, member, revision } = await reviewed(["Fresh"]);
    await giveImportRights(db, member.user, world.A, VIEW_AND_RUN);
    const colleague = await addRunner(world.A);
    const runOnly = await addRunner(world.A, ["imports.run"]);
    const manager = await addMember(db, world.A, { admin: true });
    const personId = world.personOf(world.A);
    const anyText: unknown = expect.any(String);

    const press = (operationId: string = randomUUID()) => ({
      p_operation_id: operationId,
      p_import_id: id,
      p_plan_revision: 1,
      p_expected_revision: revision,
      p_may_wait: true,
      p_left_out_fields: [],
    });

    const pressed = press();

    for (const [who, args, outcome] of [
      [member, pressed, "recorded"],
      [member, pressed, "existing"],
      [colleague, press(), "existing"],
      [runOnly, press(), "existing"],
    ] as const) {
      const answer = await askAs(who, "confirm_data_import", args);
      expect(answer).toMatchObject({
        data: { outcome, request_id: anyText },
      });
      expect.soft(Object.keys(importIn(answer)).sort()).toEqual(REPLIED);
      expect.soft(importIn(answer)).toMatchObject({
        ...WITHHELD,
        acting_profile_id: personId,
      });
    }

    const full = importIn(await askAs(manager, "confirm_data_import", press()));
    expect(full).toMatchObject({
      confirmed_by: member.user,
      created_by: member.user,
      file_name: "people of may.csv",
    });

    await db.query(
      `update ${LEDGER} set status = 'dispatched' where subject_id = $1 and subject_type = 'import'`,
      [id],
    );
    const sent = await askAs(colleague, "confirm_data_import", press());
    expect(sent).toMatchObject({
      data: { outcome: "existing", request_id: null },
    });
    expect.soft(importIn(sent)).toMatchObject(WITHHELD);

    const end = {
      p_operation_id: randomUUID(),
      p_import_id: id,
      p_wish: "stop",
    };

    for (const [who, args, outcome] of [
      [runOnly, end, "recorded"],
      [runOnly, end, "existing"],
      [colleague, { ...end, p_operation_id: randomUUID() }, "existing"],
    ] as const) {
      const answer = await askAs(who, "end_data_import", args);
      expect(answer).toMatchObject({ data: { outcome } });
      expect.soft(Object.keys(importIn(answer)).sort()).toEqual(REPLIED);
      expect.soft(importIn(answer)).toMatchObject(WITHHELD);
    }
  });

  it("gives the facts of the check to View and Run only while a plan waits for Confirm", async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    knownPeople(s);
    const runner = await addRunner(world.A);
    const mapped = await toColumns(s, fileOf(["Fresh"]), 1);

    const facts = async (id: string) => {
      const wanted = { p_import_id: id };
      const summary = await askAs(runner, "read_data_import", wanted);
      const file = await askAs(runner, "read_data_import_file", wanted);

      return z
        .object({
          mapping: z.json(),
          import: z.record(z.string(), z.json()),
          file: z.record(z.string(), z.json()),
        })
        .transform(({ import: record, ...rest }) => ({
          ...rest,
          keys: Object.keys(record).sort(),
        }))
        .parse({
          ...z.object({ data: z.looseObject({}) }).parse(summary).data,
          file: z.object({ data: z.object({ file: z.json() }) }).parse(file)
            .data.file,
        });
    };

    const anyText: unknown = expect.any(String);
    const anyNumber: unknown = expect.any(Number);

    const closed = {
      mapping: null,
      keys: FOLLOWED_IMPORT,
      file: { state: "clean", row_count: anyNumber },
    };

    expect.soft(await facts(mapped.id)).toEqual(closed);

    const { id, revision } = await toReview(s, fileOf(["Fresh"]), 1);
    const open = await facts(id);

    expect(open.keys).toEqual(
      [...FOLLOWED_IMPORT, "file_id", "file_type", "mapping_version"].sort(),
    );
    expect(open.file).toMatchObject({
      state: "clean",
      file_sha256: anyText,
      samples: null,
      sheets: null,
    });
    expect(
      z
        .strictObject({
          confirmed: z.literal(true),
          columns: z
            .array(z.strictObject({ field: z.string().nullable() }))
            .min(1),
        })
        .safeParse(open.mapping).success,
    ).toBe(true);

    await expect(
      askAs(runner, "confirm_data_import", {
        p_operation_id: randomUUID(),
        p_import_id: id,
        p_plan_revision: 1,
        p_expected_revision: revision,
        p_may_wait: true,
        p_left_out_fields: [],
      }),
    ).resolves.toMatchObject(RECORDED);
    expect.soft(await facts(id)).toEqual(closed);
  });

  it("says that the plan changed when a colleague checks again between two reads", async () => {
    const { world, s, id, member, revision } = await reviewed(["Fresh"]);
    const manager = await addMember(db, world.A, { admin: true });
    s.take("imports.prepare");
    await giveImportRights(db, member.user, world.A, VIEW_AND_RUN);

    const checkAgain = async () => {
      await expect(
        askAs(manager, "request_data_import_plan", {
          p_operation_id: randomUUID(),
          p_import_id: id,
          p_expected_revision: revision,
        }),
      ).resolves.toMatchObject(RECORDED);
    };

    await expect(
      s.commands.confirm(callerAfter(s, "read_data_import_file", checkAgain), {
        operationId: randomUUID(),
        importId: id,
        planRevision: 1,
        expectedRevision: revision,
      }),
    ).resolves.toEqual({ outcome: "refused", code: "changed_elsewhere" });
  });

  it("lists the fields left out at Confirm to the person who agreed to them, and to nobody else without Prepare", async () => {
    const { world, id, member, revision } = await reviewed(["Fresh"]);
    await giveImportRights(db, member.user, world.A, VIEW_AND_RUN);
    const colleague = await addRunner(world.A);
    const agreed = { field_key: "email", reason_code: "confirmer_cannot_edit" };

    await expect(
      askAs(member, "confirm_data_import", {
        p_operation_id: randomUUID(),
        p_import_id: id,
        p_plan_revision: 1,
        p_expected_revision: revision,
        p_may_wait: true,
        p_left_out_fields: ["email"],
      }),
    ).resolves.toMatchObject(RECORDED);
    await db.query(
      `insert into public.imports_migration_left_out_fields
         (tenant_id, environment, import_id, field_key, reason_code, first_row, retention_class)
       values ($1, 'preview', $2, 'last_name', 'right_ended', 2, 'run_evidence')`,
      [world.A, id],
    );

    const listed = async (who: Member) =>
      z
        .object({
          data: z.object({
            left_out_fields: z.array(z.record(z.string(), z.json())),
          }),
        })
        .parse(await askAs(who, "read_data_import", { p_import_id: id })).data
        .left_out_fields;

    expect.soft(await listed(member)).toEqual([{ ...agreed, first_row: null }]);
    await expect(listed(colleague)).resolves.toEqual([]);

    for (const [who, rights] of [
      [member, ["imports.view"]],
      [colleague, ["imports.view"]],
    ] as const) {
      await giveImportRights(db, who.user, world.A, rights);
      await expect(listed(who)).resolves.toEqual([]);
    }

    await giveImportRights(db, colleague.user, world.A, ["imports.prepare"]);
    await expect(listed(colleague)).resolves.toMatchObject([
      agreed,
      { field_key: "last_name", reason_code: "right_ended", first_row: 2 },
    ]);
  });

  const confirm =
    (member: Member, id: string, revision: number, plan = 1): Step =>
    async (client) =>
      await callAs(client, member, "confirm_data_import", {
        p_tenant_id: member.tenant,
        p_operation_id: randomUUID(),
        p_import_id: id,
        p_plan_revision: plan,
        p_expected_revision: revision,
        p_may_wait: true,
        p_left_out_fields: [],
      });

  const check =
    (member: Member, id: string, revision: number): Step =>
    async (client) =>
      await callAs(client, member, "request_data_import_plan", {
        p_tenant_id: member.tenant,
        p_operation_id: randomUUID(),
        p_import_id: id,
        p_expected_revision: revision,
      });

  const decide = (member: Member, id: string, changes: JsonObject): Step => {
    const { assignmentId, userId } = assignmentOf(member);

    return async (client) =>
      await asServiceWithin(client, "decide_import_review_rows", {
        p_membership_id: assignmentId,
        p_actor_user_id: userId,
        p_operation_id: randomUUID(),
        p_import_id: id,
        p_plan_revision: 1,
        p_choice: "leave_out",
        p_reason_code: "shared_mailbox",
        p_rows: [2],
        p_seen_decision: null,
        p_skip_changed: false,
        ...changes,
      });
  };

  const race = async (one: Step, other: Step) =>
    await inOrder({ first, second, watcher: db }, one, other);

  const runsOf = async (id: string) => {
    const { rows } = await db.query(
      `select context ->> 'planRevision' as plan from ${LEDGER} where subject_id = $1 and subject_type = 'import'`,
      [id],
    );

    return z.array(z.object({ plan: z.string() })).parse(rows);
  };

  const storedImport = async (id: string) => {
    const { rows } = await db.query(
      `select status, plan_started_at::text, checking_started_at::text, updated_at::text, replaced_counts
         from ${IMPORTS} where id = $1`,
      [id],
    );

    return z
      .object({
        status: z.string(),
        plan_started_at: z.string().nullable(),
        checking_started_at: z.string().nullable(),
        updated_at: z.string(),
        replaced_counts: z.json(),
      })
      .parse(rows[0]);
  };

  describe("two at the same moment", () => {
    it("two people confirm one plan: one import starts, and both get it", async () => {
      const { world, id, revision, member } = await reviewed(["Fresh"]);
      const colleague = await addMember(db, world.A, { admin: true });

      await expect(
        race(confirm(member, id, revision), confirm(colleague, id, revision)),
      ).resolves.toMatchObject([
        {
          data: { outcome: "recorded", import: { confirmed_by: member.user } },
        },
        {
          data: { outcome: "existing", import: { confirmed_by: member.user } },
        },
      ]);
      await expect(runsOf(id)).resolves.toEqual([{ plan: "1" }]);
    });

    it("two people confirm with different fields left out on two connections", async () => {
      const { world, s, id, revision, member } = await reviewed(["Fresh"]);
      const colleague = await addMember(db, world.A, { admin: true });
      const firstId = randomUUID();

      const press =
        (who: Member, fields: string[], operationId = randomUUID()): Step =>
        async (client) =>
          await callAs(client, who, "confirm_data_import", {
            p_tenant_id: world.A,
            p_operation_id: operationId,
            p_import_id: id,
            p_plan_revision: 1,
            p_expected_revision: revision,
            p_may_wait: true,
            p_left_out_fields: fields,
          });

      const both = await race(
        press(colleague, ["email"], firstId),
        press(member, []),
      );

      expect.soft(both).toMatchObject([RECORDED, CHANGED]);
      await db.query("begin");

      try {
        for (const other of [["not_in_plan_at_all"], ["email", "email"]]) {
          const result = await press(member, other)(db);
          expect.soft(result).toEqual(CHANGED);
        }

        for (const ask of [
          press(member, ["email"]),
          press(colleague, ["email"], firstId),
        ]) {
          await expect(ask(db)).resolves.toMatchObject({
            data: { outcome: "existing" },
          });
        }
      } finally {
        await db.query("rollback");
      }

      s.answers.mayEdit = (field) => field !== "last_name";

      const secondPress = await s.commands.confirm(s.caller(), {
        importId: id,
        operationId: randomUUID(),
        expectedRevision: revision,
        planRevision: 1,
        notWritten: [],
      });

      expect
        .soft(secondPress)
        .toMatchObject({ outcome: "refused", code: "changed_elsewhere" });
      await expect(runsOf(id)).resolves.toEqual([{ plan: "1" }]);
    });

    it("a decision and Confirm: a decision that the page didn't show is never carried out", async () => {
      const { s, id, member, world } = await reviewed(["Mailbox", "Fresh"]);
      const colleague = await addMember(db, world.A, { admin: true });
      const decisionId = randomUUID();

      const made = saved(
        await s.commands.decideRow(s.caller(), {
          operationId: decisionId,
          importId: id,
          planRevision: 1,
          row: 2,
          choice: "leave_out",
          seenDecision: null,
        }),
      );

      const { rows } = await db.query(
        `select max(revision) as revision from ${DECISIONS} where import_id = $1`,
        [id],
      );

      const change = decide(colleague, id, {
        p_choice: "add_as_new",
        p_seen_decision: z.object({ revision: z.number() }).parse(rows[0])
          .revision,
      });

      await expect(
        race(change, confirm(member, id, made.revision)),
      ).resolves.toMatchObject([RECORDED, CHANGED]);
      await expect(runsOf(id)).resolves.toEqual([]);

      const now = await readImport(s, id);

      expect(now).toMatchObject({ confirmed: false, plan: { new: 2 } });
      await expect(
        race(
          confirm(colleague, id, now.revision),
          decide(member, id, { p_seen_decision: now.revision }),
        ),
      ).resolves.toMatchObject([RECORDED, CHANGED]);
      await expect(readImport(s, id)).resolves.toMatchObject({
        confirmed: true,
        plan: { new: 2, groups: { left_out: 0 } },
      });

      const before = await world.recorded();
      await db.query("begin");
      await expect(confirm(member, id, made.revision)(db)).resolves.toEqual(
        CHANGED,
      );
      await expect(
        callAs(db, member, "confirm_data_import", {
          p_tenant_id: world.A,
          p_operation_id: decisionId,
          p_import_id: id,
          p_plan_revision: 1,
          p_expected_revision: now.revision,
          p_may_wait: true,
          p_left_out_fields: [],
        }),
      ).resolves.toEqual({ code: "22023", message: "operation_id_is_used" });
      await db.query("commit");
      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("a new check and Confirm: only the first one happens", async () => {
      for (const checkFirst of [true, false]) {
        const { s, id, revision, member } = await reviewed(["Fresh"]);
        const asked = check(member, id, revision);
        const pressed = confirm(member, id, revision);

        await expect(
          checkFirst ? race(asked, pressed) : race(pressed, asked),
        ).resolves.toMatchObject([RECORDED, CHANGED]);
        await expect(runsOf(id)).resolves.toEqual(
          checkFirst ? [] : [{ plan: "1" }],
        );
        await expect(readImport(s, id)).resolves.toMatchObject({
          confirmed: !checkFirst,
        });
      }
    });

    it("the end of a new check and Confirm: neither the old plan nor the unseen one starts", async () => {
      for (const endFirst of [true, false]) {
        const { world, s, id, member } = await reviewed(["Fresh"]);

        const { revision } = await startCheck(
          s,
          target(await readImport(s, id)),
        );

        const answers: Answer[] = [];

        const rpc: typeof world.work.rpc = async (name, args) => {
          if (name !== "finish_import_plan") {
            return await world.work.rpc(name, args);
          }

          const end: Step = async (client) =>
            await asServiceWithin(client, name, args);

          const press = confirm(member, id, revision, 2);

          const [one, other] = await (endFirst
            ? race(end, press)
            : race(press, end));

          answers.push(endFirst ? other : one);

          return endFirst ? one : other;
        };

        await drain({ ...world.work, rpc }, s.planJob, s.planBox);

        expect(answers).toEqual([CHANGED]);
        await expect(runsOf(id)).resolves.toEqual([]);
        await expect(readImport(s, id)).resolves.toMatchObject({
          confirmed: false,
          plan: { revision: 2 },
        });
      }
    });
  });

  describe("the age of a plan", () => {
    it("counts from the start of its check, not from its end", async () => {
      const { world, s, id } = await reviewed(["Fresh"]);
      await startCheck(s, target(await readImport(s, id)));

      const { checking_started_at: started } = await storedImport(id);

      await drain(world.work, s.planJob, s.planBox);

      const stored = await storedImport(id);

      expect(started).not.toBeNull();
      expect(stored).toMatchObject({
        plan_started_at: started,
        checking_started_at: null,
      });
      expect(
        Date.parse(stored.updated_at) - Date.parse(started ?? ""),
      ).toBeGreaterThan(0);
    });

    it("is judged by the database, and an unknown age is too old", async () => {
      const { id, revision, member } = await reviewed(["Fresh"]);
      const press = confirm(member, id, revision);

      await agePlan(db, id, 24);
      await db.query("begin");
      await expect(press(db)).resolves.toEqual(OUT_OF_DATE);
      await db.query("rollback");

      await db.query("begin");
      await db.query(`alter table ${IMPORTS} disable trigger user`);
      await db.query(
        `update ${IMPORTS} set plan_started_at = null where id = $1`,
        [id],
      );
      await expect(press(db)).resolves.toEqual(OUT_OF_DATE);
      await db.query("rollback");

      await expect(storedImport(id)).resolves.toMatchObject({
        status: "ready_to_review",
      });
    });

    it("is not taken from anyone who writes the row", async () => {
      const { id } = await reviewed(["Fresh"]);
      const before = await storedImport(id);

      await db.query("begin");
      await db.query(
        `update ${IMPORTS} set revision = revision + 1, plan_started_at = now() + interval '9 days', replaced_counts = '{"new": 9}' where id = $1`,
        [id],
      );
      await expect(storedImport(id)).resolves.toMatchObject({
        plan_started_at: before.plan_started_at,
        replaced_counts: null,
      });
      await db.query("rollback");
    });

    it("is not taken from anyone who adds the row", async () => {
      const { id } = await reviewed(["Fresh"]);

      await db.query("begin");

      const { rows } = await db.query(
        `insert into ${IMPORTS} (tenant_id, environment, id, kind, name, created_by, retention_class, plan_started_at, replaced_counts)
         select tenant_id, environment, gen_random_uuid(), kind, name, created_by, retention_class, now(), '{"new": 9}' from ${IMPORTS} where id = $1
         returning plan_started_at, replaced_counts`,
        [id],
      );

      expect(rows).toEqual([{ plan_started_at: null, replaced_counts: null }]);
      await db.query("rollback");
    });
  });

  it("has one Confirm, which always asks for the revision that was seen", async () => {
    const { rows } = await db.query(
      `select n.nspname as schema, p.proargnames as args,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('service_role', p.oid, 'execute') as service
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proname = 'confirm_data_import' order by 1`,
    );

    const args = [
      "p_tenant_id",
      "p_operation_id",
      "p_import_id",
      "p_plan_revision",
      "p_expected_revision",
      "p_may_wait",
      "p_left_out_fields",
      "p_omitted_rows",
    ];

    expect(rows).toEqual([
      { schema: "public", args, anon: false, service: false },
      { schema: "tenant_guard", args, anon: false, service: false },
    ]);
  });
});
