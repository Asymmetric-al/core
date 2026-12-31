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

import { drain } from "../issue-2547/harness";
import {
  checkRows,
  readImport,
  saved,
  startCheck,
  target,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { recoverImport } from "../issue-2557/job-scenarios";
import { realWorld } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { addPerson } from "../issue-2569/live-people";
import { DONORS, STAGED, valueOf } from "../issue-620/harness";
import { liveImport, mayDecide, runImport } from "../issue-620/live-import";
import type { LiveImport } from "../issue-620/live-import";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const FILE = [
  "First name,Last name,Email,Phone",
  "Mary,Smith,mary@example.org,555 0001",
  "John,Smith,mary@example.org,",
  "Lea,Kim,lea@example.org,",
  "Bo,Lund,,",
].join("\n");

const COLUMNS = [
  { column: 1, field: "first_name" },
  { column: 2, field: "last_name" },
  { column: 3, field: "email" },
  { column: 4, field: "phone", rules: { country: "US" } },
];

const plannedRows = z.array(
  z.tuple([z.number(), z.string(), z.string().nullable()]),
);

describe.skipIf(!ADMIN_URL)(
  "#2575 an ignored email column with the People owner of the CRM",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    let world: RealWorld;
    let live: LiveImport;
    let s: Stage;

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      await db.query("begin");
      world = await realWorld(db);
      await turnOn(world);
      await addPerson(db, world.A, {
        name: "Mary Smith",
        email: "mary@example.org",
      });
      live = liveImport(db, world);
      ({ s } = live);
    });

    afterEach(async () => {
      await db.query("rollback");
    });

    afterAll(async () => {
      await db.end();
    });

    const ignoringEmail = async () => {
      const first = await toReview(s, FILE, 1, COLUMNS);

      const ignored = saved(
        await s.commands.chooseMode(s.caller(), {
          ...target(first),
          planRevision: first.plan?.revision ?? 0,
          column: 3,
          mode: "ignore",
        }),
      );

      return await checkRows(s, target(ignored));
    };

    const planned = async (importId: string) =>
      plannedRows.parse(
        await valueOf(
          db,
          `select jsonb_agg(jsonb_build_array(r.row_number, r.planned, d.name) order by r.row_number) as value
             from ${STAGED} r left join ${DONORS} d on d.party_id = r.record_id
            where r.import_id = $1 and r.plan_revision = (select max(plan_revision) from ${STAGED} where import_id = $1)`,
          [importId],
        ),
      );

    const people = async () =>
      await valueOf(
        db,
        `select jsonb_agg(jsonb_build_array(name, email, phone) order by name) as value
           from ${DONORS} where tenant_id = $1`,
        [world.A],
      );

    it("still finds the person who has the address, and writes the address of nobody", async () => {
      const { id, plan } = await ignoringEmail();

      await expect(planned(id)).resolves.toEqual([
        [2, "fill_in", "Mary Smith"],
        [3, "needs_decision", "Mary Smith"],
        [4, "new", null],
        [5, "new", null],
      ]);

      await expect(
        mayDecide(s, id, {
          planRevision: plan?.revision ?? 0,
          row: 3,
          choice: "add_as_new",
        }),
      ).resolves.toBe(true);

      await runImport(world, live, id);
      await expect(readImport(s, id)).resolves.toMatchObject({
        status: "done",
      });
      await expect(people()).resolves.toEqual([
        ["Bo Lund", null, null],
        ["John Smith", null, null],
        ["Lea Kim", null, null],
        ["Mary Smith", "mary@example.org", "555 0001"],
      ]);
    });

    it("looks for the person again when somebody changes them during the check", async () => {
      const { validate } = s.owners;
      const refused: string[] = [];

      const first = await toReview(s, FILE, 1, COLUMNS);

      const ignored = saved(
        await s.commands.chooseMode(s.caller(), {
          ...target(first),
          planRevision: first.plan?.revision ?? 0,
          column: 3,
          mode: "ignore",
        }),
      );

      const moves = [
        async () => {
          await db.query(
            `update ${DONORS} set phone = $2 where tenant_id = $1`,
            [world.A, "555 0009"],
          );
        },
      ];

      Object.assign(s.owners, {
        validate: async (question: Parameters<typeof validate>[0]) => {
          if (question.people.some(({ record }) => record !== undefined)) {
            await moves.pop()?.();
          }

          return await validate(question).catch((error: unknown) => {
            refused.push(String(error));

            throw error;
          });
        },
      });

      await startCheck(s, target(ignored));
      await expect(drain(world.work, s.planJob, s.planBox)).rejects.toThrow(
        "unexpected_failure",
      );
      await recoverImport(world, s.planBox);
      await drain(world.work, s.planJob, s.planBox);

      expect(refused).toEqual(["Error: crm_people_moved"]);
      await expect(planned(first.id)).resolves.toMatchObject([
        [2, "kept", "Mary Smith"],
        [3, "needs_decision", "Mary Smith"],
        [4, "new", null],
        [5, "new", null],
      ]);
    });
  },
);
