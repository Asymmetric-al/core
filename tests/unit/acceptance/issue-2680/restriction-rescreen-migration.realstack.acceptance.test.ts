import { readFile } from "node:fs/promises";
import nodePath from "node:path";

import { describe, expect, it, test } from "vitest";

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
import {
  readColumn,
  readRequiredRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";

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

async function afterRestriction(
  db: pg.Client,
  world: ReleaseWorld,
  mode: "restricted" | "do_not_publish" | "without_structural" = "restricted",
) {
  await db.query("BEGIN");

  try {
    if (mode === "without_structural") {
      await db.query(
        "alter table public.parties disable trigger parties_withdraw_site_releases",
      );
      await restrictWorker(db, world);
      await db.query(
        "alter table public.parties enable trigger parties_withdraw_site_releases",
      );
      await db.query(
        "select private.withdraw_site_releases_for_parties($1, array[$2::uuid], false)",
        [world.tenant, world.restrictParty],
      );
    } else if (mode === "do_not_publish") {
      await db.query(
        "update public.parties set do_not_publish=true where tenant_id=$1 and id=$2",
        [world.tenant, world.restrictParty],
      );
    } else {
      await restrictWorker(db, world);
    }

    return await heads(db);
  } finally {
    await db.query("ROLLBACK");
  }
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job provides its database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("the restriction re-screen migration", () => {
  it("preserves every old head decision on the same releases, including retained paths and other Sites", async () => {
    const file = migration(SUFFIX);
    const replay = new Replay(ADMIN_URL, true);

    try {
      await replay.build((name) => name >= nodePath.basename(file));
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
      const descendant = await add("/index/team", { title: "Team" });

      const { id: worker, legal_entity_id: entity } = readRequiredRow(
        (
          await db.query<{ id: string; legal_entity_id: string | null }>(
            "select id, legal_entity_id from public.missionaries where tenant_id=$1 and party_id=$2",
            [world.tenant, world.restrictParty],
          )
        ).rows[0],
      );

      const fund = readRowId(
        (
          await db.query(
            "insert into public.funds (tenant_id,legal_entity_id,name,fund_kind,is_active,public_visibility,missionary_id) values ($1,$2,'Field team','missionary',true,'direct_link_only',$3) returning id",
            [world.tenant, entity, worker],
          )
        ).rows[0],
      );

      const directFund = await add(
        "/the-fund",
        {},
        { subject: { kind: "project", fund } },
      );

      const designation = await add("/give-today", {
        blocks: [{ buttonHref: `/checkout?fund_id=${fund}` }],
      });

      const href = `/workers/${worker}`;

      const rich = await add("/letter", {
        blocks: [
          {
            blockType: "rich-text",
            body: {
              root: {
                type: "root",
                children: [
                  { type: "link", fields: { url: href } },
                  { type: "link", fields: { url: href } },
                ],
              },
            },
          },
        ],
      });

      const before = await heads(db);
      const old = await afterRestriction(db, world);

      const nonstructural = await afterRestriction(
        db,
        world,
        "without_structural",
      );

      const dnp = await afterRestriction(db, world, "do_not_publish");

      const sharedHead = readRequiredRow(
        before.find((h) => h.release_id === indirect),
      ).id;

      expect(nonstructural.find((h) => h.id === sharedHead)?.status).toBe(
        "live",
      );
      expect(dnp.find((h) => h.id === sharedHead)?.status).toBe("withdrawn");

      const expected = (
        release: string,
        status: string,
        cause: string | null,
      ) => {
        const initial = before.find((row) => row.release_id === release);
        expect(initial).toBeDefined();

        const result = old.find(
          (row) => row.id === readRequiredRow(initial).id,
        );

        expect(
          result,
          readRequiredRow(initial).path ?? readRequiredRow(initial).id,
        ).toMatchObject({
          status,
          withdrawal_cause: cause,
        });
      };

      for (const id of [
        world.releases.restrict,
        text,
        indirect,
        menu,
        directFund,
        designation,
        rich,
      ]) {
        expected(id, "withdrawn", "worker_restriction");
      }

      expected(unreadable, "withdrawn", "manual");
      expected(world.releases.home, "live", null);
      expected(foreign, "live", null);
      expected(descendant, "live", null);

      const archived = before.find(
        (row) => row.path === "/worker-restricted-archive",
      );

      expect(archived?.status).toBe("withdrawn");
      expect(
        old.find((row) => row.id === readRequiredRow(archived).id)?.path,
      ).toBeNull();
      const legacyIndex = await add("/index", { title: "Old index" });

      const legacyHead = readRequiredRow(
        (await heads(db)).find((head) => head.release_id === legacyIndex),
      );

      expect(legacyHead.status).toBe("live");
      await db.query(await readFile(file, "utf-8"));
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

      for (const [mode, prior] of [
        ["without_structural", nonstructural],
        ["do_not_publish", dnp],
      ] as const) {
        expect(
          (await afterRestriction(db, world, mode)).filter(
            (h) => h.id !== legacyHead.id,
          ),
        ).toEqual(prior);
      }

      console.info(
        `Compared ${old.length} release heads against the predecessor.`,
      );
    } finally {
      await replay.close();
    }
  }, 600_000);

  it("screens already-published index links on upgrade and again when home is restricted", async () => {
    const file = migration(SUFFIX);
    const replay = new Replay(ADMIN_URL, true);

    try {
      await replay.build((name) => name >= nodePath.basename(file));
      const db = await replay.db();
      const giving = await createGivingWorld(db, journeyAccounts());
      const world = await seedReleaseWorld(db, giving, 0);

      const worker = readText(
        readColumn(
          (
            await db.query(
              "select ministry_assignment_id from public.site_releases where id=$1",
              [world.releases.restrict],
            )
          ).rows[0],
          "ministry_assignment_id",
        ),
      );

      await withdrawPath(db, world, "/");
      await restrictWorker(db, world);

      const add = (
        path: string | null,
        body: unknown,
        extra: Partial<Parameters<typeof insertRelease>[2]> = {},
      ) =>
        insertRelease(db, world, {
          tenant: world.tenant,
          site: world.site,
          kind: "page",
          path,
          body,
          ...extra,
        });

      const home = await add(
        "/",
        {},
        { subject: { kind: "missionary", worker }, reach: "link_only" },
      );

      const unsafe = await add("/listed", {
        blocks: [{ buttonHref: "/index" }],
      });

      const menu = await add(
        null,
        { items: [{ href: "/index/?org=a" }] },
        { kind: "navigation" },
      );

      const allowed = await add(
        "/shared",
        { href: "/index" },
        { reach: "link_only" },
      );

      const ordinary = await add("/ordinary", {
        href: "/index/child",
        title: "/index",
      });

      const encoded = await add("/encoded", { href: "/%69ndex" });
      const otherSite = { tenant: giving.tenants.B, site: giving.sites.siteB };
      await add("/", {}, otherSite);
      const other = await add("/listed", { href: "/index" }, otherSite);

      const organizationFundLink = async (
        name: string,
        active: boolean,
        visibility: "listed" | "hidden",
      ) => {
        const site = readRequiredRow(
          (
            await db.query<{ id: string }>(
              "insert into public.sites (tenant_id, name) values ($1,$2) returning id",
              [world.tenant, name],
            )
          ).rows[0],
        ).id;

        const fund = readRequiredRow(
          (
            await db.query<{ id: string }>(
              `insert into public.funds (tenant_id, legal_entity_id, name, fund_kind, is_active, public_visibility)
           select tenant_id, legal_entity_id, $2, 'organization', $3, $4
           from public.funds where id = $1 returning id`,
              [giving.funds.A1, name, active, visibility],
            )
          ).rows[0],
        ).id;

        await add("/", {}, { site, subject: { kind: "project", fund } });

        return await add(
          "/listed",
          { href: "/index" },
          { site, reach: "listed" },
        );
      };

      const closedFundLink = await organizationFundLink(
        "Closed fund",
        false,
        "listed",
      );

      const hiddenFundLink = await organizationFundLink(
        "Hidden fund",
        true,
        "hidden",
      );

      const openFundLink = await organizationFundLink(
        "Open fund",
        true,
        "listed",
      );

      const legacySelf = await add("/index", { href: "/index" });

      const releases = [
        home,
        unsafe,
        menu,
        allowed,
        ordinary,
        encoded,
        other,
        legacySelf,
        closedFundLink,
        hiddenFundLink,
        openFundLink,
      ];

      const before = await heads(db);

      const history = () =>
        db.query(
          "select to_jsonb(r) as release from public.site_releases r where id=any($1::uuid[]) order by id",
          [releases],
        );

      const original = (await history()).rows;
      expect(original).toHaveLength(releases.length);
      await db.query(await readFile(file, "utf-8"));
      const upgraded = await heads(db);

      const lookup = (rows: Head[], release: string) =>
        rows.find(
          (h) =>
            h.id ===
            readRequiredRow(before.find((b) => b.release_id === release)).id,
        );

      expect.soft(lookup(upgraded, legacySelf)).toMatchObject({
        status: "withdrawn",
        withdrawal_cause: "manual",
        release_id: null,
        path: null,
      });

      for (const id of [unsafe, menu, closedFundLink, hiddenFundLink]) {
        expect.soft(lookup(upgraded, id)).toMatchObject({
          status: "withdrawn",
          release_id: null,
          path: null,
          withdrawal_cause: "worker_restriction",
        });
      }

      for (const id of [
        home,
        allowed,
        ordinary,
        encoded,
        other,
        openFundLink,
      ]) {
        expect(lookup(upgraded, id)).toEqual(lookup(before, id));
      }

      await db.query(
        "update public.parties set security_level='high_risk' where tenant_id=$1 and id=$2",
        [world.tenant, world.restrictParty],
      );
      expect(lookup(await heads(db), allowed)?.status).toBe("withdrawn");
      expect((await history()).rows).toEqual(original);
    } finally {
      await replay.close();
    }
  }, 600_000);
});
