import { randomUUID } from "node:crypto";

import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { z } from "zod";

import { LEDGER } from "../issue-2547/database-world";
import { stage, toReview, turnOn } from "../issue-2557/harness";
import { peopleFile } from "../issue-2557/job-scenarios";
import {
  addBatch,
  addMember,
  callAs,
  codeOf,
  realWorld,
} from "../issue-2557/real-world";
import { dayFromNow, holding, holdOf } from "./hold-world";
import { storageDouble } from "./storage-double";
import {
  age,
  answersOf,
  countOf,
  editing,
  finishedImport,
  logOf,
  runsOf,
  sweeping,
  T,
} from "./sweep-world";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const TABLES = ["legal_holds", "legal_hold_releases", "storage_holds"];

describe.skipIf(!ADMIN_URL)("#2555 the Legal hold on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    await db.query("begin");
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    await db.end();
  });

  const setup = async () => {
    const world = await realWorld(db);
    await turnOn(world);
    await turnOn(world, world.B);
    const double = storageDouble();
    const sweeps = sweeping(db, world, double.storage);

    return {
      world,
      sweeps,
      double,
      holds: holding(db, world, sweeps, double.storage),
    };
  };

  const due = async (world: Awaited<ReturnType<typeof realWorld>>) => {
    const { id } = await finishedImport(world);
    await age(db, id, 31);

    return id;
  };

  const staged = async (importId: string) =>
    await countOf(db, T("staged_rows"), "import_id = $1", [importId]);

  const fileOf = async (importId: string) => {
    const { rows } = await db.query(
      `select file_id from ${T("imports")} where id = $1`,
      [importId],
    );

    return z.object({ file_id: z.string() }).parse(rows[0]).file_id;
  };

  const refusal = async (sql: string, values: unknown[] = []) => {
    await db.query("savepoint attempt");

    try {
      await db.query(sql, values);

      return "";
    } catch (error) {
      return codeOf(error);
    } finally {
      await db.query("rollback to savepoint attempt");
    }
  };

  const nextSweep = async ({ sweeps }: Awaited<ReturnType<typeof setup>>) => {
    await sweeps.nextDay();
    await sweeps.sweep();
  };

  describe("the guard", () => {
    it("keeps everything of the ministry while a hold stands, and deletes it after the release", async () => {
      const all = await setup();
      const { world, sweeps, holds } = all;
      const id = await due(world);
      await sweeps.startDeleting("run_staging");
      const { id: holdId } = holdOf(await holds.place());
      await sweeps.sweep();

      await expect(staged(id)).resolves.toBe(3);
      await expect(logOf(db, id)).resolves.toEqual([]);
      await expect(answersOf(db, id)).resolves.toEqual([
        "would_delete",
        "held",
      ]);
      await expect(runsOf(db, world.A)).resolves.toMatchObject([
        {},
        { state: "finished", due_count: 0, kept_count: 1, deleted_count: 0 },
      ]);

      await holds.release(holdId);
      await nextSweep(all);
      await expect(staged(id)).resolves.toBe(0);
      await expect(logOf(db, id)).resolves.toHaveLength(1);
    });

    it("keeps one import under a hold on that import, and no other", async () => {
      const { world, sweeps, holds } = await setup();
      const kept = await due(world);
      const other = await due(world);
      await sweeps.startDeleting("run_staging");
      await holds.placeOn(kept);
      await sweeps.sweep();

      await expect(staged(kept)).resolves.toBe(3);
      await expect(staged(other)).resolves.toBe(0);
    });

    it("keeps what comes after the hold on the ministry was placed", async () => {
      const { world, sweeps, holds } = await setup();
      await holds.place();
      const later = await due(world);
      const s = stage(world);
      const draft = await toReview(s, peopleFile(2), 1);
      await age(db, draft.id, 15);
      await sweeps.startDeleting("run_staging", "import_draft");
      await sweeps.sweep();

      await expect(staged(later)).resolves.toBe(3);
      await expect(
        countOf(db, T("imports"), "id = $1", [draft.id]),
      ).resolves.toBe(1);
      await expect(answersOf(db, draft.id)).resolves.toEqual(["held"]);
    });

    it("needs every hold over an import to be released", async () => {
      const all = await setup();
      const { world, sweeps, holds } = all;
      const id = await due(world);
      const first = holdOf(await holds.place());
      const second = holdOf(await holds.placeOn(id));
      await sweeps.startDeleting("run_staging");

      await holds.release(first.id);
      await sweeps.sweep();
      await expect(staged(id)).resolves.toBe(3);

      await holds.release(second.id);
      await nextSweep(all);
      await expect(staged(id)).resolves.toBe(0);
    });

    it("leaves another ministry alone", async () => {
      const { world, sweeps, holds } = await setup();
      const id = await due(world);
      await holds.as(world.B).place();
      await sweeps.startDeleting("run_staging");
      await sweeps.sweep();

      await expect(staged(id)).resolves.toBe(0);
    });

    it("holds against the closure of the ministry", async () => {
      const all = await setup();
      const { world, sweeps, holds } = all;
      const { id } = await finishedImport(world);
      await sweeps.startDeleting("run_staging");
      await holds.place();
      await db.query(
        "create or replace function private.imports_tenant_closed_at(p_tenant_id uuid) returns timestamptz language sql stable set search_path = '' as $$ select now() - interval '31 days' $$",
      );
      await sweeps.sweep();

      await expect(staged(id)).resolves.toBe(3);
      await expect(answersOf(db, id)).resolves.toEqual(["held"]);
    });

    it("does not end when the review date passes", async () => {
      const { world, sweeps, holds } = await setup();
      const id = await due(world);
      const { id: holdId } = holdOf(await holds.place());
      await editing(db, ["legal_holds"], async () => {
        await db.query(
          `update ${T("legal_holds")} set review_on = current_date - 400 where id = $1`,
          [holdId],
        );
      });
      await sweeps.startDeleting("run_staging");
      await sweeps.sweep();

      await expect(staged(id)).resolves.toBe(3);
      await expect(holds.list()).resolves.toMatchObject([
        { id: holdId, released: null },
      ]);
    });

    it("keeps prior values past their date and moves no date", async () => {
      const { world, sweeps, holds } = await setup();
      const { id } = await finishedImport(world);
      await holds.placeOn(id);
      await db.query(`
        create or replace function tenant_guard.list_sweep_artifacts(p_tenant_id uuid, p_source text, p_after uuid, p_limit integer, p_only uuid)
        returns table (artifact_id uuid, artifact_class public.imports_migration_retention_class, needed_classes text[], due_at timestamptz, kept_because text)
        language sql volatile set search_path = ''
        as $$ select i.id, 'reversal_prior_values'::public.imports_migration_retention_class, array['reversal_prior_values'],
                     private.imports_deletion_date('reversal_prior_values',
                       '{"reversal_window_ends_at": "2026-01-01T00:00:00Z", "reversal_running": false}'), null::text
                from public.imports_migration_imports i
               where i.tenant_id = p_tenant_id and p_after is null and (p_only is null or i.id = p_only) $$;`);
      await sweeps.sweep();

      const { rows } = await db.query(
        `select artifact_class, answer, due_at from ${T("sweep_findings")} where artifact_id = $1`,
        [id],
      );

      expect(rows).toEqual([
        {
          artifact_class: "reversal_prior_values",
          answer: "held",
          due_at: new Date("2026-01-01T00:00:00Z"),
        },
      ]);
    });

    it("stops a deletion that has begun, and the hold says so", async () => {
      const { world, sweeps, holds } = await setup();
      const { id } = await finishedImport(world, 5);
      await age(db, id, 31);
      await sweeps.startDeleting("run_staging");
      const { rpc } = sweeps.work;
      const placed: Awaited<ReturnType<typeof holds.place>>[] = [];
      let pieces = 0;

      sweeps.beforeCalls(async (name) => {
        if (name === "delete_import_sweep_artifact") {
          pieces += 1;

          if (pieces === 2) {
            placed.push(await holds.placeOn(id));
          }
        }
      });
      Object.assign(sweeps.work, {
        rpc: async (name: string, args: Parameters<typeof rpc>[1]) =>
          await rpc(name, "p_piece" in args ? { ...args, p_piece: 2 } : args),
      });
      await sweeps.sweep();

      expect(placed).toMatchObject([
        { hold: { partlyDeleted: 1, alreadyDeleted: 0 } },
      ]);
      await expect(staged(id)).resolves.toBeGreaterThan(0);
      await expect(logOf(db, id)).resolves.toEqual([]);
      await expect(answersOf(db, id)).resolves.toEqual([
        "would_delete",
        "to_delete",
        "partly_deleted",
        "held",
      ]);
      await expect(holds.list()).resolves.toMatchObject([
        { classes: { run_staging: 1 }, partlyDeleted: 1 },
      ]);
    });

    it("says what was already deleted when the hold came", async () => {
      const { world, sweeps, holds } = await setup();
      const id = await due(world);
      await sweeps.startDeleting("run_staging");
      await sweeps.sweep();

      await expect(holds.placeOn(id)).resolves.toMatchObject({
        outcome: "recorded",
        hold: { classes: {}, alreadyDeleted: 1, partlyDeleted: 0 },
      });
    });
  });

  describe("placing and releasing", () => {
    it("records who, when, why and until when to look again", async () => {
      const { world, holds } = await setup();
      const operationId = randomUUID();
      const given = { operationId, reason: "audit", reviewOn: dayFromNow(30) };
      const placed = await holds.place(given);

      expect(placed).toMatchObject({
        outcome: "recorded",
        hold: {
          id: operationId,
          scope: "ministry",
          importId: null,
          reason: "audit",
          reviewOn: dayFromNow(30),
          placedAs: "member",
          released: null,
        },
      });
      await expect(holds.place(given)).resolves.toMatchObject({
        outcome: "existing",
        hold: { id: operationId },
      });
      await expect(
        holds.place({ ...given, reason: "regulator" }),
      ).resolves.toMatchObject({ code: "request_refused" });

      const { rows } = await db.query(
        `select placed_by, placed_at > now() - interval '1 hour' as dated from ${T("legal_holds")} where tenant_id = $1`,
        [world.A],
      );

      expect(rows).toEqual([
        { placed_by: world.staffOf(world.A).user, dated: true },
      ]);
      await expect(
        countOf(db, LEDGER, "subject_type = 'import_legal_hold'"),
      ).resolves.toBe(1);
    });

    it("needs a review date after today where the ministry is", async () => {
      const { world, holds } = await setup();

      const { rows } = await db.query(
        `select (now() at time zone default_timezone)::date::text as today,
                ((now() at time zone default_timezone)::date + 1)::text as tomorrow
           from public.tenants where id = $1`,
        [world.A],
      );

      const { today, tomorrow } = z
        .object({ today: z.string(), tomorrow: z.string() })
        .parse(rows[0]);

      await expect(holds.place({ reviewOn: today })).resolves.toMatchObject({
        code: "review_date_passed",
      });
      await expect(holds.place({ reviewOn: tomorrow })).resolves.toMatchObject({
        outcome: "recorded",
      });
    });

    it("refuses in the database what the command lets nobody send", async () => {
      const { world, holds } = await setup();

      const call = async (args: Record<string, string | null>) =>
        await world.backend({ staffOf: world.A }, "place_import_legal_hold", {
          p_tenant_id: world.A,
          p_operation_id: randomUUID(),
          p_scope: "ministry",
          p_import_id: null,
          p_reason: "audit",
          p_review_on: dayFromNow(30),
          ...args,
        });

      await expect(call({ p_reason: null })).resolves.toMatchObject({
        code: "22023",
      });
      await expect(call({ p_review_on: null })).resolves.toMatchObject({
        code: "22023",
      });
      await expect(call({ p_scope: null })).resolves.toMatchObject({
        code: "22023",
      });
      await expect(call({ p_scope: "import" })).resolves.toMatchObject({
        code: "22023",
      });
      await expect(call({ p_reason: "Ana Reyes" })).resolves.toMatchObject({
        code: "23514",
      });
      await expect(call({ p_review_on: "infinity" })).resolves.toMatchObject({
        code: "23514",
      });
      await expect(holds.list()).resolves.toEqual([]);
    });

    it("finds no import and no hold of another ministry", async () => {
      const { world, holds } = await setup();
      const id = await due(world);
      const { id: holdId } = holdOf(await holds.place());
      const others = holds.as(world.B);

      await expect(others.placeOn(id)).resolves.toMatchObject({
        code: "import_not_found",
      });
      await expect(others.release(holdId)).resolves.toMatchObject({
        code: "hold_not_found",
      });
      await expect(others.list()).resolves.toEqual([]);
      await expect(
        world.backend({ staffOf: world.B }, "list_import_legal_holds", {
          p_tenant_id: world.A,
        }),
      ).resolves.toMatchObject({ code: "42501" });
    });

    it("releases once, for one reason", async () => {
      const { holds } = await setup();
      const { id } = holdOf(await holds.place());
      const operationId = randomUUID();

      await expect(holds.release(id, { operationId })).resolves.toMatchObject({
        outcome: "recorded",
        hold: { released: { reason: "matter_ended", releasedAs: "member" } },
      });
      await expect(holds.release(id, { operationId })).resolves.toMatchObject({
        outcome: "existing",
      });
      await expect(holds.release(id)).resolves.toMatchObject({
        code: "changed_elsewhere",
      });
    });

    it("lets only the side that placed a hold release it", async () => {
      const { world, sweeps, holds } = await setup();
      const id = await due(world);
      await holds.asym.place(id);
      const own = holdOf(await holds.place());

      const asyms = (await holds.list()).find(
        ({ placedAs }) => placedAs === "asym_legal",
      );

      expect(asyms).toMatchObject({ reason: "regulator", importId: id });
      await expect(holds.release(asyms?.id ?? "")).resolves.toMatchObject({
        code: "hold_placed_by_others",
      });
      await expect(holds.asym.release(own.id)).resolves.toEqual({
        outcome: "placed_by_others",
      });

      await holds.release(own.id);
      await sweeps.startDeleting("run_staging");
      await sweeps.sweep();
      await expect(staged(id), "Asym's hold still stands").resolves.toBe(3);
      await expect(holds.asym.release(asyms?.id ?? "")).resolves.toMatchObject({
        outcome: "recorded",
      });
    });

    it("lets no direct change release, shorten or narrow a hold", async () => {
      const { world, sweeps, holds } = await setup();
      const id = await due(world);
      await sweeps.sweep();
      const placed = await holds.placeOn(id);
      await holds.work(placed);
      await holds.release(holdOf(placed).id);

      for (const sql of [
        `update ${T("legal_holds")} set review_on = current_date`,
        `update ${T("legal_holds")} set scope = 'import', import_id = '${randomUUID()}'`,
        `delete from ${T("legal_holds")}`,
        `update ${T("legal_hold_releases")} set reason_code = 'replaced'`,
        `delete from ${T("legal_hold_releases")}`,
        `update ${T("storage_holds")} set step = 'removed'`,
        `delete from ${T("storage_holds")}`,
        ...TABLES.map((table) => `truncate ${T(table)} cascade`),
      ]) {
        await expect(refusal(sql), sql).resolves.toBe("23514");
      }
    });

    it("lists identifiers, scopes, classes, counts and dates, and nothing from a file", async () => {
      const { world, holds } = await setup();
      const id = await due(world);
      holdOf(await holds.placeOn(id));
      const listed = await holds.list();

      expect(listed).toHaveLength(1);
      expect(Object.keys(listed[0] ?? {}).sort()).toEqual([
        "alreadyDeleted",
        "classes",
        "files",
        "filesPending",
        "id",
        "importId",
        "partlyDeleted",
        "placedAs",
        "placedAt",
        "reason",
        "released",
        "reviewOn",
        "scope",
      ]);

      for (const word of ["Ana1", "Reyes", "example.org", "First", ".csv"]) {
        expect(JSON.stringify(listed)).not.toContain(word);
      }
    });
  });

  describe("the hold on the stored files", () => {
    it("is pending until storage confirms it, and then covers the file", async () => {
      const { world, holds, double } = await setup();
      const id = await due(world);
      const fileId = await fileOf(id);
      const placed = await holds.place();

      expect(holdOf(placed)).toMatchObject({ files: 1, filesPending: 1 });
      await holds.work(placed);
      expect(double.held(fileId)).toBe(true);
      await expect(holds.list()).resolves.toMatchObject([
        { files: 1, filesPending: 0 },
      ]);
    });

    it("stays pending when storage does not confirm, and the next sweep tries again", async () => {
      const all = await setup();
      const { world, sweeps, holds, double } = all;
      const id = await due(world);
      const other = await due(world);
      double.answers.appliesHolds = false;
      await holds.work(await holds.place());
      await sweeps.sweep();
      await expect(holds.list()).resolves.toMatchObject([
        { files: 2, filesPending: 2 },
      ]);

      double.answers.appliesHolds = true;
      await nextSweep(all);
      await expect(holds.list()).resolves.toMatchObject([
        { files: 2, filesPending: 0 },
      ]);
      expect(double.holdsOf(await fileOf(id))).toHaveLength(1);
      expect(double.holdsOf(await fileOf(other))).toHaveLength(1);
      await expect(
        countOf(db, T("storage_holds"), "step = 'wanted'"),
      ).resolves.toBe(2);
    });

    it("comes onto a file that is stored after the hold was placed", async () => {
      const { world, sweeps, holds, double } = await setup();
      await holds.work(await holds.place());
      const id = await due(world);
      await expect(holds.list()).resolves.toMatchObject([
        { files: 1, filesPending: 1 },
      ]);
      await sweeps.sweep();

      expect(double.held(await fileOf(id))).toBe(true);
    });

    it("goes away with the last hold over the file only", async () => {
      const { world, holds, double } = await setup();
      const id = await due(world);
      const fileId = await fileOf(id);
      const first = await holds.place();
      const second = await holds.placeOn(id);
      await holds.work(first);
      await holds.work(second);
      expect(double.holdsOf(fileId)).toHaveLength(1);

      await holds.work(await holds.release(holdOf(first).id));
      expect(double.held(fileId)).toBe(true);
      await holds.work(await holds.release(holdOf(second).id));
      expect(double.held(fileId)).toBe(false);
    });

    it("gets a new reference after a release, so an old removal can't undo it", async () => {
      const { world, holds, double } = await setup();
      const fileId = await fileOf(await due(world));
      const first = await holds.place();
      await holds.work(first);
      const [old] = double.holdsOf(fileId);
      double.answers.removesHolds = false;
      await holds.work(await holds.release(holdOf(first).id));
      await holds.work(await holds.place());

      expect(double.holdsOf(fileId)).toHaveLength(2);
      double.answers.removesHolds = true;
      await holds.work(await holds.place());
      expect(double.holdsOf(fileId)).toHaveLength(1);
      expect(double.holdsOf(fileId)).not.toContain(old);
    });

    it("is taken off again when the release came while storage was applying it", async () => {
      const { world, holds, double } = await setup();
      const fileId = await fileOf(await due(world));
      const placed = await holds.place();
      const { applyHold } = double.storage;
      let released: Awaited<ReturnType<typeof holds.release>> | undefined;

      Object.assign(double.storage, {
        applyHold: async (...args: Parameters<typeof applyHold>) => {
          await applyHold(...args);

          if (released === undefined) {
            released = await holds.release(holdOf(placed).id);
            double.answers.removesHolds = false;
            await holds.work(released);
            double.answers.removesHolds = true;
          }
        },
      });
      await holds.work(placed);

      expect(double.held(fileId)).toBe(false);
      await expect(
        countOf(db, T("storage_holds"), "step = 'removed'"),
      ).resolves.toBe(1);
    });

    it("goes through more files than fit on a page, each once", async () => {
      const { world, holds, double } = await setup();
      const id = await due(world);
      await editing(db, ["imports"], async () => {
        await db.query(
          `insert into ${T("imports")} (tenant_id, environment, id, kind, name, created_by, file_id, file_name, file_type, file_bytes, retention_class, status)
         select tenant_id, environment, gen_random_uuid(), kind, 'x', created_by, gen_random_uuid(), file_name, file_type, file_bytes, 'import_draft', 'checking_file'
           from ${T("imports")}, generate_series(1, 120) where id = $1`,
          [id],
        );
      });
      await holds.work(await holds.place());

      expect(double.storage.applyHold).toHaveBeenCalledTimes(121);
      await expect(holds.list()).resolves.toMatchObject([
        { files: 121, filesPending: 0 },
      ]);
    }, 60_000);

    it("is no work for anybody without the lease of a job, and none for another ministry", async () => {
      const { world, sweeps, holds } = await setup();
      await due(world);
      const placed = await holds.as(world.B).place();
      await holds.work(placed);
      await expect(
        countOf(db, T("storage_holds"), "tenant_id = $1", [world.A]),
      ).resolves.toBe(0);

      const request =
        placed.outcome === "refused" ? "" : (placed.requestId ?? "");

      await expect(
        sweeps.work.rpc("plan_import_storage_holds", {
          p_dispatch_request_id: request,
          p_fencing_token: 1,
          p_offset: 0,
          p_limit: 50,
        }),
      ).resolves.toMatchObject({ code: "55000" });
      await expect(
        sweeps.work.rpc("record_import_storage_hold", {
          p_dispatch_request_id: request,
          p_fencing_token: 1,
          p_storage_hold_id: randomUUID(),
          p_step: "applied",
        }),
      ).resolves.toMatchObject({ code: "55000" });
    });
  });

  describe("the purge of the first importer", () => {
    const batch = async (
      world: Awaited<ReturnType<typeof realWorld>>,
      tenantId = world.A,
    ) => {
      const id = await addBatch(db, world.staffOf(tenantId), {
        state: "committed",
        phase: null,
      });

      await db.query(
        "update private.import_batches set purge_at = now() - interval '1 day' where id = $1",
        [id],
      );

      return id;
    };

    const ask = async (sql: string, values: unknown[]) => {
      await db.query("select set_config('app.current_tenant_id', '', true)");
      await db.query("set local role service_role");

      const { rows } = await db.query(sql, values);

      await db.query("reset role");

      return z.array(z.record(z.string(), z.json())).parse(rows);
    };

    const CLAIM = "select tenant_guard.claim_import_purge($1, $2) as claim";
    const CHUNK = "select tenant_guard.purge_import_chunk($1, $2, $3, null)";

    const refusedClaim = async (tenantId: string, batchId: string) => {
      await db.query("select set_config('app.current_tenant_id', '', true)");
      await db.query("set local role service_role");
      const code = await refusal(CLAIM, [tenantId, batchId]);
      await db.query("reset role");

      return code;
    };

    it("claims no batch while a hold on the ministry stands", async () => {
      const { world, holds } = await setup();
      const id = await batch(world);
      const { id: holdId } = holdOf(await holds.place());
      await expect(refusedClaim(world.A, id)).resolves.toBe("P2555");

      await holds.release(holdId);
      await expect(ask(CLAIM, [world.A, id])).resolves.toMatchObject([
        { claim: { batch_id: id } },
      ]);
    });

    it("passes over a ministry under a hold, however many batches it has, and goes on with the next", async () => {
      const { world, holds } = await setup();
      await db.query("update private.import_purge_settings set deletes = true");
      await db.query(
        "update private.import_batches set held = true where not held",
      );

      for (let made = 0; made < 12; made += 1) {
        await batch(world);
      }

      const NEXT = "select public.claim_import_purge() as claim";
      await holds.place();
      await expect(ask(NEXT, [])).resolves.toEqual([{ claim: null }]);

      const other = await batch(world, world.B);
      await expect(ask(NEXT, [])).resolves.toMatchObject([
        { claim: { batch_id: other } },
      ]);
    });

    it("deletes no rows of a batch it had claimed before the hold", async () => {
      const { world, holds } = await setup();
      const id = await batch(world);

      const [row] = await ask(CLAIM, [world.A, id]);

      const { claim } = z
        .object({ claim: z.object({ attempt: z.number() }) })
        .parse(row);

      const { id: holdId } = holdOf(await holds.place());

      await db.query("set local role service_role");
      await expect(refusal(CHUNK, [world.A, id, claim.attempt])).resolves.toBe(
        "40001",
      );
      await db.query("reset role");

      await holds.release(holdId);
      await ask(CHUNK, [world.A, id, claim.attempt]);
      await expect(
        countOf(
          db,
          "private.import_batches",
          "id = $1 and purged_at is not null",
          [id],
        ),
      ).resolves.toBe(1);
    });

    it("goes on under a hold on one import and under a hold on another ministry", async () => {
      const { world, holds } = await setup();
      const imported = await due(world);
      const id = await batch(world);
      await holds.placeOn(imported);
      await holds.as(world.B).place();

      await expect(ask(CLAIM, [world.A, id])).resolves.toMatchObject([
        { claim: { batch_id: id } },
      ]);
    });
  });

  describe("who reaches it", () => {
    it("gives no client role a table, and only two kinds of caller a function", async () => {
      const { rows } = await db.query(
        `select r.role, c.relname
           from unnest(array['anon', 'authenticated', 'service_role']) r (role)
          cross join pg_class c
          where c.relname = any ($1) and has_table_privilege(r.role, c.oid, 'select, insert, update, delete, truncate')`,
        [TABLES.map((name) => `imports_migration_${name}`)],
      );

      expect(rows).toEqual([]);

      const { rows: callable } = await db.query(
        `select r.role, string_agg(p.oid::regproc::text, ', ' order by p.oid::regproc::text) as names
           from unnest(array['anon', 'authenticated', 'service_role']) r (role)
           join pg_proc p on p.prosrc ~ 'legal_hold|storage_hold'
            and p.prosrc !~ 'import_batches'
            and has_function_privilege(r.role, p.oid, 'execute')
          group by 1 order by 1`,
      );

      expect(callable).toEqual([
        {
          role: "authenticated",
          names:
            "list_import_legal_holds, place_import_legal_hold, release_import_legal_hold, tenant_guard.list_import_legal_holds, tenant_guard.place_import_legal_hold, tenant_guard.release_import_legal_hold",
        },
        {
          role: "service_role",
          names:
            "plan_import_storage_holds, record_import_storage_hold, tenant_guard.delete_import_sweep_artifact, tenant_guard.plan_import_storage_holds, tenant_guard.record_import_storage_hold",
        },
      ]);
    });

    it("gives Asym's legal role no way in yet", async () => {
      const { rows } = await db.query(
        `select p.oid::regproc::text as name from pg_proc p
          where p.prosrc ~ 'asym_legal' order by 1`,
      );

      expect(rows).toEqual([]);
    });

    it("refuses a member without the right, a former member and an operator", async () => {
      const { world } = await setup();
      const donor = await addMember(db, world.A, { kind: "donor" });

      const former = await addMember(db, world.A, {
        admin: true,
        active: false,
      });

      const plain = await addMember(db, world.A);

      for (const member of [donor, former, plain, world.operatorId]) {
        for (const [name, args] of [
          ["list_import_legal_holds", { p_tenant_id: world.A }],
          [
            "place_import_legal_hold",
            {
              p_tenant_id: world.A,
              p_operation_id: randomUUID(),
              p_scope: "ministry",
              p_import_id: null,
              p_reason: "audit",
              p_review_on: dayFromNow(30),
            },
          ],
          [
            "release_import_legal_hold",
            {
              p_tenant_id: world.A,
              p_operation_id: randomUUID(),
              p_hold_id: randomUUID(),
              p_reason: "replaced",
            },
          ],
        ] as const) {
          await expect(callAs(db, member, name, args)).resolves.toMatchObject({
            code: "42501",
          });
        }
      }
    });

    it("carries identifiers only on the ledger and in what the job says", async () => {
      const { world, sweeps, holds, double } = await setup();
      await due(world);
      double.answers.refuses = true;
      await holds.work(await holds.place());

      const { rows } = await db.query(
        `select product_area, workflow_name, context from ${LEDGER} where subject_type = 'import_legal_hold'`,
      );

      expect(rows).toEqual([
        {
          product_area: "imports-migration",
          workflow_name: "workflows/chunk.requested",
          context: { planRevision: 1, chunk: 1 },
        },
      ]);
      expect(sweeps.telemetry.written()).not.toMatch(
        /Ana1|Reyes|litigation|\.csv/,
      );
    });
  });
});
