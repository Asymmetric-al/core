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

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { asService, asServiceWithin } from "../issue-2547/database-world";
import { stage, toReview, turnOn } from "../issue-2557/harness";
import { confirmedImport } from "../issue-2557/job-scenarios";
import {
  committedRows,
  inOrder,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { describeRowsAfterConfirm } from "./after-confirm-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const IMPORTS = "public.imports_migration_imports";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2567: the migrate job supplies the admin database URL for the rows after Confirm",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "#2567 the rows that did not come in, on a real database",
  () => {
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
        [db, first, second].map(async (client) => {
          await client.query("rollback");
        }),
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

    describeRowsAfterConfirm("the shared scenarios", makeWorld);

    const entriesFor = (world: RealWorld, importId: string) => {
      const { user, assignment = "" } = world.staffOf(world.A);

      const entry = (changes: JsonObject = {}): JsonObject => ({
        p_membership_id: assignment,
        p_actor_user_id: user,
        p_action: "import_rows_downloaded",
        p_resource_type: "import",
        p_resource_id: importId,
        p_details: { rowCount: 1, heldCount: 0, planRevision: 1 },
        p_ip_address: "203.0.113.7",
        p_user_agent: "a browser",
        ...changes,
      });

      return { world, id: importId, entry };
    };

    const ended = async () => {
      const world = await makeWorld();
      await turnOn(world);
      const importing = await confirmedImport(world);
      await importing.start();
      await importing.drain();

      return entriesFor(world, importing.id);
    };

    const noting = (entry: JsonObject) => async (client: pg.Client) =>
      await asServiceWithin(client, "record_export_audit", entry);

    it("lets the second of two downloads wait and gives each its own line", async () => {
      const { world, id, entry } = await ended();

      const answers = await inOrder(
        { first, second, watcher: db },
        noting(entry()),
        noting(entry()),
      );

      expect(answers).toMatchObject([
        { data: expect.any(String) as unknown },
        { data: expect.any(String) as unknown },
      ]);

      const lines = await world.activity(id);
      expect(lines.map(({ sequence }) => sequence)).toEqual([1, 2]);
      expect(lines.map(({ operation_id: key }) => ({ data: key }))).toEqual(
        answers,
      );
      await expect(world.audited(id)).resolves.toMatchObject([
        { ip_address: null, user_agent: null },
        { ip_address: null, user_agent: null },
      ]);
    });

    it("keeps no entry and no line when another plan came while the request waited", async () => {
      const world = await makeWorld();
      await turnOn(world);
      const { id } = await toReview(stage(world));
      const { entry } = entriesFor(world, id);

      const [, late] = await inOrder(
        { first, second, watcher: db },
        async (client) => {
          await client.query("set local session_replication_role = replica");
          await client.query(
            `update ${IMPORTS}
                set plan_revision = null, row_count = null, new_count = null,
                    needs_fixing_count = null
              where id = $1`,
            [id],
          );

          return { data: null };
        },
        noting(entry()),
      );

      expect(late).toMatchObject({ code: "22023" });
      await expect(world.audited(id)).resolves.toEqual([]);
      await expect(world.activity(id)).resolves.toEqual([]);
    });

    it.each([
      { p_details: { rowCount: 1, planRevision: 1 } },
      { p_details: { rowCount: 1, heldCount: 0, planRevision: 2 } },
      { p_resource_type: "gift" },
      { p_resource_id: randomUUID() },
      { p_action: "import_results_downloaded" },
    ])("refuses %o and keeps nothing", async (changes) => {
      const { world, id, entry } = await ended();

      await expect(
        asService(db, "record_export_audit", entry(changes)),
      ).resolves.toMatchObject({
        code: "22023",
      });
      await expect(world.audited(id)).resolves.toEqual([]);
      await expect(world.activity(id)).resolves.toEqual([]);
    });
  },
);
