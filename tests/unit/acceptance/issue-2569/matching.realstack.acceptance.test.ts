import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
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

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { asService, asServiceWithin } from "../issue-2547/database-world";
import { drain } from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  readImport,
  stage,
  saved,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
  pressConfirm,
} from "../issue-2557/harness";
import {
  codeOf,
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { describeSameFile } from "./same-file-scenarios";
import { describeMatching } from "./matching-scenarios";
import { boundSources, COLUMNS, directory, FIELDS, fileOf } from "./people";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const DUPLICATES = "public.imports_migration_row_duplicates";
const IMPORTS = "public.imports_migration_imports";
const STAGED = "public.imports_migration_staged_rows";
const SOURCE = { name: "SiteStacker" };

const FILE = fileOf(
  "Ana,Reyes,ana@example.org,D-1",
  "Ben,Okoro,ben@example.org,D-2",
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2569: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2569 matching on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  const counted: Record<string, number>[] = [];

  const makeWorld = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);

    return world;
  };

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    counted.push(await committedRows(db));
  });

  afterEach(async () => {
    for (const world of worlds.splice(0)) {
      await removeWorld(db, world);
    }

    const left = await committedRows(db);

    if (!isDeepStrictEqual(left, counted.at(-1))) {
      throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
    }
  });

  afterAll(async () => {
    await db.end();
  });

  describeMatching("the shared scenarios", makeWorld);
  describeSameFile("same file", makeWorld);

  const started = async () => {
    const world = await makeWorld();
    await turnOn(world);
    const bindings = boundSources();
    const s = stage(world, undefined, bindings);
    s.offer(FIELDS);
    const known = directory(s);
    const other = known.add("Benedict", "ben@example.org");
    const calls: JsonObject[] = [];

    const review = async () => await toReview(s, FILE, 1, COLUMNS, SOURCE);

    const confirm = async (importId: string) => {
      const confirmed = await pressConfirm(s, importId, { planRevision: 1 });

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("The import did not start");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);
    };

    const job = createPeopleImportJob({
      owners: s.owners,
      sources: bindings.sources,
      access: s.ports.access,
      registry: REGISTRY,
    });

    const run = async (work: WorkflowWorld = world.work) =>
      await drain(work, job, s.planBox);

    const addBoth = async (choice = "add_as_new") => {
      const { id } = await review();

      const decided = await s.commands.decideRow(s.caller(), {
        operationId: randomUUID(),
        importId: id,
        planRevision: 1,
        row: 3,
        seenDecision: null,
        choice,
      });

      expect(decided.outcome).toBe("recorded");
      await confirm(id);

      return id;
    };

    const during = (
      name: string,
      act: (args: JsonObject) => Promise<void>,
    ): WorkflowWorld => ({
      ...world.work,
      rpc: async (called, args) => {
        if (called === name) {
          calls.push(args);
          await act(args);
        }

        return await world.work.rpc(called, args);
      },
    });

    return { world, s, bindings, other, review, addBoth, run, during };
  };

  const refusedWith = async (act: () => Promise<object>) => {
    await db.query("begin");

    try {
      await act();

      return "accepted";
    } catch (error) {
      return codeOf(error);
    } finally {
      await db.query("rollback");
    }
  };

  const namespaceIn = async (world: RealWorld, tenant: string) => {
    const answer = await world.backend(
      { staffOf: tenant },
      "register_imports_source_namespace",
      {
        p_tenant_id: tenant,
        p_source_system: "elsewhere",
        p_installation: "main",
        p_mode: "live",
      },
    );

    return z
      .object({ data: z.object({ namespace: z.object({ id: z.string() }) }) })
      .parse(answer).data.namespace.id;
  };

  it("leaves one person and one binding for each source ID when a file is imported twice", async () => {
    const { s, bindings, review, addBoth, run } = await started();
    await addBoth();
    await run();
    const bound = bindings.saved();

    const { id } = await review();

    expect(id).toEqual(expect.any(String));
    expect(new Set(s.people.values()).size).toBe(2);
    expect(bindings.saved()).toEqual(bound);
    expect(
      bound.map(({ sourceId, bindingRole }) => [sourceId, bindingRole]),
    ).toEqual([
      ["D-1", "person_1"],
      ["D-2", "person_1"],
    ]);
  });

  it("takes only a source of the same organization, whoever asks", async () => {
    const { world, s } = await started();
    const foreign = await namespaceIn(world, world.B);
    const record = await toColumns(s, FILE, 1);

    await expect(
      refusedWith(
        async () =>
          await db.query(
            `update ${IMPORTS} set source_namespace_id = $2 where id = $1`,
            [record.id, foreign],
          ),
      ),
    ).resolves.toBe("23503");
  });

  it("keeps the source of a confirmed import as it was", async () => {
    const { world, s, addBoth } = await started();
    const id = await addBoth();
    const own = await namespaceIn(world, world.A);

    await expect(
      refusedWith(
        async () =>
          await db.query(
            `update ${IMPORTS} set source_namespace_id = $2, revision = revision + 1 where id = $1`,
            [id, own],
          ),
      ),
    ).resolves.not.toBe("accepted");
    expect(s.asked).toEqual([]);
  });

  it("lets nobody change, delete or clear what was filed", async () => {
    const { addBoth, run } = await started();
    const id = await addBoth();
    await run();

    for (const statement of [
      `update ${DUPLICATES} set duplicate_kind = 'likely_spouses' where import_id = '${id}'`,
      `delete from ${DUPLICATES} where import_id = '${id}'`,
      `truncate ${DUPLICATES}`,
    ]) {
      await expect(
        refusedWith(async () => await db.query(statement)),
        statement,
      ).resolves.not.toBe("accepted");
    }
  });

  it("keeps an answer whole: the three facts of a filing come together or not at all", async () => {
    const { world, addBoth, run } = await started();
    const id = await addBoth();
    await run();

    await expect(
      refusedWith(async () => {
        await db.query("set local session_replication_role = replica");

        return await db.query(
          `insert into ${DUPLICATES} (tenant_id, environment, import_id, row_number, duplicate_id, retention_class)
           values ($1, 'preview', $2, 9, gen_random_uuid(), 'run_evidence')`,
          [world.A, id],
        );
      }),
    ).resolves.toBe("23514");
  });

  it("takes an answer only for a row that was added after an uncertain match", async () => {
    const { world, addBoth, run, during } = await started();
    const id = await addBoth();
    const answers: unknown[] = [];

    await run(
      during("record_import_duplicates", async (args) => {
        for (const row of [2, 99]) {
          answers.push(
            await world.work.rpc("record_import_duplicates", {
              ...args,
              p_duplicates: [
                {
                  row_number: row,
                  duplicate_id: randomUUID(),
                  duplicate_kind: "possible_duplicate",
                  other_record_id: randomUUID(),
                },
              ],
            }),
          );
        }

        answers.push(
          await world.work.rpc("record_import_duplicates", {
            ...args,
            p_fencing_token: 99,
          }),
        );
      }),
    );

    expect(answers).toEqual([
      expect.objectContaining({ code: "22023" }),
      expect.objectContaining({ code: "22023" }),
      expect.objectContaining({ code: "55000" }),
    ]);
    await expect(world.duplicates(id)).resolves.toMatchObject([
      { row_number: 3 },
    ]);
  });

  it("gives a worker without a known request nothing", async () => {
    await makeWorld();

    const calls: readonly [string, JsonObject][] = [
      ["read_import_chunk_sources", {}],
      ["read_import_unfiled_duplicates", {}],
      ["record_import_duplicates", { p_duplicates: [] }],
    ];

    for (const [name, more] of calls) {
      await expect(
        asService(db, name, {
          p_dispatch_request_id: randomUUID(),
          p_fencing_token: 1,
          ...more,
        }),
      ).resolves.toEqual({ data: { outcome: "unknown_anchor" } });
    }
  });

  it("shows the filed duplicates only for the caller's own live assignment", async () => {
    const { world, addBoth, run, other } = await started();
    const id = await addBoth();
    await run();
    const own = world.assignmentOf(world.A);

    const ask = async (person: typeof own) =>
      await asService(db, "read_import_duplicates", {
        p_membership_id: person.assignmentId,
        p_actor_user_id: person.userId,
        p_import_id: id,
        p_rows: [2, 3],
      });

    await expect(ask(own)).resolves.toMatchObject({
      data: {
        outcome: "found",
        tenant_id: world.A,
        waiting: false,
        rows: [{ row: 3, other_record_id: other }],
      },
    });
    await expect(ask(world.assignmentOf(world.B))).resolves.toEqual({
      data: { outcome: "not_found" },
    });
    await expect(
      ask({ ...own, userId: world.assignmentOf(world.B).userId }),
    ).resolves.toMatchObject({ code: "42501" });
    await expect(
      ask({ ...own, assignmentId: randomUUID() }),
    ).resolves.toMatchObject({ code: "42501" });
    await world.endAssignment(world.A);
    await expect(ask(own)).resolves.toMatchObject({ code: "42501" });
  });

  it("lists the sources of one organization to its own staff only", async () => {
    const world = await makeWorld();
    const own = await namespaceIn(world, world.A);
    await namespaceIn(world, world.B);

    await expect(
      world.backend({ staffOf: world.A }, "list_imports_source_namespaces", {
        p_tenant_id: world.A,
      }),
    ).resolves.toMatchObject({ data: { namespaces: [{ id: own }] } });

    const crossed = await world.backend(
      { staffOf: world.A },
      "list_imports_source_namespaces",
      { p_tenant_id: world.B },
    );

    expect(crossed).toHaveProperty("code");
  });

  it("gives the source IDs and the decisions of a chunk to the import that holds it, and to nobody else", async () => {
    const { world, addBoth, run, during, other } = await started();
    await addBoth();
    const answers: unknown[] = [];

    await run(
      during("read_import_chunk_sources", async (args) => {
        answers.push(
          await world.work.rpc("read_import_chunk_sources", args),
          await world.work.rpc("read_import_chunk_sources", {
            ...args,
            p_fencing_token: 99,
          }),
        );
      }),
    );

    expect(answers).toEqual([
      {
        data: expect.objectContaining({
          rows: [
            {
              row: 2,
              source_id: "D-1",
              separate_from: null,
              chosen: false,
              address: null,
              repeats: null,
            },
            {
              row: 3,
              source_id: "D-2",
              separate_from: [other],
              chosen: false,
              address: null,
              repeats: null,
            },
          ],
        }) as unknown,
      },
      expect.objectContaining({ code: "55000" }),
    ]);
  });

  it.each([true, false])(
    "limits 501 matched rows only when writing Email is %s",
    async (email) => {
      const { s } = await started();
      const { id } = await toReview(s, FILE, 1, COLUMNS, SOURCE);
      await db.query("begin");

      try {
        await db.query(
          `insert into ${STAGED} (tenant_id,environment,import_id,plan_revision,row_number,position,planned,content,content_key,retention_class,file_source_id,record_id,record_revision,matched_by,match_planned,changes,address_key)
        select tenant_id,environment,import_id,plan_revision,n,n,'fill_in',jsonb_set(content,'{ordinal}',to_jsonb(n)),content_key,retention_class,'D-'||n,gen_random_uuid(),'r','source_id','fill_in',$2::jsonb,private.import_address_key('x@e.org')
        from ${STAGED} cross join generate_series(4,504) n where import_id=$1 and row_number=2`,
          [
            id,
            JSON.stringify([
              {
                field: email ? "email" : "last_name",
                kept: false,
                result: email ? "x@e.org" : "Reyes",
              },
            ]),
          ],
        );

        const link = async () =>
          await db.query(
            `select tenant_guard.link_address_slice(tenant_id,environment,id,plan_revision,null,'0','g',revision,gen_random_uuid()) as fits from ${IMPORTS} where id=$1`,
            [id],
          );

        await expect(link()).resolves.toMatchObject({
          rows: [{ fits: !email }],
        });
      } finally {
        await db.query("rollback");
      }
    },
  );

  const sameAddress = fileOf(
    "Ana,Lee,x@e.org,1",
    "Ben,Lee,x@e.org,2",
    "Cam,Yu,y@e.org,3",
  );

  it("binds a holder to the assigned person, plan, set and operation and refuses rollback", async () => {
    const { s, world } = await started();
    const { id, revision } = await toReview(s, sameAddress, 1, COLUMNS, SOURCE);

    const pick = async (
      tenant: string,
      operation = randomUUID(),
      row = 2,
      plan = 1,
    ) => {
      const { assignmentId, userId } = world.assignmentOf(tenant);

      return await asService(db, "decide_import_address_holder", {
        p_membership_id: assignmentId,
        p_actor_user_id: userId,
        p_operation_id: operation,
        p_import_id: id,
        p_plan_revision: plan,
        p_row_number: row,
        p_seen_revision: revision,
      });
    };

    await expect(pick(world.B)).resolves.toMatchObject({
      data: { outcome: "not_found" },
    });
    await expect(pick(world.A, randomUUID(), 4)).resolves.toMatchObject({
      data: { outcome: "changed_elsewhere" },
    });
    await expect(pick(world.A, randomUUID(), 2, 9)).resolves.toMatchObject({
      data: { outcome: "changed_elsewhere" },
    });
    const operation = randomUUID();
    await expect(pick(world.A, operation)).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });
    await expect(pick(world.A, operation)).resolves.toMatchObject({
      data: { outcome: "existing" },
    });
    await expect(pick(world.A, operation, 3)).resolves.toMatchObject({
      code: "22023",
    });

    const down = readFileSync(
      "supabase/migrations/rollback_20270357366905_al2569_same_file.sql",
      "utf-8",
    );

    await expect(
      refusedWith(
        async () =>
          await db.query(
            down.slice(down.indexOf("LOCK TABLE"), down.indexOf("END $$;") + 7),
          ),
      ),
    ).resolves.toBe("55000");
    await world.endAssignment(world.A);
    await expect(pick(world.A)).resolves.toMatchObject({ code: "42501" });
  });

  it("gives every row the same role across four checking chunk sizes", async () => {
    const { s } = await started();
    const { limits } = s.planJob;

    const content = fileOf(
      "Ana,Reyes,x@e.org,A",
      "Ben,Liu,x@e.org,B",
      "Ana,Reyes,y@e.org,A",
      "Ana,Liu,x@e.org,C",
      "Ana,Reyes,x@e.org,",
    );

    for (const chunkSize of [1, 2, 3, 5]) {
      const planJob = {
        ...s.planJob,
        limits: async (...asked: Parameters<typeof limits>) => ({
          ...(await limits(...asked)),
          chunkSize,
        }),
      };

      const { id } = await toReview(
        { ...s, planJob },
        content,
        1,
        COLUMNS,
        SOURCE,
      );

      const { rows } = await db.query(
        `select row_number, address_role, relation, related_row from ${STAGED} where import_id=$1 order by row_number`,
        [id],
      );

      expect(rows).toEqual([
        {
          row_number: 2,
          address_role: "open",
          relation: null,
          related_row: null,
        },
        {
          row_number: 3,
          address_role: "open",
          relation: null,
          related_row: null,
        },
        {
          row_number: 4,
          address_role: null,
          relation: "same_source_id",
          related_row: 2,
        },
        {
          row_number: 5,
          address_role: "open",
          relation: "possible_duplicate",
          related_row: 2,
        },
        {
          row_number: 6,
          address_role: null,
          relation: "same_person",
          related_row: 2,
        },
      ]);
    }
  }, 60_000);

  it("keeps the first word filter in agreement with People across random names", async () => {
    const { s } = await started();
    let seed = 571;

    const pick = (words: string[]) => {
      seed = (seed * 48_271) % 2_147_483_647;

      return words[seed % words.length] ?? "";
    };

    const given = [
      "Ana",
      "Ana María",
      "ANA",
      "Anabel",
      "Jo",
      "Jo Ann",
      "Zoé",
      "Zoé",
      "Ming",
      "Li",
      "李",
    ];

    const families = ["Liu", "de Jesús", "Ann Lee", "María", "Lee", "O'Neil"];

    const names = Array.from({ length: 120 }, (_, i) => {
      const first = pick(given);
      const family = pick(families);
      const other = i % 4 === 0 ? first : pick(given);

      return { first, family, other, last: pick(families) };
    });

    const content = fileOf(
      ...names.flatMap(({ first, family, other, last }, i) => [
        [first, family, `name${i}@e.org`, `A${i}`].join(","),
        [other, last, `name${i}@e.org`, `B${i}`].join(","),
      ]),
    );

    const { id } = await toReview(s, content, 1, COLUMNS, SOURCE);

    const { rows } = await db.query(
      `select s.row_number, s.relation from jsonb_array_elements($2::jsonb) with ordinality n(item,i)
      join ${STAGED} s on s.import_id=$1 and s.row_number=2*n.i+1
      where (s.relation is not null) is distinct from private.crm_first_name_agrees('person',concat_ws(' ',n.item->>'first',n.item->>'family'),n.item->>'other',n.item->>'last')`,
      [id, JSON.stringify(names)],
    );

    expect(rows).toEqual([]);

    const counts = await db.query(
      `select count(*) as total, count(relation) as linked from ${STAGED} where import_id=$1`,
      [id],
    );

    expect(counts.rows).toMatchObject([
      { total: "240", linked: expect.stringMatching(/^[1-9]/) as unknown },
    ]);
  }, 60_000);

  it("links 2100 rows in two slices and tolerates repeating the first step", async () => {
    const { s, world } = await started();

    const content = fileOf(
      ...Array.from(
        { length: 2100 },
        (_, i) => `Name${i},Li,team${Math.floor(i / 2)}@e.org,${i + 1}`,
      ),
    );

    const mapped = await toColumns(s, content, 1);

    const confirmed = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(mapped),
        columns: COLUMNS,
        source: SOURCE,
      }),
    );

    const { id } = await startCheck(s, target(confirmed));
    const answers: string[] = [];

    const checks: boolean[] = [];

    const snapshot = async () =>
      (
        await db.query<{
          row_number: number;
          address_role: string;
          address_revision: number;
          relation: string | null;
          related_row: number | null;
        }>(
          `select row_number,address_role,address_revision,relation,related_row from ${STAGED} where import_id=$1 and address_role is not null order by row_number`,
          [id],
        )
      ).rows;

    await drain(
      {
        ...world.work,
        rpc: async (name, args) => {
          const answer = await world.work.rpc(name, args);

          if (name === "finish_import_plan" && "data" in answer) {
            const { outcome } = z
              .object({ outcome: z.string() })
              .parse(answer.data);

            answers.push(outcome);

            if (outcome === "linking") {
              const before = await snapshot();
              checks.push(
                before.length > 0,
                before.length < 2100,
                isDeepStrictEqual(await world.work.rpc(name, args), answer),
                isDeepStrictEqual(await snapshot(), before),
              );
            }
          }

          return answer;
        },
      },
      s.planJob,
      s.planBox,
    );
    expect(answers).toEqual(["linking", "finished"]);
    expect(checks).toEqual([true, true, true, true]);
    await expect(snapshot()).resolves.toHaveLength(2100);
    const { assignmentId, userId } = world.assignmentOf(world.A);

    const counts = async (group: string) =>
      await asService(db, "read_import_review_records", {
        p_membership_id: assignmentId,
        p_actor_user_id: userId,
        p_import_id: id,
        p_plan_revision: 1,
        p_group: group,
        p_outcome: null,
      });

    const stored = await counts("needs_decision");
    expect(stored).toMatchObject({
      data: { records: [{ rows: 2100, address_open: true, related: false }] },
    });
    await db.query(
      "delete from public.imports_migration_review_counts where import_id=$1",
      [id],
    );
    await expect(counts("needs_decision")).resolves.toEqual(stored);
  }, 90_000);

  it("keeps the first ten comparisons fixed when a row needs its own decision", async () => {
    const { s } = await started();
    const id = randomUUID();
    s.answers.find = ({ row }) =>
      row === 4
        ? {
            found: "one_person",
            record: { id, revision: "r1", firstName: "differs" },
          }
        : { found: "nobody" };

    const { id: importId } = await toReview(
      s,
      fileOf(
        ...["A", "A", "B", "C", "D", "E", "F", "G", "H", "I", "Z", "Z"].map(
          (letter) => `Ana ${letter},Reyes,x@e.org,`,
        ),
      ),
      1,
      COLUMNS,
      SOURCE,
    );

    const rows = async () =>
      await db.query(
        `select row_number,relation,related_row from ${STAGED} where import_id=$1 order by row_number`,
        [importId],
      );

    const before = await rows();
    expect(before.rows.at(-1)).toEqual({
      row_number: 13,
      relation: null,
      related_row: null,
    });
    expect(before.rows[1]).toMatchObject({
      row_number: 3,
      relation: "same_person",
      related_row: 2,
    });
    await db.query(
      `select tenant_guard.link_address_slice(tenant_id,environment,id,plan_revision,null,'0','g',revision,gen_random_uuid()) from ${IMPORTS} where id=$1`,
      [importId],
    );
    expect((await rows()).rows).toEqual(before.rows);
  });

  const undoReview = async () => {
    const down = readFileSync(
      "supabase/migrations/rollback_20270357366711_al2569_review_and_filing.sql",
      "utf-8",
    );

    return await refusedWith(
      async () =>
        await db.query(
          down.slice(
            down.indexOf("LOCK TABLE"),
            down.indexOf("CREATE OR REPLACE"),
          ),
        ),
    );
  };

  it("keeps the reason for a lost filing right and releases the place", async () => {
    const { world, addBoth, run, during } = await started();
    const id = await addBoth();

    await run(
      during("read_import_unfiled_duplicates", async () => {
        await world.endAssignment(world.A);
      }),
    );

    await expect(
      db.query(
        `select filing_stopped, filing_given_up, tenant_guard.import_still_files_duplicates(tenant_id,id) as busy
         from ${IMPORTS} where id = $1`,
        [id],
      ),
    ).resolves.toMatchObject({
      rows: [
        {
          filing_stopped: "authority_lost",
          filing_given_up: true,
          busy: false,
        },
      ],
    });
    await expect(undoReview()).resolves.toBe("55000");
  });

  it("accepts only a person fitted to this row of the current plan", async () => {
    const { s, world, review, other } = await started();
    const second = randomUUID();
    const elsewhere = randomUUID();
    const foreign = world.personOf(world.B);
    s.answers.find = ({ values }) => ({
      found: "several_people",
      records: (values.some(({ value }) => value === "ben@example.org")
        ? [other, second]
        : [elsewhere, randomUUID()]
      ).map((id, index) => ({
        id,
        revision: `r${index + 1}`,
        firstName: "differs" as const,
      })),
    });
    const { id } = await review();
    const { assignmentId, userId } = world.assignmentOf(world.A);
    await checkRows(s, target(await readImport(s, id)));

    const choose = async (
      recordId: string | null,
      revision = 2,
      bulk = false,
    ) =>
      await asService(db, "decide_import_review_rows", {
        p_membership_id: assignmentId,
        p_actor_user_id: userId,
        p_operation_id: randomUUID(),
        p_import_id: id,
        p_plan_revision: revision,
        p_choice: "use_match",
        p_reason_code: "uncertain_match",
        p_rows: recordId === null ? [3] : [{ row: 3, record_id: recordId }],
        p_seen_decision: null,
        p_skip_changed: bulk,
      });

    await expect(
      asService(db, "read_import_review_records", {
        p_membership_id: assignmentId,
        p_actor_user_id: userId,
        p_import_id: id,
        p_plan_revision: 2,
        p_group: "needs_decision",
        p_outcome: null,
      }),
    ).resolves.toMatchObject({
      data: { records: [{ multiple: true }, { multiple: true }] },
    });

    const refused = { data: { outcome: "changed_elsewhere" } };
    await expect(choose(foreign)).resolves.toMatchObject(refused);
    await expect(choose(elsewhere)).resolves.toMatchObject(refused);
    await expect(choose(second, 1)).resolves.toMatchObject(refused);
    await expect(choose(null)).resolves.toMatchObject(refused);
    await expect(choose(second, 2, true)).resolves.toMatchObject(refused);
    await expect(choose(second)).resolves.toMatchObject({
      data: { outcome: "recorded", decided: 1 },
    });
    await expect(
      db.query(
        `select record_id, record_revision from ${STAGED} where import_id = $1 and row_number = 3 and plan_revision = 2`,
        [id],
      ),
    ).resolves.toMatchObject({
      rows: [{ record_id: second, record_revision: "r2" }],
    });
    await expect(undoReview()).resolves.toBe("55000");
  });

  it("keeps the people a row fitted as the check found them, whole or not at all", async () => {
    const { s, review, other } = await started();
    const second = randomUUID();

    s.answers.find = ({ values }) =>
      values.some(({ value }) => value === "ben@example.org")
        ? {
            found: "several_people",
            records: [second, other, second].map((id) => ({
              id,
              revision: "r1",
              firstName: "differs" as const,
            })),
          }
        : { found: "nobody" };

    const { id } = await review();

    const { rows } = await db.query(
      `select row_number, fitted_record_ids from ${STAGED} where import_id = $1 order by row_number`,
      [id],
    );

    expect(rows).toEqual([
      { row_number: 2, fitted_record_ids: null },
      { row_number: 3, fitted_record_ids: [other, second].toSorted() },
    ]);

    const rewrite = `update ${STAGED} set decision = 'add_as_new', planned = 'new', fitted_record_ids = $2 where import_id = $1 and row_number = 3`;

    await expect(
      refusedWith(
        async () => await db.query(rewrite, [id, [other, second].toSorted()]),
      ),
    ).resolves.toBe("accepted");
    await expect(
      refusedWith(async () => await db.query(rewrite, [id, [second]])),
    ).resolves.not.toBe("accepted");
  });

  it.each([
    ["nobody", {}],
    ["an empty place", { fitted_record_ids: [null] }],
    ["only somebody else", { fitted_record_ids: [randomUUID()] }],
    ["people, but no reason", { reason_code: null, record_id: null }],
  ])("stores no uncertain row that names %s", async (_, wrong: JsonObject) => {
    const { world, s, during } = await started();
    const record = randomUUID();
    const answers: unknown[] = [];

    const reviewed = await toColumns(s, FILE, 1);

    await s.commands.confirmColumns(s.caller(), {
      ...target(reviewed),
      columns: COLUMNS,
      source: SOURCE,
    });

    await startCheck(s, target(await readImport(s, reviewed.id)));

    await drain(
      during("record_import_plan_rows", async (args) => {
        const row = {
          row_number: 3,
          planned: "needs_decision",
          reason_code: "uncertain_match",
          record_id: record,
          record_revision: "r1",
        };

        answers.push(
          await world.work.rpc("record_import_plan_rows", {
            ...args,
            p_rows: [
              {
                ...row,
                ...("reason_code" in wrong && {
                  fitted_record_ids: [record],
                }),
                ...wrong,
              },
            ],
          }),
        );
      }),
      s.planJob,
      s.planBox,
    );

    expect(answers).toEqual([expect.objectContaining({ code: "22023" })]);
  });

  it("gives an import nothing about a row it does not add", async () => {
    const { world, addBoth, run, during } = await started();
    await addBoth("leave_out");
    const answers: unknown[] = [];

    await run(
      during("read_import_chunk_sources", async (args) => {
        answers.push(await world.work.rpc("read_import_chunk_sources", args));
      }),
    );

    expect(answers).toMatchObject([
      { data: { rows: [{ row: 2, source_id: "D-1" }] } },
    ]);
  });

  it("records the answer once inside one transaction too", async () => {
    const { addBoth, run, world, during } = await started();
    const id = await addBoth();

    await run(
      during("record_import_duplicates", async (args) => {
        await db.query("begin");

        for (const attempt of [1, 2]) {
          await expect(
            asServiceWithin(db, "record_import_duplicates", args),
            `${attempt}`,
          ).resolves.toMatchObject({ data: { outcome: "recorded" } });
        }

        await db.query("commit");
      }),
    );

    await expect(world.duplicates(id)).resolves.toHaveLength(1);
  });
});

describe.skipIf(!ADMIN_URL)("#2569 taking the migration back", () => {
  const database = `acc2569_${randomUUID().replaceAll("-", "")}`;
  let admin: pg.Client;
  let own: pg.Client;

  beforeAll(async () => {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${database}`;
    admin = new pg.Client({ connectionString: ADMIN_URL });
    own = new pg.Client({ connectionString: url.toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
    await own.connect();
  });

  beforeEach(async () => {
    await own.query(`begin;
      create table ${IMPORTS} (source_namespace_id uuid);
      create table ${STAGED} (fitted_record_ids uuid[]);
      create table ${DUPLICATES} (duplicate_id uuid);`);
  });

  afterEach(async () => {
    await own.query("rollback");
  });

  afterAll(async () => {
    await own.end();
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.end();
  });

  const body = () => {
    const rollback = readFileSync(
      "supabase/migrations/rollback_20270357366524_al2569_matching.sql",
      "utf-8",
    );

    return rollback.slice(
      rollback.indexOf("DO $$"),
      rollback.indexOf("DROP FUNCTION"),
    );
  };

  const refusal = async () => {
    try {
      await own.query(body());

      return null;
    } catch (error) {
      return codeOf(error);
    }
  };

  it("may happen while no import names a source and nothing was filed", async () => {
    await own.query(
      `insert into ${IMPORTS} values (null); insert into ${STAGED} values (null)`,
    );
    await expect(refusal()).resolves.toBeNull();
  });

  it.each([
    [
      "an import names its source",
      `insert into ${IMPORTS} values (gen_random_uuid())`,
    ],
    [
      "an uncertain row was checked",
      `insert into ${STAGED} values (array[]::uuid[])`,
    ],
    ["an answer was recorded", `insert into ${DUPLICATES} values (null)`],
  ])("is refused once %s", async (_when, insert) => {
    await own.query(insert);
    await expect(refusal()).resolves.toBe("55000");
  });
});
