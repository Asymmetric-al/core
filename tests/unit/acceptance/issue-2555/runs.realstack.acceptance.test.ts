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
import { claimArgs, dataOf } from "../issue-2547/harness";
import type { Answer, SentEvent } from "../issue-2547/harness";
import {
  MATCHES,
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import { peopleFile } from "../issue-2557/job-scenarios";
import { realWorld } from "../issue-2557/real-world";
import {
  age,
  answersOf,
  countOf,
  editing,
  finishedImport,
  logOf,
  requestSweeps,
  runsOf,
  sweeping,
  T,
} from "./sweep-world";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const OPEN = [
  ["waits to be sent", "pending", null],
  ["is being sent", "processing", null],
  ["is sent again later", "failed", null],
  ["is with a worker", "dispatched", "5 minutes"],
  ["is with a worker that is late", "dispatched", "-5 minutes"],
] as const;

const CLOSED = [
  ["was given up", "dead_letter", null],
  ["has ended", "dispatched", null],
] as const;

describe.skipIf(!ADMIN_URL)("#2555 the runs of the sweep", () => {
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

    return { world, sweeps: sweeping(db, world) };
  };

  type Found = Awaited<ReturnType<typeof setup>>;

  const anchored = async (
    { world, sweeps }: Found,
    request: string,
    size = 50,
  ) => {
    const { fencing_token: token } = z
      .object({ fencing_token: z.number() })
      .parse(
        dataOf(
          await sweeps.work.rpc("claim_workflow_chunk", {
            ...claimArgs(world.A, request),
            p_chunk_size: size,
          }),
        ),
      );

    return { p_dispatch_request_id: request, p_fencing_token: token };
  };

  const requested = async ({ world, sweeps }: Found) => {
    await sweeps.request();
    const [event] = sweeps.eventsOf(world.A);

    return z.string().parse(event?.data.dispatchRequestId);
  };

  const setRequests = async (
    subjectType: string,
    status: string,
    lease: string | null,
  ) => {
    await db.query(
      `update ${LEDGER} set status = $2, lease_expires_at = now() + $3::interval
        where subject_type = $1`,
      [subjectType, status, lease],
    );
  };

  const checkedDraft = async ({ world }: Found) => {
    const s = stage(world);
    const mapped = await toColumns(s, peopleFile(2), 1);

    const confirmed = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(mapped),
        columns: MATCHES,
      }),
    );

    await startCheck(s, target(confirmed));

    return mapped.id;
  };

  const drafts = async (
    { world }: Found,
    ages: readonly number[],
    firstId?: string,
  ) => {
    const user = world.staffOf(world.A).user;

    const { rows } = await db.query(
      `insert into ${T("imports")} (tenant_id, environment, id, kind, name, created_by, created_at, retention_class)
       select $1, private.imports_environment(), coalesce($4::uuid, gen_random_uuid()), 'people_import', 'x', $2,
              now() - make_interval(days => d), 'import_draft'
         from unnest($3::int[]) d returning id`,
      [world.A, user, ages, firstId ?? null],
    );

    return z.array(z.object({ id: z.string() })).parse(rows);
  };

  describe("a check on a draft", () => {
    it.each([
      "authority_lost",
      "check_out_of_date",
      "changed_elsewhere",
      "kind_off",
    ])("that stopped with %s doesn't save it", async (reason) => {
      const found = await setup();
      const { sweeps } = found;
      const id = await checkedDraft(found);
      await age(db, id, 15);
      await db.query(
        `update ${T("imports")} set checking_stopped = $2 where id = $1`,
        [id, reason],
      );
      await expect(
        countOf(db, T("imports"), "id = $1 and checking_assignment_id <> $2", [
          id,
          randomUUID(),
        ]),
      ).resolves.toBe(1);
      await sweeps.startDeleting("run_staging", "import_draft");
      await sweeps.sweep();

      await expect(countOf(db, T("imports"), "id = $1", [id])).resolves.toBe(0);
      await expect(logOf(db, id)).resolves.toHaveLength(1);
    });

    it.each(OPEN)("that %s keeps it", async (_name, status, lease) => {
      const found = await setup();
      const { sweeps } = found;
      const id = await checkedDraft(found);
      await age(db, id, 15);
      await setRequests("import_plan", status, lease);
      await sweeps.startDeleting("run_staging", "import_draft");
      await sweeps.sweep();

      await expect(answersOf(db, id)).resolves.toEqual(["in_use"]);
      await expect(countOf(db, T("imports"), "id = $1", [id])).resolves.toBe(1);
    });

    it.each(CLOSED)("that %s doesn't", async (_name, status, lease) => {
      const found = await setup();
      const { sweeps } = found;
      const id = await checkedDraft(found);
      await age(db, id, 15);
      await setRequests("import_plan", status, lease);
      await sweeps.startDeleting("run_staging", "import_draft");
      await sweeps.sweep();

      await expect(countOf(db, T("imports"), "id = $1", [id])).resolves.toBe(0);
      await expect(logOf(db, id)).resolves.toHaveLength(1);
    });

    it("starts the 14 days again", async () => {
      const found = await setup();
      const id = await checkedDraft(found);
      await age(db, id, 15);
      await setRequests("import_plan", "dead_letter", null);
      await editing(db, ["imports"], async () => {
        await db.query(
          `update ${T("imports")} set checking_started_at = now() - interval '13 days' where id = $1`,
          [id],
        );
      });
      await found.sweeps.sweep();

      await expect(answersOf(db, id)).resolves.toEqual([]);
    });

    it("leaves nothing of itself after the first piece", async () => {
      const found = await setup();
      const { world } = found;
      const id = await checkedDraft(found);
      await db.query(
        `update ${T("imports")} set checking_stopped = 'authority_lost' where id = $1`,
        [id],
      );

      const checking = async () => {
        const { rows } = await db.query(
          `select key, value = 'null'::jsonb as empty
             from ${T("imports")} i, jsonb_each(to_jsonb(i))
            where i.id = $1 and key like 'checking\\_%' order by key`,
          [id],
        );

        return z
          .array(z.object({ key: z.string(), empty: z.boolean() }))
          .parse(rows);
      };

      const before = await checking();
      expect(before.length).toBeGreaterThan(5);
      expect(
        before.filter(({ empty }) => empty),
        "Set every checking_ column here, so that this test sees whether it is cleared.",
      ).toEqual([]);
      await db.query(
        "select tenant_guard.delete_sweep_piece($1, 'imports', $2, 1)",
        [world.A, id],
      );
      expect(
        (await checking()).filter(({ empty }) => !empty),
        "Clear this column in tenant_guard.delete_sweep_piece.",
      ).toEqual([]);
    });
  });

  it("keeps staging while a row has no result, whatever the status says", async () => {
    const { world, sweeps } = await setup();
    const { id } = await finishedImport(world);
    await age(db, id, 31);
    await db.query(
      `alter table ${T("imports")} drop constraint imports_migration_imports_end_check`,
    );
    await editing(db, ["imports"], async () => {
      await db.query(
        `update ${T("imports")} set written_count = new_count - 1 where id = $1`,
        [id],
      );
    });
    await sweeps.startDeleting("run_staging");
    await sweeps.sweep();

    await expect(answersOf(db, id)).resolves.toEqual(["in_use"]);
    await expect(
      countOf(db, T("staged_rows"), "import_id = $1", [id]),
    ).resolves.toBe(3);
  });

  describe("asking again", () => {
    const yesterday = async ({ world }: Found) => {
      await db.query(
        `update ${LEDGER} set subject_id = 'daily:' || to_char(now() at time zone 'UTC' - interval '1 day', 'YYYY-MM-DD') || 'T00:00Z',
                idempotency_key = 'yesterday/' || id
          where subject_type = 'import_sweep' and tenant_id = $1`,
        [world.A],
      );
    };

    const asked = async ({ world }: Found) =>
      z
        .array(z.object({ tenant_id: z.string() }))
        .parse(await requestSweeps(db, 1000))
        .filter(({ tenant_id: tenant }) => tenant === world.A).length;

    it.each(OPEN)(
      "waits while yesterday's request %s",
      async (_name, status, lease) => {
        const found = await setup();
        await requestSweeps(db, 1000);
        await yesterday(found);
        await setRequests("import_sweep", status, lease);

        await expect(asked(found)).resolves.toBe(0);
      },
    );

    it.each(CLOSED)(
      "goes on when yesterday's request %s",
      async (_name, status, lease) => {
        const found = await setup();
        await requestSweeps(db, 1000);
        await yesterday(found);
        await setRequests("import_sweep", status, lease);

        await expect(asked(found)).resolves.toBe(1);
      },
    );

    it("abandons a run that yesterday left open", async () => {
      const found = await setup();
      const { world, sweeps } = found;
      await sweeps.work.rpc(
        "report_import_sweep_page",
        await anchored(found, await requested(found)),
      );
      await sweeps.nextDay();
      await expect(runsOf(db, world.A)).resolves.toMatchObject([
        { state: "running" },
      ]);
      await sweeps.sweep();

      await expect(runsOf(db, world.A)).resolves.toMatchObject([
        { state: "abandoned" },
        { state: "finished" },
      ]);
    });
  });

  describe("a call that is out of turn", () => {
    it("does nothing once its lease has ended", async () => {
      const found = await setup();
      const { world, sweeps } = found;
      const { id } = await finishedImport(world);
      await age(db, id, 31);
      await sweeps.startDeleting("run_staging");
      const anchor = await anchored(found, await requested(found));
      await sweeps.work.rpc("report_import_sweep_page", anchor);
      await sweeps.work.expireLeases();

      for (const [name, args] of [
        ["report_import_sweep_page", {}],
        [
          "delete_import_sweep_artifact",
          { p_source: "imports", p_artifact_id: id, p_piece: 1000 },
        ],
        ["finish_import_sweep", {}],
      ] as const) {
        await expect(
          sweeps.work.rpc(name, { ...anchor, ...args }),
          name,
        ).resolves.toMatchObject({
          code: "55000",
          message: "workflow_chunk_lease_lost",
        });
      }

      await expect(logOf(db, id)).resolves.toEqual([]);
    });

    it("can't skip a page, and can't finish a run with pages left", async () => {
      const found = await setup();
      const { world, sweeps } = found;
      await drafts(found, [1, 1, 1]);
      const request = await requested(found);
      const anchor = await anchored(found, request, 1);

      const finish = async () =>
        await sweeps.work.rpc("finish_import_sweep", anchor);

      await expect(finish()).resolves.toMatchObject({ code: "22023" });
      await expect(
        sweeps.work.rpc("report_import_sweep_page", anchor),
      ).resolves.toMatchObject({ data: { seen: 1, last_page: false } });
      await expect(finish()).resolves.toMatchObject({ code: "22023" });

      const { rows } = await db.query(
        `insert into ${LEDGER} (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context)
         select tenant_id, product_area, workflow_name, subject_type, subject_id, 'third', '{"planRevision": 1, "chunk": 3}'
           from ${LEDGER} where id = $1 returning id`,
        [request],
      );

      const [third] = z.array(z.object({ id: z.string() })).parse(rows);

      await expect(
        sweeps.work.rpc(
          "report_import_sweep_page",
          await anchored(found, third?.id ?? "", 1),
        ),
      ).resolves.toMatchObject({ code: "22023" });
      await expect(runsOf(db, world.A)).resolves.toMatchObject([
        { state: "running", seen_count: 1 },
      ]);
    });

    it.each(["daily:2999-01-01T00:00Z", "weekly:2020-01-01T00:00Z"])(
      "starts no run for %s",
      async (subject) => {
        const found = await setup();
        const { world, sweeps } = found;
        const request = await requested(found);
        await db.query(
          `update ${LEDGER} set subject_id = $2, idempotency_key = $2 where id = $1`,
          [request, subject],
        );

        await expect(
          sweeps.work.rpc(
            "report_import_sweep_page",
            await anchored(found, request),
          ),
        ).resolves.toMatchObject({ data: { outcome: "not_found" } });
        await expect(runsOf(db, world.A)).resolves.toEqual([]);
      },
    );
  });

  describe("a deletion that fails", () => {
    it.each([
      ["at once", 1],
      ["halfway", 2],
    ])(
      "%s is counted on the run and reported as a failed job",
      async (_name, failsAt) => {
        const { world, sweeps } = await setup();
        const { id } = await finishedImport(world);
        await age(db, id, 31);
        await sweeps.startDeleting("run_staging");
        const { rpc } = sweeps.work;
        let pieces = 0;
        let broken = true;

        Object.assign(sweeps.work, {
          rpc: async (name: string, args: Parameters<typeof rpc>[1]) => {
            if (name !== "delete_import_sweep_artifact") {
              return await rpc(name, args);
            }

            pieces += 1;

            return broken && pieces >= failsAt
              ? { code: "23514", message: "a check refuses it" }
              : await rpc(name, { ...args, p_piece: broken ? 2 : 1000 });
          },
        });
        await sweeps.sweep();

        await expect(runsOf(db, world.A)).resolves.toMatchObject([
          { failed_count: 0 },
          {
            state: "finished",
            due_count: 1,
            deleted_count: 0,
            failed_count: 1,
          },
        ]);
        expect(sweeps.telemetry.ports.captureError).toHaveBeenCalledOnce();

        broken = false;
        await sweeps.nextDay();
        await sweeps.sweep();
        await expect(logOf(db, id)).resolves.toHaveLength(1);
        await expect(runsOf(db, world.A)).resolves.toMatchObject([
          {},
          {},
          { due_count: 1, deleted_count: 1, failed_count: 0 },
        ]);
      },
    );

    it("is not counted when a pause came first", async () => {
      const { world, sweeps } = await setup();
      const { id } = await finishedImport(world);
      await age(db, id, 31);
      await sweeps.startDeleting("run_staging");
      sweeps.beforeCalls(async (name) => {
        if (name === "delete_import_sweep_artifact") {
          await sweeps.set("sweep", "paused");
        }
      });
      await sweeps.sweep();

      await expect(runsOf(db, world.A)).resolves.toMatchObject([
        {},
        { due_count: 1, deleted_count: 0, failed_count: 0 },
      ]);
    });
  });

  it("counts right in every order of a break and a retry", async () => {
    const found = await setup();
    const { world, sweeps } = found;
    const LATE = "00000000-0000-4000-8000-000000000001";
    const due = [15, 16, 17, 18];
    await drafts(found, [1, 2, 3]);
    await sweeps.startDeleting("import_draft");
    const old = await drafts(found, due);
    const { rpc } = sweeps.work;
    const total = 3 + due.length;

    const attempt = async (breaksAt: number, answered: boolean) => {
      let calls = 0;
      let broken = "";
      let reported = false;

      Object.assign(sweeps.work, {
        rpc: async (
          name: string,
          args: Parameters<typeof rpc>[1],
        ): Promise<Answer> => {
          if (name === "request_import_sweeps") {
            return await rpc(name, args);
          }

          calls += 1;
          const breaks = calls === breaksAt;
          broken = breaks ? name : broken;
          const lost = { code: "08006", message: "connection lost" };

          const answer =
            breaks && !answered
              ? lost
              : await rpc(
                  name,
                  "p_chunk_size" in args ? { ...args, p_chunk_size: 2 } : args,
                );

          reported ||= name === "report_import_sweep_page" && answer !== lost;

          if (breaks && reported) {
            await drafts(found, [20], LATE);
          }

          return breaks ? lost : answer;
        },
      });

      const deliverTwice = async (sent: SentEvent) => {
        try {
          await sweeps.run(sent);
        } catch {
          await sweeps.work.expireLeases();
          await sweeps.run(sent);
        }
      };

      await sweeps.request();

      for (
        let events = sweeps.eventsOf(world.A);
        events.length > 0;
        events = sweeps.eventsOf(world.A)
      ) {
        for (const sent of events) {
          await deliverTwice(sent);
        }
      }

      return { calls, broken };
    };

    let last = Number.POSITIVE_INFINITY;
    let cases = 0;
    let late = 0;

    for (let breaksAt = 1; breaksAt <= last; breaksAt += 1) {
      for (const answered of [true, false]) {
        await db.query("savepoint one_order");
        const label = `call ${breaksAt}, ${answered ? "answer lost" : "not made"}`;
        const { calls, broken } = await attempt(breaksAt, answered);
        last = Math.min(last, calls);
        cases += 1;

        const run = (await runsOf(db, world.A)).at(-1);

        let gone = 0;

        for (const { id } of old) {
          gone += (await logOf(db, id)).length;
        }

        expect(run, label).toMatchObject({
          state: "finished",
          seen_count: total,
          due_count: due.length,
          kept_count: 0,
          deleted_count: gone,
        });

        const failed =
          broken === "delete_import_sweep_artifact" && !answered ? 1 : 0;

        expect([run?.deleted_count, run?.failed_count], label).toEqual([
          due.length - failed,
          failed,
        ]);
        late += await countOf(db, T("imports"), "id = $1", [LATE]);
        await expect(answersOf(db, LATE), label).resolves.toEqual([]);
        await db.query("rollback to savepoint one_order");
        sweeps.box.events.length = 0;
      }
    }

    expect(cases).toBeGreaterThan(20);
    expect(late).toBeGreaterThan(20);
  }, 180_000);

  it("takes a stored reason only when it is a ticket", async () => {
    const found = await setup();

    const pause = async (reason: string) => {
      await db.query("savepoint reason");

      const answer = await found.world.backend(
        "operator",
        "change_imports_sweep",
        {
          p_target: "sweep",
          p_state: "paused",
          p_reason: reason,
          p_expected_revision: 0,
        },
      );

      await db.query("rollback to savepoint reason");

      return answer;
    };

    for (const reason of ["AL-2555", "#2610"]) {
      await expect(pause(reason), reason).resolves.toMatchObject({
        data: { outcome: "changed" },
      });
    }

    for (const reason of [
      "Ana",
      "Ana-Reyes",
      "AL-Reyes",
      "AL-2555/Reyes",
      "ana@example.org",
      "AL-0",
      "",
    ]) {
      await expect(pause(reason), reason).resolves.toMatchObject({
        code: "23514",
      });
    }
  });
});
