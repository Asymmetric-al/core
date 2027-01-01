import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import * as pg from "pg";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { giveImportRights } from "../issue-2543/import-rights";
import type { Arguments } from "../issue-2552/harness";
import { readImport } from "../issue-2557/harness";
import {
  addMember,
  callAs,
  inOrder,
  withoutTriggers,
} from "../issue-2557/real-world";
import type { Member, RealWorld, Step } from "../issue-2557/real-world";
import { idOf } from "../issue-2568/known-people";
import { migrationBody } from "../issue-2674/harness";
import { CLEAR, clearStage, ORDINARY } from "./clear-stage";
import type { ClearAsked } from "./clear-stage";
import { REPLACE } from "./replace-stage";
import type { Row } from "./replace-stage";

const NOT_HELD = { data: { outcome: "clear_not_held" } };

const NOT_CONFIRMED = { data: { outcome: "clear_not_confirmed" } };

const CHANGED = { data: { outcome: "changed_elsewhere" } };

const RECORDED = { data: { outcome: "recorded" } };

const EXISTING = { data: { outcome: "existing" } };

const REFUSED = { code: "22023" };

const IMPORTS = "public.imports_migration_imports";

const STEPS = "public.imports_migration_import_steps";

const PLANS = "public.imports_migration_plan_revisions";

const ROWS = "public.imports_migration_staged_rows";

const COUNTS = "public.imports_migration_review_counts";

const COUNTED_BEFORE = { counted_before: true };

const CLEAR_NEEDS = [{ key: "imports.run" }, { key: CLEAR }];

const STATE =
  "revision, status, column_modes, column_clears, plan_revision, edited_plan_revision, confirmed_at, acting_needs, importing_stopped";

const answered = z.object({ data: z.looseObject({ outcome: z.string() }) });

const dataOf = (answer: unknown) => answered.parse(answer).data;

const sinceChange = z.object({
  clears_since: z.object({ employer: z.number().int() }),
});

const problem = z.object({ code: z.string(), message: z.string() });

export function describeStoredClear(
  url: string,
  db: pg.Client,
  makeWorld: () => Promise<RealWorld>,
) {
  const ask = async (member: Member, name: string, args: Arguments) => {
    await db.query("begin");
    const answer = await callAs(db, member, name, args);
    await db.query("commit");

    return answer;
  };

  const open = async (more: readonly Row[] = []) => {
    const world = await makeWorld();
    const r = await clearStage(world);
    const owner = world.staffOf(world.A);
    r.people.know("Ana", { employer: "Southside" });
    r.people.know("Ben", { employer: "Westside" });
    r.people.know("Dee");
    r.people.know("Holder", { employer: "Eastside" });
    r.s.crm.emails.set("office@example.org", idOf("Holder"));
    r.s.crm.emails.set("other@example.org", idOf("Other"));

    const { id } = await r.plan([
      { first_name: "Ana", employer: "Northside", phone: "555-0101" },
      { first_name: "Ben", employer: "Northside", phone: "555-0102" },
      { first_name: "Cem", employer: "Northside", no_mail: "yes" },
      { first_name: "Dee", employer: "Northside", phone: "555-0104" },
      ...more,
    ]);

    const current = async () => {
      const { revision, plan } = await readImport(r.s, id);

      return {
        p_tenant_id: world.A,
        p_operation_id: randomUUID(),
        p_import_id: id,
        p_expected_revision: revision,
        p_plan_revision: plan?.revision ?? 1,
      };
    };

    const hold = async (member: Member, ...keys: readonly DataToolsKey[]) => {
      await giveImportRights(db, member.user, member.tenant, keys);
    };

    const clear = async (
      action: ClearAsked | "" | "clear",
      values?: number,
      changes: JsonObject = {},
      member = owner,
    ) =>
      await ask(member, "set_data_import_column_clear", {
        ...(await current()),
        p_column: 2,
        p_action: action,
        ...(values !== undefined && { p_values: values }),
        ...changes,
      });

    const confirm = async (changes: JsonObject = {}, member = owner) =>
      await ask(member, "confirm_data_import", {
        ...(await current()),
        p_may_wait: true,
        p_left_out_fields: [],
        p_omitted_rows: [],
        ...changes,
      });

    const resume = async (changes: JsonObject = {}) => {
      const { p_plan_revision: _, ...args } = await current();

      return await ask(owner, "resume_data_import", {
        ...args,
        p_left_out_fields: [],
        ...changes,
      });
    };

    const read = async (member = owner) =>
      dataOf(
        await ask(member, "read_data_import", {
          p_tenant_id: world.A,
          p_import_id: id,
        }),
      );

    const count = async (leftOut: readonly string[], member = owner) =>
      dataOf(
        await ask(member, "count_data_import_people", {
          p_tenant_id: world.A,
          p_import_id: id,
          p_left_out_fields: [...leftOut],
        }),
      );

    const stored = async (columns = STATE) => {
      const { rows } = await db.query(
        `select ${columns} from ${IMPORTS} i where id = $1`,
        [id],
      );

      return z.record(z.string(), z.unknown()).parse(rows[0]);
    };

    const choices = async () => {
      const { rows } = await db.query(
        `select actor_id, clear_choice, retention_class from ${STEPS}
          where import_id = $1 and clear_choice is not null order by revision`,
        [id],
      );

      return rows as unknown;
    };

    return {
      world,
      r,
      id,
      owner,
      current,
      hold,
      clear,
      confirm,
      resume,
      read,
      count,
      stored,
      choices,
    };
  };

  describe("Clear, called directly", () => {
    it("knows three actions, and a number only for a confirmation", async () => {
      const { r, id, clear, stored } = await open();
      await r.adding(id, "employer");
      const before = await stored();

      for (const [action, values] of [
        ["", undefined],
        ["clear", undefined],
        ["add", 2],
        ["take_back", 2],
        ["confirm", undefined],
        ["confirm", 0],
        ["confirm", -1],
      ] as const) {
        await expect(clear(action, values)).resolves.toMatchObject(REFUSED);
      }

      await expect(
        clear("add", undefined, { p_action: null }),
      ).resolves.toMatchObject(REFUSED);
      await expect(stored()).resolves.toEqual(before);
    });

    it("refuses to add and to confirm without the right before it says anything about the import", async () => {
      const { r, id, owner, hold, clear, stored, choices } = await open();
      await r.adding(id, "employer");
      await hold(owner, ...ORDINARY, REPLACE);
      const before = await stored();
      const elsewhere = { p_import_id: randomUUID() };

      await expect(clear("add")).resolves.toEqual(NOT_HELD);
      await expect(clear("confirm", 2)).resolves.toEqual(NOT_HELD);
      await expect(clear("add", undefined, elsewhere)).resolves.toEqual(
        NOT_HELD,
      );
      await expect(clear("confirm", 2, elsewhere)).resolves.toEqual(NOT_HELD);
      await expect(stored()).resolves.toEqual(before);

      await expect(clear("take_back")).resolves.toMatchObject(RECORDED);
      await expect(stored("column_clears")).resolves.toEqual({
        column_clears: null,
      });
      await expect(choices()).resolves.toHaveLength(2);
    });

    it("does nothing for a person who may not prepare the import", async () => {
      const { r, id, owner, hold, clear, stored } = await open();
      await r.adding(id, "employer");
      await hold(owner, "imports.view", "imports.run", CLEAR);
      const before = await stored();

      for (const [action, values] of [
        ["add", undefined],
        ["confirm", 2],
        ["take_back", undefined],
      ] as const) {
        await expect(clear(action, values)).resolves.toMatchObject({
          code: "42501",
        });
      }

      await expect(stored()).resolves.toEqual(before);
    });

    it("never clears a restriction", async () => {
      const { clear, stored } = await open();
      const before = await stored();
      const restriction = { p_column: 4 };

      await expect(clear("add", undefined, restriction)).resolves.toEqual({
        data: { outcome: "column_cannot_clear" },
      });
      await expect(clear("confirm", 1, restriction)).resolves.toEqual({
        data: { outcome: "column_cannot_clear" },
      });
      await expect(stored()).resolves.toEqual(before);
    });

    it("takes a confirmation only for the number, the plan and the import that are stored", async () => {
      const { r, id, clear, stored } = await open();
      await expect(clear("confirm", 2)).resolves.toEqual(CHANGED);
      await clear("add");
      await expect(clear("confirm", 2)).resolves.toEqual(CHANGED);
      await r.checkAgain(id);
      const before = await stored();
      const { revision } = await readImport(r.s, id);

      for (const [values, changes] of [
        [1, {}],
        [3, {}],
        [2, { p_plan_revision: 1 }],
        [2, { p_expected_revision: revision - 1 }],
        [2, { p_column: 1 }],
        [2, { p_column: 99 }],
      ] as const) {
        await expect(clear("confirm", values, changes)).resolves.toEqual(
          CHANGED,
        );
      }

      await expect(stored()).resolves.toEqual(before);
      await expect(clear("confirm", 2)).resolves.toMatchObject(RECORDED);
      await expect(clear("confirm", 2)).resolves.toMatchObject(EXISTING);
      await expect(stored()).resolves.toEqual({
        ...before,
        revision: revision + 1,
      });
    });

    it("stores what each person did, one entry for a column, and asks for a new check only when the Clear changed", async () => {
      const { r, id, owner, clear, stored, choices } = await open();
      const entry = [{ column: 2, field: "employer" }];

      await expect(clear("take_back")).resolves.toMatchObject(EXISTING);
      await expect(clear("add")).resolves.toMatchObject(RECORDED);
      await expect(clear("add")).resolves.toMatchObject(EXISTING);
      await expect(
        stored("column_clears, plan_revision, edited_plan_revision"),
      ).resolves.toEqual({
        column_clears: entry,
        plan_revision: 1,
        edited_plan_revision: 1,
      });

      await r.checkAgain(id);
      await clear("confirm", 2);
      await expect(
        stored("column_clears, plan_revision, edited_plan_revision"),
      ).resolves.toEqual({
        column_clears: entry,
        plan_revision: 2,
        edited_plan_revision: 1,
      });

      await clear("take_back");
      await expect(
        stored("column_clears, plan_revision, edited_plan_revision"),
      ).resolves.toEqual({
        column_clears: null,
        plan_revision: 2,
        edited_plan_revision: 2,
      });

      const step = {
        actor_id: owner.user,
        retention_class: "run_evidence",
      };

      const choice = { column: 2, field: "employer" };

      await expect(choices()).resolves.toEqual([
        {
          ...step,
          clear_choice: { ...choice, action: "add", planRevision: 1 },
        },
        {
          ...step,
          clear_choice: {
            ...choice,
            action: "confirm",
            planRevision: 2,
            values: 2,
          },
        },
        {
          ...step,
          clear_choice: { ...choice, action: "take_back", planRevision: 2 },
        },
      ]);
    });

    it("finds a sent operation again, and takes it for nothing else", async () => {
      const { r, id, current, clear, stored } = await open();
      await r.adding(id, "employer");

      const { p_operation_id: operation, p_expected_revision: revision } =
        await current();

      const sent = {
        p_operation_id: operation,
        p_expected_revision: revision,
      };

      await expect(clear("confirm", 2, sent)).resolves.toMatchObject(RECORDED);
      const before = await stored();
      await expect(clear("confirm", 2, sent)).resolves.toMatchObject(EXISTING);

      for (const [action, values, changes] of [
        ["confirm", 1, {}],
        ["take_back", undefined, {}],
        ["add", undefined, {}],
        ["confirm", 2, { p_column: 1 }],
        ["confirm", 2, { p_plan_revision: 1 }],
        ["confirm", 2, { p_expected_revision: revision + 1 }],
      ] as const) {
        await expect(
          clear(action, values, { ...sent, ...changes }),
        ).resolves.toMatchObject(REFUSED);
      }

      const { rows } = await db.query(
        `select operation_id from ${STEPS} where import_id = $1 and step = 'plan_built' limit 1`,
        [id],
      );

      const [built] = z
        .array(z.object({ operation_id: z.string() }))
        .parse(rows);

      await expect(
        clear("take_back", undefined, {
          p_operation_id: built?.operation_id ?? "",
        }),
      ).resolves.toMatchObject(REFUSED);
      await expect(stored()).resolves.toEqual(before);
    });

    it("lets the last of two people who press at the same time do nothing", async () => {
      const { world, r, id, owner, hold, stored, current, choices } =
        await open();

      await r.adding(id, "employer");
      const first = new pg.Client({ connectionString: url });
      const second = new pg.Client({ connectionString: url });
      const other = await addMember(db, world.A, { admin: true });
      await hold(other, ...ORDINARY, CLEAR);
      const now = await current();

      const send =
        (member: Member, action: ClearAsked, values: number | null): Step =>
        async (client) =>
          await callAs(client, member, "set_data_import_column_clear", {
            ...now,
            p_operation_id: randomUUID(),
            p_column: 2,
            p_action: action,
            p_values: values,
          });

      try {
        await Promise.all([first.connect(), second.connect()]);
        await expect(
          inOrder(
            { first, second, watcher: db },
            send(owner, "take_back", null),
            send(other, "confirm", 2),
          ),
        ).resolves.toMatchObject([RECORDED, CHANGED]);
      } finally {
        await Promise.all([first.end(), second.end()]);
      }

      await expect(stored("column_clears")).resolves.toEqual({
        column_clears: null,
      });
      await expect(choices()).resolves.toHaveLength(2);
    }, 45_000);

    it("records a double press once", async () => {
      const { r, id, owner, current, choices } = await open();
      await r.adding(id, "employer");
      const first = new pg.Client({ connectionString: url });
      const second = new pg.Client({ connectionString: url });
      const now = await current();

      const send: Step = async (client) =>
        await callAs(client, owner, "set_data_import_column_clear", {
          ...now,
          p_column: 2,
          p_action: "confirm",
          p_values: 2,
        });

      try {
        await Promise.all([first.connect(), second.connect()]);
        await expect(
          inOrder({ first, second, watcher: db }, send, send),
        ).resolves.toMatchObject([RECORDED, EXISTING]);
      } finally {
        await Promise.all([first.end(), second.end()]);
      }

      await expect(choices()).resolves.toHaveLength(2);
    }, 45_000);

    it("answers another organization as if the import didn't exist", async () => {
      const { world, r, id, clear, confirm } = await open();
      await r.adding(id, "employer");
      const theirs = world.staffOf(world.B);
      const own = { p_tenant_id: world.B };
      const nothing = { data: { outcome: "not_found" } };

      for (const [action, values] of [
        ["add", undefined],
        ["confirm", 2],
        ["take_back", undefined],
      ] as const) {
        await expect(clear(action, values, own, theirs)).resolves.toEqual(
          nothing,
        );
        await expect(
          clear(action, values, { ...own, p_import_id: randomUUID() }, theirs),
        ).resolves.toEqual(nothing);
      }

      await expect(confirm(own, theirs)).resolves.toEqual(nothing);
    });

    it("moves the 14 days of the draft with each step", async () => {
      const { r, id, clear, stored } = await open();

      const due = async () =>
        z
          .object({ due: z.date() })
          .parse(await stored("tenant_guard.draft_discard_due(i) as due"))
          .due.getTime();

      let before = await due();

      for (const [action, values] of [
        ["add", undefined],
        ["confirm", 2],
        ["take_back", undefined],
      ] as const) {
        if (action === "confirm") {
          await r.checkAgain(id);
          before = await due();
        }

        await expect(clear(action, values)).resolves.toMatchObject(RECORDED);
        const after = await due();
        expect(after).toBeGreaterThan(before);
        before = after;
      }
    });

    it("isn't changed after Confirm by anybody", async () => {
      const { r, id, clear, confirm, stored } = await open();
      await r.adding(id, "employer");
      await clear("confirm", 2);
      await expect(confirm()).resolves.toMatchObject(RECORDED);
      const before = await stored();

      await expect(clear("take_back")).resolves.toEqual(CHANGED);
      await expect(clear("add")).resolves.toEqual(CHANGED);
      await expect(clear("confirm", 2)).resolves.toEqual(CHANGED);
      await expect(
        db
          .query(`update ${IMPORTS} set column_clears = null where id = $1`, [
            id,
          ])
          .catch((error: unknown) => problem.parse(error).code),
      ).resolves.toBe("23514");
      await expect(stored()).resolves.toEqual(before);
    });

    it("refuses a list and a step that are no Clear", async () => {
      const { id } = await open();

      const attempt = async (statement: string) => {
        await db.query("begin");

        try {
          await db.query("set local session_replication_role = 'replica'");
          await withoutTriggers(db, [IMPORTS, STEPS], async () => {
            await db.query(statement, [id]);
          });

          return null;
        } catch (error) {
          return z
            .object({ code: z.string(), constraint: z.string() })
            .parse(error);
        } finally {
          await db.query("rollback");
        }
      };

      await expect(
        attempt(`update ${IMPORTS} set column_clears = '{}' where id = $1`),
      ).resolves.toEqual({
        code: "23514",
        constraint: "imports_migration_imports_column_clears_check",
      });

      for (const statement of [
        `update ${STEPS} set clear_choice = '{}' where import_id = $1 and step = 'plan_built'`,
        `update ${STEPS} set clear_choice = '[]' where import_id = $1 and step = 'columns_confirmed'`,
        `update ${STEPS} set clear_choice = '{}', column_mode_choice = '{"mode": "ignore"}'
          where import_id = $1 and step = 'columns_confirmed'`,
      ]) {
        await expect(attempt(statement)).resolves.toEqual({
          code: "23514",
          constraint: "imports_migration_step_clear_choice_check",
        });
      }
    });
  });

  describe("what a step of a Clear counts again", () => {
    it("takes the counts of the check along, because no row moves, and counts again after a decision", async () => {
      const { r, id, clear } = await open([
        { first_name: "Asks", email: "office@example.org" },
      ]);

      const kept = async (step: () => Promise<void>) => {
        await db.query(
          `update ${COUNTS} set people = people || $2 where import_id = $1`,
          [id, COUNTED_BEFORE],
        );
        await step();

        const { rows } = await db.query(
          `select c.people @> $2 as kept, c.revision = i.revision as current,
                  c.people - 'counted_before' = tenant_guard.count_writable_import_people(i, '{}') as right
             from ${COUNTS} c join ${IMPORTS} i on i.id = c.import_id where c.import_id = $1`,
          [id, COUNTED_BEFORE],
        );

        return rows[0] as unknown;
      };

      const along = { kept: true, current: true, right: true };

      await expect(
        kept(async () => {
          await clear("add");
        }),
      ).resolves.toEqual(along);
      await r.checkAgain(id);
      await expect(
        kept(async () => {
          await clear("confirm", 2);
        }),
      ).resolves.toEqual(along);
      await expect(
        kept(async () => {
          await r.decide(id, 6, "use_match");
        }),
      ).resolves.toEqual({ ...along, kept: false });
      await expect(
        kept(async () => {
          await clear("take_back");
        }),
      ).resolves.toEqual(along);
    });
  });

  describe("Confirm and Resume of a Clear, called directly", () => {
    it("asks for the right, then for the confirmation, and writes nothing", async () => {
      const { world, r, id, owner, hold, confirm, stored } = await open();
      await r.adding(id, "employer");
      const before = await stored();

      await hold(owner, ...ORDINARY, REPLACE);
      await expect(confirm()).resolves.toEqual(NOT_HELD);
      await hold(owner, ...ORDINARY, CLEAR);
      await expect(confirm()).resolves.toEqual(NOT_CONFIRMED);
      await expect(confirm({ p_left_out_fields: ["phone"] })).resolves.toEqual(
        NOT_CONFIRMED,
      );
      await expect(stored()).resolves.toEqual(before);

      const requests = await world.work.requests();
      expect(
        requests.filter(
          ({ subject_id: subject, subject_type: type }) =>
            subject === id && type === "import",
        ),
      ).toEqual([]);
    });

    it("needs no confirmation for a field that isn't written", async () => {
      const { r, id, confirm } = await open();
      await r.adding(id, "employer");

      await expect(
        confirm({ p_left_out_fields: ["employer"] }),
      ).resolves.toMatchObject(RECORDED);
    });

    it("lets a person confirm who may run and clear but not prepare", async () => {
      const { world, r, id, hold, clear, confirm } = await open();
      const runner = await addMember(db, world.A, { admin: true });
      await r.adding(id, "employer");
      await clear("confirm", 2);

      await hold(runner, "imports.view", "imports.run", REPLACE);
      await expect(confirm({}, runner)).resolves.toEqual(NOT_HELD);
      await hold(runner, "imports.view", "imports.run", CLEAR);
      await expect(confirm({}, runner)).resolves.toMatchObject(RECORDED);
    });

    it("asks again when a decision changed the number, and not when it didn't", async () => {
      const { r, id, clear, confirm, stored } = await open([
        { first_name: "Asks", email: "office@example.org" },
        { first_name: "Also", email: "other@example.org" },
      ]);

      await r.adding(id, "employer");
      await clear("confirm", 2);

      await r.decide(id, 7, "leave_out");
      await expect(
        stored("tenant_guard.import_clears_confirmed(i) as confirmed"),
      ).resolves.toMatchObject({ confirmed: { employer: { values: 2 } } });

      await r.decide(id, 6, "use_match");
      await expect(confirm()).resolves.toEqual(NOT_CONFIRMED);
      await expect(clear("confirm", 2)).resolves.toEqual(CHANGED);
      await expect(clear("confirm", 3)).resolves.toMatchObject(RECORDED);
      await expect(confirm()).resolves.toMatchObject(RECORDED);
    });

    it("requires a fresh Clear after a match leaves and returns at the approved count", async () => {
      const { r, id, clear, confirm } = await open([
        { first_name: "Asks", email: "office@example.org" },
      ]);

      await r.adding(id, "employer");

      const used = await r.decide(id, 6, "use_match");

      await expect(clear("confirm", 3)).resolves.toMatchObject(RECORDED);

      const leftOut = await r.decide(id, 6, "leave_out", used);

      await r.decide(id, 6, "use_match", leftOut);
      await expect(confirm()).resolves.toEqual(NOT_CONFIRMED);
      await expect(clear("confirm", 3)).resolves.toMatchObject(RECORDED);
      await expect(clear("confirm", 3)).resolves.toMatchObject(EXISTING);
      await expect(confirm()).resolves.toMatchObject(RECORDED);
    });

    it("refuses a lapsed Clear when the additional match is taken back", async () => {
      const { r, id, clear, confirm } = await open([
        { first_name: "Asks", email: "office@example.org" },
      ]);

      await r.adding(id, "employer");
      await clear("confirm", 2);
      const used = await r.decide(id, 6, "use_match");
      await r.decide(id, 6, "leave_out", used);
      await expect(confirm()).resolves.toEqual(NOT_CONFIRMED);
      await expect(clear("confirm", 2)).resolves.toMatchObject(RECORDED);
      await expect(confirm()).resolves.toMatchObject(RECORDED);
    });

    it("asks again after a new check, after a Clear that was added again and after the columns were confirmed again", async () => {
      const { r, id, clear, confirm } = await open();
      await r.adding(id, "employer");
      await clear("confirm", 2);
      await r.checkAgain(id);
      await expect(confirm()).resolves.toEqual(NOT_CONFIRMED);

      await clear("confirm", 2);
      await clear("take_back");
      await clear("add");
      await r.checkAgain(id);
      await expect(confirm()).resolves.toEqual(NOT_CONFIRMED);
      await expect(clear("confirm", 2)).resolves.toMatchObject(RECORDED);

      await r.storeField(id, 2, "employer");
      await expect(confirm()).resolves.toEqual(NOT_CONFIRMED);
    });

    it("stops the import when the right is gone, and continues only with it", async () => {
      const { r, id, owner, hold, clear, resume, stored } = await open();
      await r.adding(id, "employer");
      await clear("confirm", 2);
      await r.start(id);
      await hold(owner, ...ORDINARY, REPLACE);
      await r.work();

      await expect(stored("status, importing_stopped")).resolves.toEqual({
        status: "needs_attention",
        importing_stopped: "authority_lost",
      });
      expect(r.valueOf("Ana", "employer")).toBe("Southside");

      const before = await stored();
      await expect(resume()).resolves.toEqual(NOT_HELD);
      await expect(stored()).resolves.toEqual(before);

      await hold(owner, ...ORDINARY, CLEAR);
      await r.goOn(id);
      await r.work();
      expect(["Ana", "Ben"].map((name) => r.valueOf(name, "employer"))).toEqual(
        ["", ""],
      );
    });
  });

  describe("the number of a Clear in the database", () => {
    it("stores the fields, their number and the rights of the import, for the people who prepare or run it", async () => {
      const { world, r, id, hold, clear, confirm, read, count, stored } =
        await open();

      const [viewer, starter] = await Promise.all([
        addMember(db, world.A, { admin: true }),
        addMember(db, world.A, { admin: true }),
      ]);

      await hold(viewer, "imports.view");
      await hold(starter, "imports.view", "imports.run");

      await expect(read()).resolves.toMatchObject({
        clears: null,
        clears_confirmed: null,
      });
      await r.adding(id, "employer");
      await clear("confirm", 2);

      const { rows } = await db.query(
        `select content::jsonb #> '{use,clear}' as cleared from ${PLANS} where import_id = $1 order by revision`,
        [id],
      );

      expect(rows).toEqual([{ cleared: null }, { cleared: ["employer"] }]);

      const proof = await stored(
        `(select c.people #>> '{clear_targets,employer,fingerprint}' from ${COUNTS} c where c.import_id = i.id) as fingerprint`,
      );

      const fingerprint = z.string().length(64).parse(proof.fingerprint);

      for (const member of [undefined, starter, viewer]) {
        const answers = JSON.stringify([
          await read(member),
          await count([], member),
        ]);

        expect(answers).not.toContain(fingerprint);
        expect(answers).not.toContain("clear_targets");
      }

      for (const member of [undefined, starter]) {
        await expect(read(member)).resolves.toMatchObject({
          needs: CLEAR_NEEDS,
          clears: { employer: 2 },
          clears_confirmed: { employer: { values: 2 } },
        });
        await expect(count([], member)).resolves.toMatchObject({
          people: { clears: { employer: 2 } },
        });
      }

      for (const seen of [await read(viewer), await count([], viewer)]) {
        expect(JSON.stringify(seen)).not.toMatch(/clears|column_clears/u);
      }

      await expect(count(["employer"])).resolves.toMatchObject({
        people: { clears: {} },
      });

      await confirm();
      await expect(stored("acting_needs")).resolves.toEqual({
        acting_needs: CLEAR_NEEDS,
      });
      await expect(read()).resolves.toMatchObject({
        clears: null,
        clears_confirmed: null,
      });
      const after = JSON.stringify([await read(), await count([])]);
      expect(after).not.toContain(fingerprint);
      expect(after).not.toContain("clear_targets");
      expect(JSON.stringify(await count([]))).not.toContain("clears");
    });

    it("only shows the previous Clear totals to readers of the current ones", async () => {
      const { world, r, id, hold, clear, confirm, read } = await open();
      const viewer = await addMember(db, world.A, { admin: true });
      await hold(viewer, "imports.view");
      await r.adding(id, "employer");
      await r.checkAgain(id);
      await expect(read()).resolves.toMatchObject({
        import: { replaced_counts: { clears: { employer: 2 } } },
      });
      expect(JSON.stringify(await read(viewer))).not.toContain("clears");

      await clear("confirm", 2);
      await expect(confirm()).resolves.toMatchObject(RECORDED);
      expect(await read()).not.toHaveProperty("import.replaced_counts.clears");
    });

    it("names the change since which a number stands for the same people", async () => {
      const { r, id, clear, confirm, read } = await open([
        { first_name: "Asks", email: "office@example.org" },
      ]);

      const since = async () =>
        sinceChange.parse(await read()).clears_since.employer;

      await expect(read()).resolves.toMatchObject({ clears_since: null });
      await r.adding(id, "employer");
      const checked = await since();

      await clear("confirm", 2);
      await expect(since()).resolves.toBe(checked);

      const used = await r.decide(id, 6, "use_match");
      const joined = await since();
      expect(joined).toBeGreaterThan(checked);

      await r.decide(id, 6, "leave_out", used);
      const left = await since();
      expect(left).toBeGreaterThan(joined);

      await clear("confirm", 2);
      await expect(since()).resolves.toBe(left);

      await confirm();
      await expect(read()).resolves.toMatchObject({ clears_since: null });
    });

    it("counts a person in a held and in a written row through the written one", async () => {
      const { world, r } = await open();

      const { id } = await r.plan([
        { first_name: "Ana", employer: "Northside", phone: "555-0101" },
        { first_name: "Ana", employer: "Eastside", phone: "555-0109" },
        { first_name: "Ben", employer: "Northside", phone: "555-0102" },
      ]);

      await r.adding(id, "employer");

      const numbers = async (...held: readonly number[]) => {
        await db.query("begin");

        try {
          await db.query("set local session_replication_role = 'replica'");
          await withoutTriggers(db, [ROWS], async () => {
            await db.query(
              `update ${ROWS} set planned = 'held', match_planned = null, matched_by = null,
                      record_id = null, record_revision = null, changes = null
                where import_id = $1 and row_number = any ($2::int[])`,
              [id, held],
            );
          });

          const { rows } = await db.query(
            `select tenant_guard.count_writable_import_people(i, '{}') -> 'clears' as clears
               from ${IMPORTS} i where id = $1 and tenant_id = $2`,
            [id, world.A],
          );

          return z
            .array(z.object({ clears: z.record(z.string(), z.number()) }))
            .parse(rows)[0]?.clears.employer;
        } finally {
          await db.query("rollback");
        }
      };

      await expect(numbers()).resolves.toBe(2);
      await expect(numbers(2)).resolves.toBe(2);
      await expect(numbers(3)).resolves.toBe(2);
      await expect(numbers(2, 3)).resolves.toBe(1);
      await expect(numbers(2, 3, 4)).resolves.toBe(0);
    });
  });

  it("goes back only while no Clear is stored in any place", async () => {
    const { r, id, clear, confirm } = await open();

    const rollback = migrationBody(
      "supabase/migrations/rollback_20270357366958_al2575_clear_values.sql",
    );

    const check = rollback.slice(
      rollback.indexOf("LOCK TABLE"),
      rollback.indexOf("$$;") + "$$;".length,
    );

    const NO_CLEARS = `update ${IMPORTS} set column_clears = null`;
    const NO_CHOICES = `update ${STEPS} set clear_choice = null`;
    const NO_PLANS = `delete from ${PLANS}`;

    const attempt = async (...without: readonly string[]) => {
      await db.query("begin");

      try {
        await db.query("set local session_replication_role = 'replica'");
        await withoutTriggers(db, [IMPORTS, STEPS, PLANS], async () => {
          for (const statement of without) {
            await db.query(statement);
          }
        });
        await db.query(check);

        return null;
      } catch (error) {
        return problem.parse(error);
      } finally {
        await db.query("rollback");
      }
    };

    await expect(attempt()).resolves.toBeNull();
    await r.adding(id, "employer");
    await clear("confirm", 2);
    await confirm();

    for (const [message, ...without] of [
      ["an import clears a column"],
      ["an import has a recorded Clear", NO_CLEARS],
      ["a checked plan clears values", NO_CLEARS, NO_CHOICES],
      [
        "a confirmed import needs the right to clear values",
        NO_CLEARS,
        NO_CHOICES,
        NO_PLANS,
      ],
    ] as const) {
      await expect(attempt(...without)).resolves.toEqual({
        code: "55000",
        message,
      });
    }

    await expect(
      attempt(
        NO_CLEARS,
        NO_CHOICES,
        NO_PLANS,
        `update ${IMPORTS} set acting_needs = '[{"key": "imports.run"}]'`,
      ),
    ).resolves.toBeNull();
  });
}
