import { isDeepStrictEqual } from "node:util";

import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import {
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { longWorkbook } from "../issue-2564/harness";
import { describeDirectUpload } from "./direct-scenarios";
import { describeFileStep } from "./file-scenarios";
import { describeFileStatus } from "./status-scenarios";
import { describeTogether } from "./together-scenarios";
import { describeUploadRetention } from "./upload-retention";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2558: the migrate job supplies the admin database URL for the File step",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2558 the File step on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  const counted: Record<string, number>[] = [];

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

  const makeWorld = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);

    return world;
  };

  describeUploadRetention(db);
  describeFileStep("the shared scenarios", makeWorld, longWorkbook());
  describeFileStatus("the status of a file", makeWorld, { lists: true });
  describeDirectUpload("the shared scenarios of the upload", makeWorld);
  describeTogether("the shared scenarios with add only", makeWorld);
});
