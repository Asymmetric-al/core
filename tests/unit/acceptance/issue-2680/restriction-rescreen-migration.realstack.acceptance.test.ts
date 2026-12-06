import { readFile } from "node:fs/promises";
import { basename } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createGivingWorld,
  journeyAccounts,
} from "../../../e2e/helpers/guest-giving";
import {
  restrictWorker,
  seedReleaseWorld,
  withdrawPath,
} from "../../../e2e/helpers/public-release";
import { Replay } from "../issue-2674/privileges-harness";
import { ADMIN_URL, IN_MIGRATE_JOB, migration } from "./harness";
import { insertRelease } from "./public-admission-fixture";

import type { ReleaseWorld } from "../../../e2e/helpers/public-release";
import type pg from "pg";

const SUFFIX = "_wp7_restriction_rescreen_linear";
interface Head {
  id: string;
  tenant_id: string;
  release_id: string | null;
  status: string;
  path: string | null;
  withdrawal_cause: string | null;
  head_revision: number;
}

async function heads(db: pg.Client) {
  return (
    await db.query<Head>(
      "select id, tenant_id, release_id, status, path, withdrawal_cause, head_revision::int as head_revision from public.site_release_heads order by id",
    )
  ).rows;
}

async function afterRestriction(db: pg.Client, world: ReleaseWorld) {
  await db.query("BEGIN");
  try {
    await restrictWorker(db, world);
    return await heads(db);
  } finally {
    await db.query("ROLLBACK");
  }
}

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job provides its database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("the restriction re-screen migration", () => {
  it("preserves every old head decision on the same releases, including retained paths and other Sites", async () => {
    const file = migration(SUFFIX);
    const replay = new Replay(ADMIN_URL!, true);
    try {
      await replay.build((name) => name >= basename(file));
      const db = await replay.db();
      const giving = await createGivingWorld(db, journeyAccounts());
      const world = await seedReleaseWorld(db, giving, 2);
      await db.query(
        "update public.parties set public_alias = 'Field team' where tenant_id = $1 and id = $2",
        [world.tenant, world.restrictParty],
      );
      const add = (
        path: string,
        body: unknown,
        extra: Partial<Parameters<typeof insertRelease>[2]> = {},
      ) =>
        insertRelease(db, world, {
          tenant: world.tenant,
          site: world.site,
          path,
          kind: "page",
          body,
          ...extra,
        });
      const text = await add("/a-story", {
        title: "News from Worker Restricted",
      });
      const indirect = await add(
        "/weekly",
        { href: world.restrictPath },
        { reach: "link_only" },
      );
      const menu = await add(
        "/menu",
        { items: [{ label: "News", href: world.restrictPath }] },
        { kind: "navigation", path: null },
      );
      const unreadable = await add("/unreadable", {
        href: "https://asymmetric.al:/team",
      });
      const foreign = await add(
        world.restrictPath,
        { title: "Worker Restricted" },
        { tenant: giving.tenants.B, site: giving.sites.siteB },
      );
      await add("/worker-restricted-archive", { title: "Worker Restricted" });
      await withdrawPath(db, world, "/worker-restricted-archive");
      const before = await heads(db);
      const old = await afterRestriction(db, world);
      const expected = (
        release: string,
        status: string,
        cause: string | null,
      ) => {
        const initial = before.find((row) => row.release_id === release);
        expect(initial).toBeDefined();
        const result = old.find((row) => row.id === initial!.id);
        expect(result, initial!.path ?? initial!.id).toMatchObject({
          status,
          withdrawal_cause: cause,
        });
      };
      for (const id of [world.releases.restrict, text, indirect, menu])
        expected(id, "withdrawn", "worker_restriction");
      expected(unreadable, "withdrawn", "manual");
      expected(world.releases.home, "live", null);
      expected(foreign, "live", null);
      const archived = before.find(
        (row) => row.path === "/worker-restricted-archive",
      );
      expect(archived?.status).toBe("withdrawn");
      expect(old.find((row) => row.id === archived!.id)?.path).toBeNull();
      const legacyIndex = await add("/index", { title: "Old index" });
      const legacyHead = (await heads(db)).find(
        (head) => head.release_id === legacyIndex,
      )!;
      expect(legacyHead.status).toBe("live");
      await db.query(await readFile(file, "utf8"));
      const afterUpgrade = await heads(db);
      expect(
        afterUpgrade.find((head) => head.id === legacyHead.id),
      ).toMatchObject({
        status: "withdrawn",
        release_id: null,
        path: null,
        withdrawal_cause: "manual",
        head_revision: legacyHead.head_revision + 1,
      });
      expect(afterUpgrade.filter((head) => head.id !== legacyHead.id)).toEqual(
        before,
      );
      const result = await afterRestriction(db, world);
      expect(result.filter((head) => head.id !== legacyHead.id)).toEqual(old);
      console.info(
        `Compared ${old.length} release heads against the predecessor.`,
      );
    } finally {
      await replay.close();
    }
  }, 600_000);
});
