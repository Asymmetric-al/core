import { randomUUID } from "node:crypto";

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
  vi,
} from "vitest";
import { z } from "zod";

import { deliver } from "../issue-2547/harness";
import { toReview, turnOn } from "../issue-2557/harness";
import { nextEvent } from "../issue-2557/job-scenarios";
import { realWorld, withoutTriggers } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { addPerson } from "../issue-2569/live-people";
import { MIG, migrationBody } from "../issue-2674/harness";
import {
  changeStored,
  claimedImport,
  handOut,
  IMPORTS,
  OUTCOMES,
  runningImport,
  STAGED,
  valueOf,
} from "./harness";
import { confirmLive, liveImport, mayDecide } from "./live-import";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const MIGRATION = "20270357468700_al620_shared_mailbox_import.sql";

const NOT_STORED = {
  code: "22023",
  message: "imports: only an added row names what it left out",
};

const IN_USE = {
  code: "55000",
  message: "AL-620 shared mailbox import is in use: repair forward",
};

const FILE = "First name,Last name,Email\nJohn,Smith,mary@example.org";

const COLUMNS = [
  { column: 1, field: "first_name" },
  { column: 2, field: "last_name" },
  { column: 3, field: "email" },
];

describe.skipIf(!ADMIN_URL)(
  "#620 what an import keeps of a row it added",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      await db.query("begin");
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await db.query("rollback");
    });

    afterAll(async () => {
      await db.end();
    });

    const rollBack = async () =>
      await db.query(migrationBody(`${MIG}/rollback_${MIGRATION}`));

    const goForward = async () =>
      await db.query(migrationBody(`${MIG}/${MIGRATION}`));

    const mayRun = async (name: string) =>
      await valueOf(
        db,
        `select coalesce(jsonb_agg(has_function_privilege('service_role', p.oid, 'execute')), '[]') as value
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname = $1`,
        [name],
      );

    const newColumns = async () =>
      await valueOf(
        db,
        `select count(*)::int as value from information_schema.columns
          where table_schema = 'public' and column_name in ('left_out_fields', 'chunk_key')
            and table_name in ('imports_migration_staged_rows', 'imports_migration_row_outcomes')`,
      );

    const reviewed = async (world: RealWorld) => {
      await turnOn(world);

      const mary = await addPerson(db, world.A, {
        name: "Mary Smith",
        email: "mary@example.org",
      });

      const live = liveImport(db, world);
      const { id } = await toReview(live.s, FILE, 1, COLUMNS);

      return { mary, live, id };
    };

    it("goes back and forward before the first row, with one entry at a time", async () => {
      const entries = async () => [
        await mayRun("create_imported_person"),
        await mayRun("write_imported_person"),
        await newColumns(),
      ];

      const now = [[false], [true], 3];
      await expect(entries()).resolves.toEqual(now);
      await rollBack();
      await expect(entries()).resolves.toEqual([[true], [], 0]);
      await goForward();
      await expect(entries()).resolves.toEqual(now);
    });

    it("does not go back once a check said what it would leave out", async () => {
      const { id } = await reviewed(await realWorld(db));

      await expect(
        valueOf(
          db,
          `select left_out_fields as value from ${STAGED} where import_id = $1`,
          [id],
        ),
      ).resolves.toEqual(["email"]);
      await expect(rollBack()).rejects.toMatchObject(IN_USE);
    });

    it("takes the batch of a row from the lease and does not go back after it", async () => {
      const { world, id, rows, request, token } = await runningImport(db, 1);

      const answer = await world.work.rpc("record_import_outcomes", {
        p_dispatch_request_id: request,
        p_fencing_token: token,
        p_outcomes: [
          {
            row_number: rows[0]?.row ?? 0,
            outcome: "not_added",
            added_record_id: null,
            reason_code: "owner_refused",
            chunk_key: 99,
          },
        ],
      });

      expect(answer).toMatchObject({
        data: { chunk_counts: { added: 0, not_added: 1 } },
      });
      await expect(
        valueOf(
          db,
          `select to_jsonb(chunk_key) as value from ${OUTCOMES} where import_id = $1`,
          [id],
        ),
      ).resolves.toBe(1);
      await expect(rollBack()).rejects.toMatchObject(IN_USE);
    });

    it("counts a person whose answer got lost, and names the email it left out", async () => {
      const world = await realWorld(db);
      const { mary, live, id } = await reviewed(world);
      const { s } = live;

      await expect(
        mayDecide(s, id, { row: 2, choice: "add_as_new" }),
      ).resolves.toBe(true);

      const { job, start, telemetry } = await confirmLive(live, id);
      const { addPerson: add } = s.owners;
      const created: string[] = [];

      const write = vi
        .spyOn(s.owners, "addPerson")
        .mockImplementation(async (asked) => {
          const answer = await add(asked);
          created.push(z.object({ personId: z.uuid() }).parse(answer).personId);
          throw new Error("response lost");
        });

      await start();
      const event = nextEvent({ box: s.planBox });

      const run = async (attempt = 0) =>
        await deliver(world.work, job, s.planBox, event, attempt);

      await expect(run()).rejects.toThrow("unexpected_failure");
      expect(created).toHaveLength(1);
      await expect(world.outcomes(id)).resolves.toEqual([]);

      s.answers.staff = (person) => person === mary;
      await world.work.expireLeases();

      const completed = {
        outcome: "completed",
        next: "none",
        result: { added: 1, notAdded: 0 },
      };

      await expect(run(1)).resolves.toEqual({ ...completed, replayed: false });
      await expect(run()).resolves.toEqual({ ...completed, replayed: true });

      expect(write).toHaveBeenCalledOnce();
      await expect(world.outcomes(id)).resolves.toMatchObject([
        {
          outcome: "added",
          added_record_id: created[0],
          left_out_fields: ["email"],
          reason_code: "row_unfinished",
        },
      ]);
      await expect(
        valueOf(
          db,
          `select jsonb_build_array(status, written_count, not_written_count, incomplete_count) as value
             from ${IMPORTS} where id = $1`,
          [id],
        ),
      ).resolves.toEqual(["needs_attention", 1, 0, 1]);
      expect(
        telemetry
          .lines()
          .filter(([name]) => name === "[imports-migration] progress_recorded"),
      ).toMatchObject([
        [
          "[imports-migration] progress_recorded",
          {
            importId: id,
            stage: "needs_attention",
            rowCount: 1,
            changedCount: 1,
          },
        ],
      ]);
    });

    it("gives the counts of a batch again when its rows are gone, and none it can't prove", async () => {
      const running = await claimedImport(db, await realWorld(db), 3, 2);
      const { world, id, rows, request, token } = running;
      await handOut(world, running);

      const record = async (outcomes: readonly JsonObject[]) =>
        await world.work.rpc("record_import_outcomes", {
          p_dispatch_request_id: request,
          p_fencing_token: token,
          p_outcomes: [...outcomes],
        });

      const refusals = rows.slice(0, 2).map(({ row }) => ({
        row_number: row,
        outcome: "not_added",
        added_record_id: null,
        reason_code: "owner_refused",
      }));

      const counted = {
        data: { outcome: "recorded", chunk_counts: { added: 0, not_added: 2 } },
      };

      await expect(record(refusals)).resolves.toMatchObject(counted);
      await expect(record(refusals)).resolves.toMatchObject(counted);
      await changeStored(
        db,
        `delete from ${STAGED} where import_id = $1`,
        [id],
        3,
      );
      await expect(record([])).resolves.toMatchObject(counted);
      await withoutTriggers(db, [OUTCOMES], async () => {
        await db.query(
          `update ${OUTCOMES} set chunk_key = null where import_id = $1 and row_number = $2`,
          [id, rows[0]?.row],
        );
      });
      await expect(record([])).resolves.toMatchObject({ code: "55000" });
    });

    const recorded: readonly (readonly [JsonObject, boolean])[] = [
      [{ left_out_fields: ["email"] }, true],
      [{ left_out_fields: null }, true],
      ...[
        "email",
        [],
        ["email", "email"],
        ["unknown"],
        [{}],
        ["email", "name"],
      ].map((fields) => [{ left_out_fields: fields }, false] as const),
      [
        {
          outcome: "not_added",
          added_record_id: null,
          reason_code: "email_taken",
          left_out_fields: ["email"],
        },
        false,
      ],
    ];

    it.each(recorded)(
      "stores a left-out field for an added row only: %j",
      async (outcome, isStored) => {
        const { world, id, rows, request, token } = await runningImport(db, 1);

        const answer = await world.work.rpc("record_import_outcomes", {
          p_dispatch_request_id: request,
          p_fencing_token: token,
          p_outcomes: [
            {
              row_number: rows[0]?.row ?? 0,
              outcome: "added",
              added_record_id: randomUUID(),
              reason_code: null,
              ...outcome,
            },
          ],
        });

        expect(answer).toMatchObject(
          isStored ? { data: { chunk_counts: { added: 1 } } } : NOT_STORED,
        );
        await expect(world.outcomes(id)).resolves.toMatchObject(
          isStored ? [{ left_out_fields: outcome.left_out_fields }] : [],
        );
      },
    );
  },
);
