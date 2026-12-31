import { randomUUID } from "node:crypto";

import { Client } from "pg";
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

import { readColumn, readText } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import {
  admissionIds,
  insertRelease,
  seedAdmission,
} from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("Public page trail", () => {
  const id = admissionIds();
  const site = { tenant: id.TA, site: id.sites.a };
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
    await db.query("begin");
    await seedAdmission(db, id);
  });

  beforeEach(async () => {
    await db.query("savepoint example");
  });

  afterEach(async () => {
    await db.query("rollback to savepoint example");
  });

  afterAll(async () => {
    await db.query("rollback");
    await db.end();
  });

  async function publish(
    path: string,
    title: string,
    options: Partial<Parameters<typeof insertRelease>[2]> = {},
  ) {
    const release = await insertRelease(db, id, {
      ...site,
      ...options,
      kind: "page",
      path,
      body: { title, slug: path.split("/").at(-1) ?? "home" },
    });

    const { rows } = await db.query(
      "select doc_id from public.site_releases where id = $1",
      [release],
    );

    return readText(readColumn(rows[0], "doc_id"));
  }

  async function readTrail(path: string, host = id.hosts.a, role = "anon") {
    await db.query(`set local role ${role}`);

    const result = await db.query<{ path: string; title: string }>(
      "select path, title from public.read_public_page_trail($1, $2)",
      [host, path],
    );

    await db.query("reset role");

    return result.rows;
  }

  it("returns live listed ancestors in order from top to parent and omits the current page", async () => {
    await publish("/ministry", "Our ministry");
    await publish("/ministry/regions", "Regions");
    await publish("/ministry/regions/north", "North region");

    await expect(readTrail("/ministry/regions/north")).resolves.toEqual([
      { path: "/ministry", title: "Our ministry" },
      { path: "/ministry/regions", title: "Regions" },
    ]);
    await expect(readTrail("/")).resolves.toEqual([]);
    await expect(readTrail("/ministry")).resolves.toEqual([]);
  });

  it("omits link-only, withdrawn, and non-servable ancestors immediately", async () => {
    const rootId = await publish("/work", "Our work");
    await publish("/work/private", "Private section", { reach: "link_only" });
    await publish("/work/private/story", "Story");

    await expect(readTrail("/work/private/story")).resolves.toEqual([
      { path: "/work", title: "Our work" },
    ]);

    await publish("/work/unservable", "Unservable section", {
      workers: [randomUUID()],
    });
    await publish("/work/unservable/story", "Story");

    await expect(readTrail("/work/unservable/story")).resolves.toEqual([
      { path: "/work", title: "Our work" },
    ]);

    await db.query(
      "update public.site_release_heads set status = 'withdrawn', withdrawal_cause = 'manual', release_id = null, path = null where doc_id = $1",
      [rootId],
    );

    await expect(readTrail("/work/private/story")).resolves.toEqual([]);
  });

  it("screens ancestor titles and paths against protected worker names with the live publish rule", async () => {
    await db.query(
      "update public.parties set display_name = 'Miriam Solberg', public_alias = 'M.S.' where id = $1",
      [id.parties.restricted],
    );
    await publish("/stories", "Stories from Miriam Solberg");
    await publish("/stories/field", "Field updates");
    await publish("/stories/field/spring", "Spring note");

    await expect(readTrail("/stories/field/spring")).resolves.toEqual([
      { path: "/stories/field", title: "Field updates" },
    ]);

    await publish("/miriam-solberg", "Northern team");
    await publish("/miriam-solberg/news", "News");
    await publish("/miriam-solberg/news/may", "May letter");

    await expect(readTrail("/miriam-solberg/news/may")).resolves.toEqual([]);

    await publish("/field", "Field work");
    await publish("/field/miriam-solberg", "Northern team");
    await publish("/field/miriam-solberg/may", "May letter");

    await expect(readTrail("/field/miriam-solberg/may")).resolves.toEqual([
      { path: "/field", title: "Field work" },
    ]);
  });

  it("screens only the pages above, with any plan the database chooses", async () => {
    await publish("/ministry", "Our ministry");
    await publish("/ministry/regions", "Regions");
    await publish("/ministry/regions/north", "North region");

    for (const number of [1, 2, 3, 4, 5, 6, 7, 8]) {
      await publish(`/other-${number}`, `Other ${number}`);
    }

    const screened = async () => {
      const { rows } = await db.query<{ calls: number }>(
        "select coalesce(sum(calls), 0)::integer as calls from pg_stat_xact_user_functions where funcname = 'screen_publish_withheld_names'",
      );

      return rows[0]?.calls ?? 0;
    };

    await db.query("set local track_functions = 'all'");
    await db.query("set local plan_cache_mode = force_generic_plan");
    await db.query("set local enable_nestloop = off");
    const before = await screened();
    await expect(readTrail("/ministry/regions/north")).resolves.toHaveLength(2);
    await expect(screened()).resolves.toBe(before + 2);
  });

  it("reflects renamed ancestors immediately from live heads", async () => {
    const parentId = await publish("/about", "About");
    await publish("/about/team", "Team");

    await expect(readTrail("/about/team")).resolves.toEqual([
      { path: "/about", title: "About" },
    ]);

    await publish("/who-we-are", "Who we are", { pageId: parentId });
    await publish("/who-we-are/team", "Team");

    await expect(readTrail("/who-we-are/team")).resolves.toEqual([
      { path: "/who-we-are", title: "Who we are" },
    ]);
  });

  it("isolates matching paths across two sites in one organization and returns no rows for unknown, inactive, suspended, or foreign hosts", async () => {
    await publish("/mercy", "Mercy A");
    await publish("/mercy/team", "Mercy team A");
    await publish("/mercy", "Mercy A3", { site: id.sites.a3 });
    await publish("/mercy/team", "Mercy team A3", { site: id.sites.a3 });
    await publish("/mercy", "Mercy B", { tenant: id.TB, site: id.sites.b });
    await publish("/mercy/team", "Mercy team B", {
      tenant: id.TB,
      site: id.sites.b,
    });
    await publish("/only-a", "Only A");
    await publish("/only-a/team", "Only A team");

    await expect(readTrail("/mercy/team", id.hosts.a)).resolves.toEqual([
      { path: "/mercy", title: "Mercy A" },
    ]);
    await expect(readTrail("/mercy/team", id.hosts.a3)).resolves.toEqual([
      { path: "/mercy", title: "Mercy A3" },
    ]);
    await expect(readTrail("/mercy/team", id.hosts.b)).resolves.toEqual([
      { path: "/mercy", title: "Mercy B" },
    ]);
    await expect(readTrail("/only-a/team", id.hosts.a)).resolves.toEqual([
      { path: "/only-a", title: "Only A" },
    ]);
    await expect(readTrail("/only-a/team", id.hosts.a3)).resolves.toEqual([]);
    await expect(readTrail("/only-a/team", id.hosts.b)).resolves.toEqual([]);
    await expect(readTrail("/mercy/team", id.hosts.unknown)).resolves.toEqual(
      [],
    );
    await expect(readTrail("/mercy/team", id.hosts.inactive)).resolves.toEqual(
      [],
    );
    await expect(readTrail("/mercy/team", id.hosts.suspended)).resolves.toEqual(
      [],
    );
    await expect(readTrail("/mercy/team", id.hosts.ready)).resolves.toEqual([]);
    await expect(readTrail("/mercy/team", id.hosts.account)).resolves.toEqual(
      [],
    );
  });
});
