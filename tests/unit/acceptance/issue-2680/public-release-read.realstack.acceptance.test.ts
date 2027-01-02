import { readRequiredRow, readText } from "../../../fixtures/pg-results";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import type { QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { findPageStarter } from "../../../../apps/admin/src/cms/starters";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import {
  ADMISSION_TABLES,
  ADMITTED_PATHS,
  REFUSED_PATHS,
  admissionIds,
  insertRelease,
  seedAdmission,
  releaseFor,
} from "./public-admission-fixture";

import type { Seeded } from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

function compareAccess(
  a: (string | null | undefined)[],
  b: (string | null | undefined)[],
) {
  const left = a.join(",");
  const right = b.join(",");

  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

const READ = "public.read_public_release(text,text,uuid)";

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 4d: the public release body read on the real database",
  () => {
    const id = admissionIds();
    let db: Client;
    let seeded: Seeded;
    const bodies: Record<string, { path: string; marker: string }> = {};

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
      await db.query("begin");
      seeded = await seedAdmission(db, id);

      for (const [key, release] of Object.entries(seeded.releases)) {
        const marker = randomUUID();
        bodies[release] = { path: key, marker };
        await db.query("savepoint mark");
        await db.query("set local session_replication_role = replica");
        await db.query(
          "update public.site_releases set body = jsonb_build_object('marker', $2::text) where id = $1",
          [release, marker],
        );
        await db.query("release savepoint mark");
      }

      await db.query("set local session_replication_role = origin");
    });

    afterAll(async () => {
      await db?.query("rollback").catch(() => undefined);
      await db?.end();
    });

    async function read<T extends QueryResultRow>(
      sql: string,
      params: unknown[] = [],
      role?: string,
    ): Promise<T[]> {
      await db.query("savepoint read");

      try {
        if (role) {
          await db.query(`set local role ${role}`);
        }

        return (await db.query<T>(sql, params)).rows;
      } finally {
        await db.query("rollback to savepoint read");
      }
    }

    it("assigns every page and menu to the public audience", async () => {
      await expect(
        read(
          "select doc_kind, audience from public.site_releases where id = any($1::uuid[]) order by doc_kind",
          [
            [
              seeded.navigationRelease,
              releaseFor(seeded.releases, "/about-us"),
            ],
          ],
        ),
      ).resolves.toEqual([
        { doc_kind: "navigation", audience: "public" },
        { doc_kind: "page", audience: "public" },
      ]);
    });

    it.each([null, "", "Public", "staff", "public,donor"])(
      "refuses an audience of %s when storing a release",
      async (audience) => {
        await expect(
          read(
            `insert into public.site_releases
           select (jsonb_populate_record(r, jsonb_build_object('audience', $2::text))).*
             from public.site_releases r where id = $1`,
            [seeded.navigationRelease, audience],
          ),
        ).rejects.toMatchObject(
          audience === null
            ? { code: "23502", column: "audience" }
            : { code: "23514", constraint: "site_releases_audience_check" },
        );
      },
    );

    const body = (
      host: string | null,
      path: string | null,
      release: string | null,
      role = "anon",
    ) =>
      read<{ body: { marker?: string } }>(
        "select body from public.read_public_release($1, $2, $3)",
        [host, path, release],
        role,
      );

    it.each(ADMITTED_PATHS)(
      "reads %s's body with its Site's name, its path and the release admission answers",
      async (path) => {
        const release = releaseFor(seeded.releases, path);

        const marker = readRequiredRow(bodies[release]).marker;

        const withFunds = [
          "/p-closed",
          "/f-open",
          "/f-hidden",
          "/f-worker",
        ].includes(path);

        const expected = withFunds
          ? { marker, hasFundReferences: true }
          : { marker };

        await expect(body(id.hosts.a, path, release)).resolves.toEqual([
          { body: expected },
        ]);
      },
    );

    it("keeps pages with ordinary absolute and template links cacheable", async () => {
      const path = "/other-links";

      const content = {
        blocks: [
          { primaryCtaHref: "https:about-us" },
          { buttonHref: "/give" },
          { fields: { url: "https://partner.example.org/partners" } },
        ],
      };

      await db.query("savepoint ordinary");

      try {
        const release = await insertRelease(db, id, {
          tenant: id.TA,
          site: id.sites.a,
          kind: "page",
          path,
          body: content,
        });

        await expect(body(id.hosts.a, path, release)).resolves.toEqual([
          { body: content },
        ]);
      } finally {
        await db.query("rollback to savepoint ordinary");
      }
    });

    it("projects already published starter Give links from the release subject without changing the stored body", async () => {
      const path = "/legacy-school";
      const fund = id.funds.open;
      const target = `/checkout?fund_id=${fund}`;

      const general = {
        blockType: "call-to-action",
        buttonLabel: "General giving",
        buttonHref: "/give",
      };

      const original = {
        family: "project",
        fundId: fund,
        blocks: [...(findPageStarter("project")?.layout() ?? []), general],
      };

      await db.query("savepoint starter");

      try {
        const release = await insertRelease(db, id, {
          tenant: id.TA,
          site: id.sites.a,
          kind: "page",
          path,
          subject: { kind: "project", fund },
          body: original,
        });

        const expectLinks = (href: string) =>
          expect(body(id.hosts.a, path, release)).resolves.toMatchObject([
            {
              body: {
                hasFundReferences: true,
                blocks: [
                  { primaryCtaHref: href },
                  { blockType: "rich-text" },
                  { buttonHref: href },
                  general,
                ],
              },
            },
          ]);

        await expectLinks(target);
        await db.query(
          "update public.funds set is_active = false where id = $1",
          [fund],
        );
        await expectLinks("");
        await db.query(
          "update public.funds set is_active = true where id = $1",
          [fund],
        );
        await expectLinks(target);
        await expect(
          read("select body from public.site_releases where id = $1", [
            release,
          ]),
        ).resolves.toEqual([{ body: original }]);
      } finally {
        await db.query("rollback to savepoint starter");
      }
    });

    it("hides only unavailable Give links and the bound ID, then restores the original links without republishing", async () => {
      const path = "/support";
      const fund = id.funds.open;
      const give = `/checkout?fund_id=${fund}`;
      const other = `/checkout?fund_id=${id.funds.worker}`;

      const content = {
        title: "School",
        fundId: fund,
        blocks: [
          { primaryCtaHref: give, primaryCtaLabel: "Give" },
          { buttonHref: `https://${id.hosts.a}/checkout?%66und_id=${fund}` },
          { buttonHref: other },
          { buttonHref: "/about-us" },
        ],
        content: { root: { children: [{ fields: { url: give } }] } },
      };

      await db.query("savepoint visibility");

      try {
        const release = await insertRelease(db, id, {
          tenant: id.TA,
          site: id.sites.a,
          kind: "page",
          path,
          subject: { kind: "project", fund },
          funds: [id.funds.worker],
          body: content,
        });

        const visible = [{ body: { ...content, hasFundReferences: true } }];
        await expect(body(id.hosts.a, path, release)).resolves.toEqual(visible);
        await db.query(
          "update public.funds set public_visibility = 'hidden' where id = $1",
          [fund],
        );
        await expect(body(id.hosts.a, path, release)).resolves.toEqual([
          {
            body: {
              title: "School",
              hasFundReferences: true,
              blocks: [
                { primaryCtaHref: "", primaryCtaLabel: "Give" },
                { buttonHref: "" },
                { buttonHref: other },
                { buttonHref: "/about-us" },
              ],
              content: { root: { children: [{ fields: { url: "" } }] } },
            },
          },
        ]);
        await db.query(
          "update public.funds set public_visibility = 'direct_link_only' where id = $1",
          [fund],
        );
        await expect(body(id.hosts.a, path, release)).resolves.toEqual(visible);
      } finally {
        await db.query("rollback to savepoint visibility");
      }
    });

    it("reads the same body to authenticated and service_role", async () => {
      const release = releaseFor(seeded.releases, "/about-us");

      for (const role of ["authenticated", "service_role"]) {
        await expect(
          body(id.hosts.a, "/about-us", release, role),
          role,
        ).resolves.toEqual([
          { body: { marker: readRequiredRow(bodies[release]).marker } },
        ]);
      }
    });

    it.each<[string, () => [string | null, string | null, string | null]]>([
      [
        "another organization's name with A's path and release",
        () => [
          id.hosts.b,
          "/about-us",
          releaseFor(seeded.releases, "/about-us"),
        ],
      ],
      [
        "another Site of A with A's path and release",
        () => [
          id.hosts.a3,
          "/about-us",
          releaseFor(seeded.releases, "/about-us"),
        ],
      ],
      [
        "A's name and release on another path",
        () => [id.hosts.a, "/a-only", releaseFor(seeded.releases, "/about-us")],
      ],
      [
        "A's name and path with another live release of A",
        () => [id.hosts.a, "/about-us", releaseFor(seeded.releases, "/a-only")],
      ],
      [
        "A's name and path with B's release",
        () => [
          id.hosts.a,
          "/about-us",
          releaseFor(seeded.releases, "b /b-only"),
        ],
      ],
      [
        "B's name and path with B's release asked on A's name",
        () => [id.hosts.a, "/b-only", releaseFor(seeded.releases, "b /b-only")],
      ],
      [
        "a withdrawn page's release",
        () => [
          id.hosts.a,
          "/withdrawn",
          releaseFor(seeded.releases, "/withdrawn"),
        ],
      ],
      [
        "a restricted subject on a listed page",
        () => [
          id.hosts.a,
          "/w-restricted-listed",
          releaseFor(seeded.releases, "/w-restricted-listed"),
        ],
      ],
      [
        "an inactive Site's home",
        () => [
          id.hosts.inactive,
          "/",
          releaseFor(seeded.releases, "inactive /"),
        ],
      ],
      [
        "a suspended organization's home",
        () => [
          id.hosts.suspended,
          "/",
          releaseFor(seeded.releases, "suspended /"),
        ],
      ],
      [
        "a name that does not serve the website",
        () => [id.hosts.account, "/", releaseFor(seeded.releases, "/")],
      ],
      [
        "a ready name",
        () => [id.hosts.ready, "/", releaseFor(seeded.releases, "/")],
      ],
      [
        "an unknown name",
        () => [id.hosts.unknown, "/", releaseFor(seeded.releases, "/")],
      ],
      ["a random release", () => [id.hosts.a, "/", randomUUID()]],
      [
        "the navigation release",
        () => [id.hosts.a, "/", seeded.navigationRelease],
      ],
      ["no name", () => [null, "/", releaseFor(seeded.releases, "/")]],
      ["no path", () => [id.hosts.a, null, releaseFor(seeded.releases, "/")]],
      ["no release", () => [id.hosts.a, "/", null]],
      [
        "a trailing slash",
        () => [
          id.hosts.a,
          "/about-us/",
          releaseFor(seeded.releases, "/about-us"),
        ],
      ],
      [
        "another spelling of the path",
        () => [
          id.hosts.a,
          "/About-Us",
          releaseFor(seeded.releases, "/about-us"),
        ],
      ],
    ])("reads nothing for %s", async (_label, args) => {
      await expect(body(...args())).resolves.toEqual([]);
    });

    it.each(REFUSED_PATHS)(
      "reads nothing for %s, which admission refuses",
      async (path) => {
        await expect(
          body(id.hosts.a, path, seeded.releases[path] ?? randomUUID()),
        ).resolves.toEqual([]);
      },
    );

    it("reads a republished page's new release and nothing for its old one", async () => {
      await db.query("savepoint republish");

      try {
        const old = releaseFor(seeded.releases, "/a-only");

        const owner = await db.query<{ doc_id: string }>(
          "select doc_id from public.site_release_heads where tenant_id = $1 and site_id = $2 and release_id=$3",
          [id.TA, id.sites.a, old],
        );

        const fresh = await insertRelease(db, id, {
          pageId: readText(readRequiredRow(owner.rows[0]).doc_id),
          tenant: id.TA,
          site: id.sites.a,
          path: "/a-only",
          kind: "page",
          body: { marker: "fresh" },
        });

        await expect(body(id.hosts.a, "/a-only", old)).resolves.toEqual([]);
        await expect(body(id.hosts.a, "/a-only", fresh)).resolves.toEqual([
          { body: { marker: "fresh" } },
        ]);
      } finally {
        await db.query("rollback to savepoint republish");
      }
    });

    it("reads a body exactly when admission answers that release, over every name, path and release", async () => {
      const hosts = [...Object.values(id.hosts), null];

      const paths = [
        ...new Set(
          Object.keys(seeded.releases).map((key) =>
            key.slice(key.lastIndexOf(" ") + 1),
          ),
        ),
        "/nothing-here",
        null,
      ];

      const releases = [
        ...Object.values(seeded.releases),
        seeded.navigationRelease,
        randomUUID(),
        null,
      ];

      const rows = await read<{
        host: string | null;
        path: string | null;
        release: string | null;
        reads: boolean;
        admits: boolean;
      }>(
        `select h.host, p.path, r.release,
                exists (select 1 from public.read_public_release(h.host, p.path, r.release)) as reads,
                exists (select 1 from public.admit_public_request(h.host, p.path) as a
                         where a.release_id = r.release) as admits
           from unnest($1::text[]) as h(host),
                unnest($2::text[]) as p(path),
                unnest($3::uuid[]) as r(release)`,
        [hosts, paths, releases],
        "anon",
      );

      expect(rows.filter((row) => row.reads !== row.admits)).toEqual([]);
      expect(
        rows
          .filter((row) => row.reads)
          .map((row) => [row.host, row.path, row.release])
          .sort(compareAccess),
      ).toEqual(
        [
          ...ADMITTED_PATHS.map((path) => [
            id.hosts.a,
            path,
            seeded.releases[path],
          ]),
          [id.hosts.b, "/b-only", seeded.releases["b /b-only"]],
        ].sort(compareAccess),
      );
    });

    describe("a release's body never changes", () => {
      it.each([
        ["its body", "body = '{}'::jsonb"],
        ["its reach", "reach = 'link_only'"],
        ["its path", "path = '/elsewhere'"],
      ])("refuses an update of %s, even by the owner", async (_label, set) => {
        await db.query("savepoint immutable");

        try {
          await expect(
            db.query(`update public.site_releases set ${set} where id = $1`, [
              seeded.releases["/about-us"],
            ]),
          ).rejects.toMatchObject({ code: "23514" });
        } finally {
          await db.query("rollback to savepoint immutable");
        }
      });

      it("still lets a release be deleted, as an organization's removal does", async () => {
        await db.query("savepoint remove");

        try {
          const { rowCount } = await db.query(
            "delete from public.site_releases where id = $1",
            [seeded.releases["/withdrawn"]],
          );

          expect(rowCount).toBe(1);
        } finally {
          await db.query("rollback to savepoint remove");
        }
      });

      it("is enforced by an ordinary row trigger before update, with no client grant to update", async () => {
        const triggers = await read(
          `select t.tgname, t.tgenabled, pg_get_triggerdef(t.oid) as def
             from pg_trigger t
            where t.tgrelid = 'public.site_releases'::regclass and not t.tgisinternal
            order by t.tgname`,
        );

        expect(triggers).toEqual([
          {
            tgname: "refuse_erased_names",
            tgenabled: "O",
            def: "CREATE TRIGGER refuse_erased_names BEFORE INSERT ON public.site_releases FOR EACH ROW EXECUTE FUNCTION private.refuse_erased_names()",
          },
          {
            tgname: "refuse_erased_person",
            tgenabled: "O",
            def: "CREATE TRIGGER refuse_erased_person BEFORE INSERT ON public.site_releases FOR EACH ROW EXECUTE FUNCTION private.refuse_erased_person()",
          },
          {
            tgname: "site_releases_immutable",
            tgenabled: "O",
            def: "CREATE TRIGGER site_releases_immutable BEFORE UPDATE ON public.site_releases FOR EACH ROW EXECUTE FUNCTION private.refuse_site_release_change()",
          },
        ]);

        const updaters = await read(
          `select r as role from unnest(array['anon','authenticated','service_role','tenant_guard']) r
            where has_table_privilege(r, 'public.site_releases', 'UPDATE')
               or exists (select 1 from pg_attribute a
                           where a.attrelid = 'public.site_releases'::regclass and a.attnum > 0
                             and has_column_privilege(r, a.attrelid, a.attnum, 'UPDATE'))`,
        );

        expect(updaters).toEqual([]);
      });
    });

    describe("its grants", () => {
      it("is a stable definer owned by postgres, with an empty search path, returning the body alone", async () => {
        const rows = await read(
          `select pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer,
                  p.provolatile as volatility, p.proconfig as config,
                  pg_get_function_identity_arguments(p.oid) as args,
                  pg_get_function_result(p.oid) as result
             from pg_proc p
            where p.oid = $1::regprocedure`,
          [READ],
        );

        expect(rows).toEqual([
          {
            owner: "postgres",
            definer: true,
            volatility: "s",
            config: ['search_path=""'],
            args: "p_host text, p_path text, p_release_id uuid",
            result: "TABLE(body jsonb)",
          },
        ]);
      });

      it("lets anon, authenticated and service_role execute it, and PUBLIC not", async () => {
        const rows = await read(
          `select coalesce(array_agg(case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
                                     order by case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end), '{}') as grantees
             from pg_proc p, aclexplode(p.proacl) a
            where p.oid = $1::regprocedure
              and a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner`,
          [READ],
        );

        expect(readRequiredRow(rows[0]).grantees).toEqual([
          "anon",
          "authenticated",
          "service_role",
        ]);
      });

      it("lets no client role execute the trigger function", async () => {
        const rows = await read(
          `select r as role from unnest(array['anon','authenticated','service_role','tenant_guard']) r
            where has_function_privilege(r, 'private.refuse_site_release_change()', 'EXECUTE')`,
        );

        expect(rows).toEqual([]);
      });

      it.each(ADMISSION_TABLES)(
        "leaves anon no column of %s to read beneath it",
        async (table) => {
          const rows = await read(
            `select a.attname from pg_attribute a
              where a.attrelid = ('public.' || $1)::regclass and a.attnum > 0 and not a.attisdropped
                and has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT')`,
            [table],
          );

          expect(rows).toEqual([]);
        },
      );
    });
  },
);
