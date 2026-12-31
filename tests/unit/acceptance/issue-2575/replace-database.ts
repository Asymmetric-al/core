import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import * as pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { giveImportRights } from "../issue-2543/import-rights";
import type { Arguments } from "../issue-2552/harness";
import { readImport } from "../issue-2557/harness";
import { recoverImport } from "../issue-2557/job-scenarios";
import {
  addMember,
  callAs,
  inOrder,
  withoutTriggers,
} from "../issue-2557/real-world";
import type { Member, RealWorld, Step } from "../issue-2557/real-world";
import { idOf } from "../issue-2568/known-people";
import { migrationBody } from "../issue-2674/harness";
import { REPLACE, replaceStage, WITHOUT_REPLACE } from "./replace-stage";

const NOT_HELD = { data: { outcome: "replace_not_held" } };

const IMPORTS = "public.imports_migration_imports";

const RUN_NEEDS = [{ key: "imports.run" }];

const REPLACE_NEEDS = [...RUN_NEEDS, { key: REPLACE }];

const answered = z.object({ data: z.looseObject({ outcome: z.string() }) });

const dataOf = (answer: unknown) => answered.parse(answer).data;

export function describeStoredReplace(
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

  const open = async () => {
    const world = await makeWorld();
    const r = await replaceStage(world);
    const owner = world.staffOf(world.A);
    r.people.know("Ana", { employer: "Southside" });
    r.people.know("Ben", { employer: "Westside" });

    const { id } = await r.plan([
      { first_name: "Ana", employer: "Northside", phone: "555-0101" },
      { first_name: "Ben", employer: "Northside", phone: "555-0102" },
      { first_name: "Cem", employer: "Northside", no_mail: "yes" },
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

    const choose = async (
      mode: string,
      changes: JsonObject = {},
      member = owner,
    ) =>
      await ask(member, "set_data_import_column_mode", {
        ...(await current()),
        p_column: 2,
        p_mode: mode,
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

    const resume = async () => {
      const { p_plan_revision: _, ...args } = await current();

      return await ask(owner, "resume_data_import", {
        ...args,
        p_left_out_fields: [],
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

    const stored = async (columns: string) => {
      const { rows } = await db.query(
        `select ${columns} from ${IMPORTS} where id = $1`,
        [id],
      );

      return rows[0] as unknown;
    };

    const asked = async () => {
      const requests = await world.work.requests();

      return requests.filter(
        ({ subject_id: subject, subject_type: type }) =>
          subject === id && type === "import",
      );
    };

    return {
      world,
      r,
      id,
      owner,
      hold,
      choose,
      confirm,
      resume,
      read,
      count,
      stored,
      asked,
    };
  };

  const STATE =
    "revision, status, column_modes, plan_revision, edited_plan_revision, confirmed_at, acting_needs, importing_stopped";

  describe("Replace, called directly", () => {
    it("refuses the choice without the right before it says anything about the import", async () => {
      const { owner, hold, choose, stored } = await open();
      await hold(owner, ...WITHOUT_REPLACE);
      const before = await stored(STATE);

      await expect(choose("replace")).resolves.toEqual(NOT_HELD);
      await expect(
        choose("replace", { p_import_id: randomUUID() }),
      ).resolves.toEqual(NOT_HELD);
      await expect(stored(STATE)).resolves.toEqual(before);
      await expect(choose("ignore")).resolves.toMatchObject({
        data: { outcome: "recorded" },
      });
    });

    it("lets a person without the right take Replace back", async () => {
      const { owner, hold, choose, stored } = await open();
      await choose("replace");
      await hold(owner, "imports.view", "imports.prepare");

      await expect(choose("fill_empty")).resolves.toMatchObject({
        data: { outcome: "recorded" },
      });
      await expect(stored("column_modes")).resolves.toEqual({
        column_modes: null,
      });
    });

    it("refuses Replace for a restriction, and Ignore as before", async () => {
      const { choose, stored } = await open();
      const before = await stored(STATE);

      await expect(choose("replace", { p_column: 4 })).resolves.toEqual({
        data: { outcome: "column_cannot_replace" },
      });
      await expect(choose("ignore", { p_column: 4 })).resolves.toEqual({
        data: { outcome: "column_always_used" },
      });
      await expect(stored(STATE)).resolves.toEqual(before);
    });

    it("refuses Confirm without the right and writes nothing", async () => {
      const { r, id, owner, hold, confirm, stored, asked } = await open();
      await r.replacing(id, "employer");
      const before = await stored(STATE);

      await hold(owner, ...WITHOUT_REPLACE);
      await expect(confirm()).resolves.toEqual(NOT_HELD);
      await expect(stored(STATE)).resolves.toEqual(before);
      await expect(asked()).resolves.toEqual([]);
    });

    it("lets a person confirm who may run and replace but not prepare", async () => {
      const { world, r, id, hold, confirm } = await open();
      const runner = await addMember(db, world.A, { admin: true });
      await r.replacing(id, "employer");

      await hold(runner, "imports.view", "imports.run");
      await expect(confirm({}, runner)).resolves.toEqual(NOT_HELD);

      await hold(runner, "imports.view", "imports.run", REPLACE);
      await expect(confirm({}, runner)).resolves.toMatchObject({
        data: { outcome: "recorded" },
      });
    });

    it("stops the import at the next worker step when the right is gone, and continues only with it", async () => {
      const { world, r, id, owner, hold, resume, stored, asked } = await open();
      await r.replacing(id, "employer");
      await r.start(id);
      await hold(owner, ...WITHOUT_REPLACE);

      const [request] = await asked();

      await expect(
        world.work.rpc("read_import_job", {
          p_dispatch_request_id: request?.id ?? "",
        }),
      ).resolves.toMatchObject({ data: { outcome: "authority_lost" } });
      await r.work();

      await expect(stored("status, importing_stopped")).resolves.toEqual({
        status: "needs_attention",
        importing_stopped: "authority_lost",
      });
      expect(r.valueOf("Ana", "employer")).toBe("Southside");
      expect(r.detailsOf("Ana")).toEqual([]);

      const before = await stored(STATE);
      const requested = await asked();
      await expect(resume()).resolves.toEqual(NOT_HELD);
      await expect(stored(STATE)).resolves.toEqual(before);
      await expect(asked()).resolves.toEqual(requested);

      await hold(owner, ...WITHOUT_REPLACE, REPLACE);

      await r.goOn(id);
      await r.work();
      expect(r.valueOf("Ana", "employer")).toBe("Northside");
      expect(r.valueOf("Ben", "employer")).toBe("Northside");
    });

    it("stops an import that still waits when the right is gone", async () => {
      const { world, r, id, owner, hold, confirm, stored } = await open();
      await r.replacing(id, "employer");
      await world.startFirstImporter(world.A);
      await expect(confirm()).resolves.toMatchObject({
        data: { outcome: "recorded" },
      });
      await expect(stored("status")).resolves.toEqual({
        status: "waiting_to_start",
      });

      await hold(owner, ...WITHOUT_REPLACE);
      await world.endFirstImporter(world.A);
      await recoverImport(world, r.s.planBox);
      await r.work();

      await expect(stored("status, importing_stopped")).resolves.toEqual({
        status: "stopped",
        importing_stopped: "authority_lost",
      });
      expect(r.valueOf("Ana", "employer")).toBe("Southside");
    });

    it("files possible duplicates after the end although the right is gone since", async () => {
      const { world, r, owner, hold } = await open();
      r.s.crm.emails.set("office@example.org", idOf("Holder"));

      const { id } = await r.plan([
        { first_name: "Ana", employer: "Northside", email: "" },
        {
          first_name: "New",
          employer: "Northside",
          email: "office@example.org",
        },
      ]);

      await r.decide(id, 3, "add_as_new");
      await r.replacing(id, "employer");
      await r.start(id);

      vi.spyOn(r.s.owners, "fileDuplicates").mockImplementationOnce(
        async () => {
          await hold(owner, ...WITHOUT_REPLACE);

          throw new Error("The review of duplicates is unavailable.");
        },
      );
      await expect(r.work()).rejects.toThrow();
      await expect(world.duplicates(id)).resolves.toEqual([]);

      await recoverImport(world, r.s.planBox);
      await r.work();
      await expect(world.duplicates(id)).resolves.toMatchObject([
        { row_number: 3, duplicate_kind: "possible_duplicate" },
      ]);
      expect(r.valueOf("Ana", "employer")).toBe("Northside");
    });

    it("stores the choice, the replaced fields, their numbers and the rights of the import", async () => {
      const { r, id, owner, choose, confirm, stored, read } = await open();

      const plans = async () => {
        const { rows } = await db.query(
          `select p.content::jsonb -> 'columnModes' as modes, p.content::jsonb #> '{use,replace}' as replaced, c.people
             from public.imports_migration_plan_revisions p
             join ${IMPORTS} i on i.id = p.import_id and i.plan_revision = p.revision
             join public.imports_migration_review_counts c
               on c.import_id = i.id and c.plan_revision = i.plan_revision and c.revision = i.revision
            where p.import_id = $1`,
          [id],
        );

        return rows[0] as unknown;
      };

      await expect(plans()).resolves.toEqual({
        modes: null,
        replaced: null,
        people: { new: 1, updates: 2, not_writable: 0 },
      });
      await expect(read()).resolves.toMatchObject({
        needs: RUN_NEEDS,
        replaces: null,
      });

      await choose("replace");
      await expect(stored("column_modes")).resolves.toEqual({
        column_modes: [{ column: 2, field: "employer", mode: "replace" }],
      });

      await r.checkAgain(id);
      await expect(plans()).resolves.toEqual({
        modes: [{ column: 2, mode: "replace" }],
        replaced: ["employer"],
        people: {
          new: 1,
          updates: 2,
          not_writable: 0,
          replaces: { employer: 2 },
        },
      });
      await expect(read()).resolves.toMatchObject({
        people: { new: 1, updates: 2 },
        needs: REPLACE_NEEDS,
        replaces: { employer: 2 },
      });

      await confirm();
      await expect(stored("acting_needs")).resolves.toEqual({
        acting_needs: REPLACE_NEEDS,
      });

      const { rows } = await db.query(
        `select step, actor_id, column_mode_choice from public.imports_migration_import_steps
          where import_id = $1 and (step = 'import_confirmed' or column_mode_choice is not null) order by revision`,
        [id],
      );

      expect(rows).toEqual([
        {
          step: "columns_confirmed",
          actor_id: owner.user,
          column_mode_choice: { planRevision: 1, column: 2, mode: "replace" },
        },
        {
          step: "import_confirmed",
          actor_id: owner.user,
          column_mode_choice: null,
        },
      ]);
    });

    it("keeps one choice of two people who choose at the same time", async () => {
      const { world, id, owner, hold, stored } = await open();
      const first = new pg.Client({ connectionString: url });
      const second = new pg.Client({ connectionString: url });
      const other = await addMember(db, world.A, { admin: true });
      await hold(other, ...WITHOUT_REPLACE, REPLACE);

      const { rows } = await db.query(
        `select revision, plan_revision from ${IMPORTS} where id = $1`,
        [id],
      );

      const [now] = z
        .array(z.object({ revision: z.number(), plan_revision: z.number() }))
        .parse(rows);

      const send =
        (member: Member, mode: string): Step =>
        async (client) =>
          await callAs(client, member, "set_data_import_column_mode", {
            p_tenant_id: world.A,
            p_operation_id: randomUUID(),
            p_import_id: id,
            p_expected_revision: now?.revision ?? 0,
            p_plan_revision: now?.plan_revision ?? 0,
            p_column: 2,
            p_mode: mode,
          });

      try {
        await Promise.all([first.connect(), second.connect()]);
        await expect(
          inOrder(
            { first, second, watcher: db },
            send(owner, "replace"),
            send(other, "ignore"),
          ),
        ).resolves.toMatchObject([
          { data: { outcome: "recorded" } },
          { data: { outcome: "changed_elsewhere" } },
        ]);
      } finally {
        await Promise.all([first.end(), second.end()]);
      }

      await expect(stored("column_modes")).resolves.toEqual({
        column_modes: [{ column: 2, field: "employer", mode: "replace" }],
      });
    }, 45_000);

    it("answers another organization as if the import didn't exist", async () => {
      const { world, choose, confirm } = await open();
      const theirs = world.staffOf(world.B);
      const own = { p_tenant_id: world.B };
      const nothing = { data: { outcome: "not_found" } };

      await expect(choose("replace", own, theirs)).resolves.toEqual(nothing);
      await expect(
        choose("replace", { ...own, p_import_id: randomUUID() }, theirs),
      ).resolves.toEqual(nothing);
      await expect(confirm(own, theirs)).resolves.toEqual(nothing);
    });

    it("tells a person who may only view neither the numbers nor the rights", async () => {
      const { world, r, id, hold, read, count } = await open();
      const viewer = await addMember(db, world.A, { admin: true });
      await hold(viewer, "imports.view");
      await r.replacing(id, "employer");

      const seen = await read(viewer);
      expect(seen).toMatchObject({ outcome: "found", people: { updates: 2 } });
      expect(Object.keys(seen)).not.toContain("replaces");
      expect(Object.keys(seen)).not.toContain("needs");
      await expect(count([], viewer)).resolves.toMatchObject({
        people: { new: 1, updates: 2, not_writable: 0 },
      });
      expect(JSON.stringify(await count([], viewer))).not.toContain("replaces");
      await expect(count([])).resolves.toMatchObject({
        people: { replaces: { employer: 2 } },
      });
    });

    it("keeps the numbers of the last check, for the same people and as long as those of this one", async () => {
      const { world, r, id, hold, read, confirm, stored } = await open();

      const [viewer, starter] = await Promise.all([
        addMember(db, world.A, { admin: true }),
        addMember(db, world.A, { admin: true }),
      ]);

      await hold(viewer, "imports.view");
      await hold(starter, "imports.view", "imports.run");
      await r.replacing(id, "employer");

      expect(JSON.stringify(await stored("replaced_counts"))).not.toContain(
        "replaces",
      );

      r.people.know("Ana", { employer: "Northside" });
      await r.checkAgain(id);

      const last = { replaces: { employer: 2 } };
      const one = { replaces: { employer: 1 } };

      await expect(stored("replaced_counts")).resolves.toMatchObject({
        replaced_counts: last,
      });

      for (const member of [undefined, starter]) {
        await expect(read(member)).resolves.toMatchObject({
          import: { replaced_counts: last },
          ...one,
        });
      }

      expect(JSON.stringify(await read(viewer))).not.toContain("replaces");

      await r.choose(id, "employer", "fill_empty");
      await expect(read()).resolves.toMatchObject({
        import: { replaced_counts: last },
      });
      await r.checkAgain(id);
      await expect(stored("replaced_counts")).resolves.toMatchObject({
        replaced_counts: one,
      });
      expect(JSON.stringify((await read()).import)).not.toContain("replaces");

      await r.replacing(id, "employer");
      await r.checkAgain(id);
      await expect(read()).resolves.toMatchObject({
        import: { replaced_counts: one },
        ...one,
      });
      await confirm();
      await expect(stored("replaced_counts")).resolves.toMatchObject({
        replaced_counts: one,
      });
      await expect(read()).resolves.toMatchObject({ replaces: null });
      expect(JSON.stringify((await read()).import)).not.toContain("replaces");
    });

    it("gives nobody the number after a Confirm that left out rows", async () => {
      const { r, id, confirm, read, count } = await open();
      await r.replacing(id, "employer");
      await expect(count(["phone"])).resolves.toMatchObject({
        people: { replaces: { employer: 2 } },
      });

      await expect(confirm({ p_omitted_rows: [3] })).resolves.toMatchObject({
        data: { outcome: "recorded" },
      });

      for (const leftOut of [[], ["phone"]]) {
        expect(JSON.stringify(await count(leftOut))).not.toContain("replaces");
      }

      await expect(read()).resolves.toMatchObject({
        people: null,
        needs: REPLACE_NEEDS,
        replaces: null,
      });
    });

    it("goes back only while no Replace is stored in any place", async () => {
      const { r, id, confirm } = await open();

      const rollback = migrationBody(
        "supabase/migrations/rollback_20270357366752_al2575_replace_values.sql",
      );

      const check = rollback.slice(
        rollback.indexOf("LOCK TABLE"),
        rollback.indexOf("$$;") + "$$;".length,
      );

      const steps = "public.imports_migration_import_steps";
      const plans = "public.imports_migration_plan_revisions";
      const NO_MODES = `update ${IMPORTS} set column_modes = null`;
      const NO_CHOICES = `update ${steps} set column_mode_choice = null`;
      const NO_PLANS = `delete from ${plans}`;

      const attempt = async (...without: readonly string[]) => {
        await db.query("begin");

        try {
          await db.query("set local session_replication_role = 'replica'");
          await withoutTriggers(db, [IMPORTS, steps, plans], async () => {
            for (const statement of without) {
              await db.query(statement);
            }
          });
          await db.query(check);

          return null;
        } catch (error) {
          return z
            .object({ code: z.string(), message: z.string() })
            .parse(error);
        } finally {
          await db.query("rollback");
        }
      };

      await expect(attempt()).resolves.toBeNull();
      await r.replacing(id, "employer");
      await confirm();

      await expect(attempt()).resolves.toEqual({
        code: "55000",
        message: "an import replaces values in a column",
      });
      await expect(attempt(NO_MODES)).resolves.toEqual({
        code: "55000",
        message: "an import has a recorded choice of Replace",
      });
      await expect(attempt(NO_MODES, NO_CHOICES)).resolves.toEqual({
        code: "55000",
        message: "a checked plan replaces values",
      });
      await expect(attempt(NO_MODES, NO_CHOICES, NO_PLANS)).resolves.toEqual({
        code: "55000",
        message: "a confirmed import needs the right to replace values",
      });
      await expect(
        attempt(
          NO_MODES,
          NO_CHOICES,
          NO_PLANS,
          `update ${IMPORTS} set acting_needs = '[{"key": "imports.run"}]'`,
        ),
      ).resolves.toBeNull();
    });
  });
}
