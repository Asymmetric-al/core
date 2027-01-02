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
import { turnOn } from "../issue-2557/harness";
import { nextEvent } from "../issue-2557/job-scenarios";
import { realWorld } from "../issue-2557/real-world";
import { listedOf, viewOf } from "../issue-2579/expiry-scenarios";
import {
  describeWindow,
  refuseEveryone,
  startedImport,
  storedOf,
  TWO_BATCHES,
  WINDOW,
} from "./window-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const IMPORTS = "public.imports_migration_imports";
const NEW_YORK = "America/New_York";
const ANOTHER_DATE = "2030-01-01T00:00:00.000Z";

const dateSchema = z.tuple([z.object({ deadline: z.date().nullable() })]);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2601: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2601 the date on a real database", () => {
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

  describeWindow("the shared scenarios", async () => await realWorld(db));

  const running = async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = await startedImport(world, TWO_BATCHES);
    await s.run(nextEvent(s));

    return { world, s };
  };

  const asGuard = async (
    tenantId: string,
    importId: string,
    changes: string,
    value: string | null,
  ) => {
    await db.query("set local role tenant_guard");
    await db.query("select tenant_guard.enter($1)", [tenantId]);

    const { rows } = await db.query(
      `update ${IMPORTS} set ${changes} where id = $1 returning reversal_deadline as deadline`,
      [importId, value],
    );

    await db.query("reset role");

    return dateSchema.parse(rows)[0].deadline?.getTime() ?? null;
  };

  const DATED = "reversal_deadline = $2::timestamptz";

  const ENDED =
    "status = 'needs_attention', importing_stopped = 'authority_lost', writing_token = null, finished_at = $2::timestamptz, revision = revision + 1";

  it.each([ANOTHER_DATE, null])(
    "keeps the stored date when a statement writes %s over it",
    async (value) => {
      const { world, s } = await running();
      await s.drain();
      const { deadline } = await storedOf(s, s.id);
      expect(deadline).not.toBeNull();
      await expect(asGuard(world.A, s.id, DATED, value)).resolves.toBe(
        deadline,
      );
      await expect(storedOf(s, s.id)).resolves.toMatchObject({ deadline });
    },
  );

  it("takes no date from a statement while the import runs, and only its own at the end", async () => {
    const { world, s } = await running();
    await expect(
      asGuard(world.A, s.id, DATED, ANOTHER_DATE),
    ).resolves.toBeNull();

    const finished = "2026-10-20T21:00:00.000Z";
    await expect(
      asGuard(
        world.A,
        s.id,
        `${ENDED}, reversal_deadline = '${ANOTHER_DATE}'`,
        finished,
      ),
    ).resolves.toBe(Date.parse(finished) + WINDOW);
  });

  it("takes no date from a statement for an import that saved nothing", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = await startedImport(world, ["Fresh"]);
    refuseEveryone(s);
    await s.drain();
    await expect(storedOf(s, s.id)).resolves.toMatchObject({
      status: "needs_attention",
      deadline: null,
    });
    await expect(
      asGuard(world.A, s.id, DATED, ANOTHER_DATE),
    ).resolves.toBeNull();
  });

  it.each([
    [
      "2026-02-20T17:00:00.000Z",
      "2026-03-22T17:00:00.000Z",
      "22 March 2026, 1:00 PM Eastern Time",
    ],
    [
      "2026-10-20T21:00:00.000Z",
      "2026-11-19T21:00:00.000Z",
      "19 November 2026, 4:00 PM Eastern Time",
    ],
  ])(
    "stores exactly 720 hours after %s in a session that keeps New York time",
    async (finished, ends, shown) => {
      const { world, s } = await running();
      await db.query(
        "update public.tenants set default_timezone = $2 where id = $1",
        [world.A, NEW_YORK],
      );
      await db.query("select set_config('TimeZone', $1, true)", [NEW_YORK]);
      await expect(asGuard(world.A, s.id, ENDED, finished)).resolves.toBe(
        Date.parse(ends),
      );
      s.permissions.moveClockTo(new Date(finished));

      const words = { reversalDeadline: shown, reversalHint: "in 30 days" };
      await expect(viewOf(s, s.id)).resolves.toMatchObject(words);
      await expect(listedOf(s, s.id)).resolves.toMatchObject(words);
    },
  );

  it.each(["UTC", NEW_YORK])(
    "counts the same 720 hours from a given go-live in a session in %s",
    async (zone) => {
      await db.query("select set_config('TimeZone', $1, true)", [zone]);

      const { rows } = await db.query(
        "select private.import_reversal_deadline($1::timestamptz) as deadline",
        ["2026-10-20T21:00:00.000Z"],
      );

      expect(dateSchema.parse(rows)[0].deadline?.toISOString()).toBe(
        "2026-11-19T21:00:00.000Z",
      );
    },
  );
});
