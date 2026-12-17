import { readRows } from "../../../fixtures/pg-results";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import {
  admissionIds,
  insertRelease,
  seedAdmission,
  releaseFor,
} from "./public-admission-fixture";

import type { Seeded } from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const PATH = "/about-us";

function padded(host: string, bytes: number): string {
  return `${host}:${"0".repeat(bytes - host.length - 1)}`;
}

type Answers = {
  verified: unknown[];
  home: unknown[];
  admitted: unknown[];
  body: unknown[];
};

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 4d: one host spelling rule for the four anonymous name reads, on the real database",
  () => {
    const id = admissionIds();
    let db: Client;
    let seeded: Seeded;
    const generations = new Map<string, string>();

    async function prepareHostFixture() {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
      await db.query("begin");
      seeded = await seedAdmission(db, id);

      const frenchRelease = await insertRelease(db, id, {
        tenant: id.TA,
        site: id.sites.a,
        path: "/fr-only",
        kind: "page",
        locale: "fr",
      });

      const heads = await db.query(
        "select locale, status from public.site_release_heads where release_id = $1",
        [frenchRelease],
      );

      expect(heads.rows).toEqual([{ locale: "fr", status: "live" }]);

      const names = await db.query<{ host: string; generation: string }>(
        "select host, generation from public.site_domains where host = any($1::text[])",
        [[id.hosts.a, id.hosts.a3]],
      );

      expect(names.rows).toHaveLength(2);

      for (const row of names.rows) {
        generations.set(row.host, row.generation);
      }

      await db.query(
        "insert into public.donor_portal_hosts (tenant_id, primary_domain) values ($1, $2)",
        [id.TA, id.hosts.account],
      );
    }

    beforeAll(prepareHostFixture);

    afterAll(async () => {
      await db?.query("rollback").catch(() => undefined);
      await db?.end();
    });

    async function asAnon(sql: string, params: unknown[]): Promise<unknown[]> {
      await db.query("savepoint read");

      try {
        await db.query("set local role anon");

        return readRows((await db.query(sql, params)).rows);
      } finally {
        await db.query("rollback to savepoint read");
      }
    }

    async function answers(host: string | null): Promise<Answers> {
      const release = releaseFor(seeded.releases, PATH);

      return {
        verified: await asAnon(
          "select tenant_id, site_id from public.resolve_verified_host($1)",
          [host],
        ),
        home: await asAnon(
          "select primary_domain from public.resolve_home_host($1)",
          [host],
        ),
        admitted: await asAnon(
          "select tenant_id, release_id, listed from public.admit_public_request($1, $2)",
          [host, PATH],
        ),
        body: await asAnon(
          "select body from public.read_public_release($1, $2, $3)",
          [host, PATH, release],
        ),
      };
    }

    it("keeps the legacy and expanded admission functions under the same execution grants", async () => {
      const functions = ["admit_public_request", "admit_public_request_v2"];

      const { rows } = await db.query(
        `select p.proname, p.proowner::regrole::text as owner, p.provolatile, p.proparallel,
                p.prosecdef, p.proconfig,
                array(select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
                        from aclexplode(p.proacl) as a
                       where a.privilege_type = 'EXECUTE' order by 1) as grantees
           from pg_proc as p where p.oid = any($1::regprocedure[])
          order by p.proname`,
        [functions.map((name) => `public.${name}(text,text)`)],
      );

      expect(rows).toEqual(
        functions.map((proname) => ({
          proname,
          owner: "postgres",
          provolatile: "s",
          proparallel: "u",
          prosecdef: true,
          proconfig: ['search_path=""'],
          grantees: ["anon", "authenticated", "postgres", "service_role"],
        })),
      );
    });

    it.each([
      ["a", "/about-us", true],
      ["a3", "/about-us", null],
      ["a", "/fr-only", null],
      ["a", "/w-restricted-link", false],
      ["a", "/missing", null],
      ["a", "/withdrawn", null],
      ["a", "/w-dnp", null],
      ["a", "/b-only", null],
      ["a", "/about-us/", null],
      ["a", null, null],
      ["ready", "/about-us", null],
      ["inactive", "/", null],
      ["suspended", "/", null],
      ["account", "/", null],
    ] as const)(
      "one anonymous read agrees with both legacy answers for %s %s",
      async (name, path, listed) => {
        const host = id.hosts[name];

        const standing =
          name === "a" || name === "a3"
            ? [
                {
                  tenant_id: id.TA,
                  release_id: null,
                  listed: null,
                  site_id: id.sites[name],
                  generation: generations.get(host),
                },
              ]
            : [];

        const admitted =
          listed === null
            ? []
            : [{ ...standing[0], release_id: seeded.releases[path], listed }];

        const page = path === null ? standing : admitted;

        const legacy = "select * from public.admit_public_request($1, $2)";
        await expect(asAnon(legacy, [host, null])).resolves.toEqual(standing);
        await expect(asAnon(legacy, [host, path])).resolves.toEqual(page);

        const expected = page.length
          ? page
          : standing.map((row) => ({ ...row, tenant_id: null }));

        await expect(
          asAnon("select * from public.admit_public_request_v2($1, $2)", [
            host,
            path,
          ]),
        ).resolves.toEqual(expected);
      },
    );

    it("answers the Site's own name through all four (guard)", async () => {
      const own = await answers(id.hosts.a);
      expect(own.verified).toEqual([{ tenant_id: id.TA, site_id: id.sites.a }]);
      expect(own.home).toEqual([{ primary_domain: id.hosts.account }]);
      expect(own.admitted).toEqual([
        { tenant_id: id.TA, release_id: seeded.releases[PATH], listed: true },
      ]);
      expect(own.body).toHaveLength(1);
    });

    it("spells the long names at the byte lengths they are named for (guard)", () => {
      expect(Buffer.byteLength(padded(id.hosts.a, 300))).toBe(300);
      expect(Buffer.byteLength(padded(id.hosts.a, 301))).toBe(301);
    });

    it.each<[string, (host: string) => string]>([
      ["with a port", (host) => `${host}:3168`],
      ["with a trailing dot", (host) => `${host}.`],
      ["with a trailing dot and a port", (host) => `${host}.:3168`],
      ["in upper case", (host) => host.toUpperCase()],
      ["at 300 bytes", (host) => padded(host, 300)],
    ])(
      "the name %s reaches the same organization through all four",
      async (_label, spell) => {
        const spelled = spell(id.hosts.a);
        const spelledAnswers = await answers(spelled);
        const canonicalAnswers = await answers(id.hosts.a);
        expect(spelledAnswers, spelled).toEqual(canonicalAnswers);
      },
    );

    it.each<[string, (host: string) => string | null]>([
      ["at 301 bytes", (host) => padded(host, 301)],
      ["empty", () => ""],
      ["null", () => null],
    ])(
      "the name %s reaches nothing through all four",
      async (_label, spell) => {
        const spelled = spell(id.hosts.a);
        await expect(answers(spelled), String(spelled)).resolves.toEqual({
          verified: [],
          home: [],
          admitted: [],
          body: [],
        });
      },
    );
  },
);
