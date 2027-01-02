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

import { catalogOf } from "../issue-1133/support-assignment-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { value } from "../issue-2683/identity-harness";
import {
  addWorker,
  eraseWorker,
  publicationWorld,
  sqlOf,
} from "./erased-publication-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 and AL-2683: the marks of erased names go back",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    beforeEach(() => db.query("BEGIN"));

    afterEach(() => db.query("ROLLBACK"));

    afterAll(() => db.end());

    const run = async (rollback: boolean) => {
      await db.query(sqlOf(rollback));
      await db.query("RESET search_path");
    };

    const guards = async () =>
      await value(
        db,
        `array_agg(t.tgrelid::regclass || ' ' || pg_get_triggerdef(t.oid) ORDER BY t.tgrelid::regclass::text)
           FROM pg_trigger AS t WHERE t.tgname = 'refuse_erased_names'`,
      );

    it("and forward again to the same functions, tables, guards and grants", async () => {
      const before = await catalogOf(db);
      const guarded = await guards();
      await run(true);
      await expect(guards()).resolves.toBeNull();

      const old = await catalogOf(db);
      expect(JSON.stringify(old)).not.toContain("erased_name");
      await run(false);
      await expect(catalogOf(db)).resolves.toEqual(before);
      await expect(guards()).resolves.toEqual(guarded);
    });

    it("but not once a worker was erased, even one whose name left no mark", async () => {
      const { A, admin } = await publicationWorld(db);

      const { party } = await addWorker(db, A, {
        display: "Madonna",
        alias: "Birch",
      });

      await eraseWorker(db, admin, party);
      await expect(
        value(
          db,
          "count(*)::int FROM private.erased_name_marks WHERE tenant_id = $1",
          [A.tenant],
        ),
      ).resolves.toBe(0);
      await expect(run(true)).rejects.toMatchObject({
        code: "55000",
        message: "A worker was erased. Keep this migration and fix forward.",
      });
    });

    it("and not forward after a worker was erased without it, over a second run, or over a changed check", async () => {
      await db.query("SAVEPOINT again");
      await expect(run(false)).rejects.toThrow("already exists");
      await db.query("ROLLBACK TO SAVEPOINT again");

      await run(true);
      await db.query("SAVEPOINT without");
      const { A, admin } = await publicationWorld(db);
      const { party } = await addWorker(db, A, { display: "Ana Kestrel" });
      await eraseWorker(db, admin, party);
      await expect(run(false)).rejects.toMatchObject({
        code: "55000",
        message:
          "A worker was erased before names were marked. Check that organization's drafts and releases by hand first.",
      });
      await db.query("ROLLBACK TO SAVEPOINT without");

      await db.query(
        `DO $$ BEGIN EXECUTE replace(
           pg_get_functiondef('private.screen_publish_withheld_names(uuid,text,jsonb,jsonb)'::regprocedure),
           'screened_line_names_any(e.line, v_names)', 'screened_line_names_any(v_names, e.line)'); END $$`,
      );
      await expect(run(false)).rejects.toThrow(
        "Unexpected definition of private.screen_publish_withheld_names(uuid,text,jsonb,jsonb)",
      );
    });

    it("opens no door of the erase command", async () => {
      const doors = async () =>
        await value(
          db,
          `jsonb_object_agg(p.oid::regprocedure, p.proacl::text)
             FROM pg_proc AS p WHERE p.proname = 'erase_person'`,
        );

      const open = await doors();
      await run(true);
      await expect(doors()).resolves.toEqual(open);
    });
  },
);
