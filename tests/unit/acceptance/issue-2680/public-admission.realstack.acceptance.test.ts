import { readRequiredRow } from "../../../fixtures/pg-results";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import type { QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { pgError, ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import {
  ADMISSION_TABLES,
  ADMITTED_PATHS,
  REFUSED_PATHS,
  admissionIds,
  platformOperator,
  releaseFor,
  releaseState,
  seedAdmission,
} from "./public-admission-fixture";

import type { Seeded } from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

type Row = {
  tenant_id: string;
  release_id: string | null;
  listed: boolean | null;
};

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 4c: public admission on the real database",
  () => {
    const id = admissionIds();
    let db: Client;
    let seeded: Seeded;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
      await db.query("begin");
      seeded = await seedAdmission(db, id);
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

    const admit = (host: string | null, path: string | null, role = "anon") =>
      read<Row>(
        "select tenant_id, release_id, listed from public.admit_public_request($1, $2)",
        [host, path],
        role,
      );

    it.each(ADMITTED_PATHS)(
      "admits %s on the Site its name serves, with the live release and whether it is listed",
      async (path) => {
        await expect(admit(id.hosts.a, path)).resolves.toEqual([
          {
            tenant_id: id.TA,
            release_id: seeded.releases[path],
            listed: path !== "/w-restricted-link",
          },
        ]);
      },
    );

    it("reads the same spelling of the name the verified-name lookup reads", async () => {
      await expect(
        admit(`${id.hosts.a.toUpperCase()}.:443`, "/about-us"),
      ).resolves.toEqual([
        {
          tenant_id: id.TA,
          release_id: seeded.releases["/about-us"],
          listed: true,
        },
      ]);
    });

    it("answers status alone with no path, and gives no release and no listing", async () => {
      await expect(admit(id.hosts.a, null)).resolves.toEqual([
        { tenant_id: id.TA, release_id: null, listed: null },
      ]);
      await expect(admit(id.hosts.a3, null)).resolves.toEqual([
        { tenant_id: id.TA, release_id: null, listed: null },
      ]);
    });

    it("answers the same to authenticated and service_role", async () => {
      for (const role of ["authenticated", "service_role"]) {
        await expect(
          admit(id.hosts.a, "/about-us", role),
          role,
        ).resolves.toEqual([
          {
            tenant_id: id.TA,
            release_id: seeded.releases["/about-us"],
            listed: true,
          },
        ]);
      }
    });

    it.each<[string, () => string | null, string | null]>([
      ["an unknown name", () => id.hosts.unknown, "/"],
      ["an unknown name, status alone", () => id.hosts.unknown, null],
      ["a ready name", () => id.hosts.ready, "/"],
      ["a ready name, status alone", () => id.hosts.ready, null],
      ["a name that does not serve the website", () => id.hosts.account, "/"],
      ["the same, status alone", () => id.hosts.account, null],
      ["a suspended organization", () => id.hosts.suspended, "/"],
      [
        "a suspended organization, status alone",
        () => id.hosts.suspended,
        null,
      ],
      ["an inactive Site", () => id.hosts.inactive, "/"],
      ["an inactive Site, status alone", () => id.hosts.inactive, null],
      ["another Site's path", () => id.hosts.a3, "/a-only"],
      ["another organization's path", () => id.hosts.a, "/b-only"],
      ["no name", () => null, "/"],
      ["an over-long name", () => `${"a".repeat(300)}.example.org`, null],
      ["an empty path", () => id.hosts.a, ""],
      ["a trailing slash", () => id.hosts.a, "/about-us/"],
      ["another spelling of the path", () => id.hosts.a, "/About-Us"],
      ["a double slash", () => id.hosts.a, "//about-us"],
      ["the home slug", () => id.hosts.a, "/home"],
      ["an over-long path", () => id.hosts.a, `/${"a".repeat(400)}`],
      ["a path with no page", () => id.hosts.a, "/nothing-here"],
    ])("refuses %s with no row", async (_label, host, path) => {
      await expect(admit(host(), path)).resolves.toEqual([]);
    });

    it.each(REFUSED_PATHS)(
      "refuses %s with no row: withdrawn, or a subject the publish check refuses",
      async (path) => {
        await expect(admit(id.hosts.a, path)).resolves.toEqual([]);
      },
    );

    it("never answers with a navigation release", async () => {
      const rows = await read<{ release_id: string }>(
        `select a.release_id from public.site_release_heads as h,
                lateral public.admit_public_request($1, coalesce(h.path, '/')) as a
          where h.tenant_id = $2`,
        [id.hosts.a, id.TA],
      );

      expect(rows.length).toBeGreaterThan(0);
      expect(rows.map((r) => r.release_id)).not.toContain(
        seeded.navigationRelease,
      );
    });

    it("keeps the same release when a referenced organization fund closes", async () => {
      const live = await admit(id.hosts.a, "/f-open");
      expect(live).toHaveLength(1);
      await db.query("savepoint close_fund");

      try {
        await db.query(
          "update public.funds set is_active = false where id = $1",
          [id.funds.open],
        );
        await expect(admit(id.hosts.a, "/f-open")).resolves.toEqual(live);
      } finally {
        await db.query("rollback to savepoint close_fund");
      }
    });

    it("refuses every page while the organization is suspended, then admits the same releases once it is active again, with no republish (AL-2671 FR-66)", async () => {
      await db.query("savepoint lifecycle");

      try {
        const setStatus = await platformOperator(db);
        const before = await releaseState(db, id.TA);

        const statusAlone = [
          { tenant_id: id.TA, release_id: null, listed: null },
        ];

        await expect(admit(id.hosts.a, null)).resolves.toEqual(statusAlone);

        await setStatus(id.TA, "suspended");

        for (const path of [null, ...ADMITTED_PATHS]) {
          await expect(
            admit(id.hosts.a, path),
            `suspended ${path}`,
          ).resolves.toEqual([]);
        }

        await setStatus(id.TA, "active");
        await expect(admit(id.hosts.a, null)).resolves.toEqual(statusAlone);

        for (const path of ADMITTED_PATHS) {
          await expect(
            admit(id.hosts.a, path),
            `active again ${path}`,
          ).resolves.toEqual([
            {
              tenant_id: id.TA,
              release_id: releaseFor(seeded.releases, path),
              listed: path !== "/w-restricted-link",
            },
          ]);
        }

        await expect(releaseState(db, id.TA)).resolves.toEqual(before);
      } finally {
        await db.query("rollback to savepoint lifecycle");
      }
    });

    describe("serving and publishing enforce the same subject safety", () => {
      const workerSets = () => ({
        none: [],
        ok: [id.workers.ok],
        restricted: [id.workers.restricted],
        highRisk: [id.workers.highRisk],
        dnp: [id.workers.dnp],
        unreviewed: [id.workers.unreviewed],
        foreign: [id.workers.foreign],
        missing: [randomUUID()],
        okAndRestricted: [id.workers.ok, id.workers.restricted],
        okTwiceAndNull: [id.workers.ok, id.workers.ok, null],
      });

      const fundSets = () => ({
        none: [],
        open: [id.funds.open],
        closed: [id.funds.closed],
        hidden: [id.funds.hidden],
        projectClosed: [id.funds.projectClosed],
        fee: [seeded.feeFund],
        foreign: [id.funds.foreign],
        missing: [randomUUID()],
        worker: [id.funds.worker],
        restrictedWorker: [id.funds.restrictedWorker],
        highRiskWorker: [id.funds.highRiskWorker],
        dnpWorker: [id.funds.dnpWorker],
        unreviewedWorker: [id.funds.unreviewedWorker],
        hiddenAndRestricted: [id.funds.hidden, id.funds.restrictedWorker],
        closedAndFee: [id.funds.closed, seeded.feeFund],
        openAndClosed: [id.funds.open, id.funds.closed],
        openTwiceAndNull: [id.funds.open, id.funds.open, null],
      });

      async function publishCheckRefusal(
        workers: (string | null)[],
        funds: (string | null)[],
        reach: string,
      ) {
        await db.query("savepoint publish_check");
        let failure: ReturnType<typeof pgError> | undefined;

        try {
          try {
            await db.query(
              "select private.check_publish_worker_safety($1, $2::uuid[], $3::uuid[], $4)",
              [id.TA, workers, funds, reach],
            );
          } catch (error) {
            failure = pgError(error);
          }

          expect(failure?.code).toBe(failure ? "42501" : undefined);

          return failure ? (failure.hint ?? "no hint") : null;
        } finally {
          await db.query("rollback to savepoint publish_check");
        }
      }

      it.each([
        ["closed", "listed", false],
        ["closed", "link_only", false],
        ["closed", "listed", true],
        ["closed", "link_only", true],
        ["hidden", "listed", false],
        ["hidden", "link_only", false],
        ["hidden", "listed", true],
        ["hidden", "link_only", true],
        ["projectClosed", "listed", false],
        ["projectClosed", "link_only", false],
        ["projectClosed", "listed", true],
        ["projectClosed", "link_only", true],
      ] as const)(
        "publishing refuses a fund that is %s (%s, with worker: %s)",
        async (state, reach, withWorker) => {
          await expect(
            publishCheckRefusal(
              withWorker ? [id.workers.ok] : [],
              [id.funds[state]],
              reach,
            ),
          ).resolves.toBe("fund_closed_or_hidden");
        },
      );

      it("only publishing needs an open fund, visible when it is the organization's own, even in mixed references", async () => {
        const results: string[] = [];
        const refusals = new Set<string>();
        const { feeFund } = seeded;

        for (const [w, workers] of Object.entries(workerSets())) {
          for (const [f, funds] of Object.entries(fundSets())) {
            for (const reach of ["listed", "link_only"]) {
              const refusal = await publishCheckRefusal(workers, funds, reach);

              const availableFunds = funds.filter(
                (fund) =>
                  fund !== id.funds.closed &&
                  fund !== id.funds.hidden &&
                  fund !== id.funds.projectClosed,
              );

              const expectedRefusal =
                availableFunds.length === funds.length
                  ? refusal
                  : await publishCheckRefusal(workers, availableFunds, reach);

              if (availableFunds.length !== funds.length) {
                const expectedPublishRefusal = funds.some(
                  (fund) => fund === feeFund,
                )
                  ? "fund_unavailable"
                  : "fund_closed_or_hidden";

                if (refusal !== expectedPublishRefusal) {
                  results.push(
                    `${w} ${f} ${reach}: expected publish refusal ${expectedPublishRefusal}, got ${refusal}`,
                  );
                }
              }

              const servable = readRequiredRow(
                (
                  await read<{ ok: boolean }>(
                    "select private.site_release_servable($1, $2::uuid[], $3::uuid[], $4) as ok",
                    [id.TA, workers, funds, reach],
                  )
                )[0],
              ).ok;

              if (refusal) {
                refusals.add(refusal);
              }

              if (servable !== (expectedRefusal === null)) {
                results.push(
                  `${w} ${f} ${reach}: expected refusal ${expectedRefusal}, serve ${servable}`,
                );
              }
            }
          }
        }

        expect(results).toEqual([]);
        expect([...refusals].sort()).toEqual([
          "fund_closed_or_hidden",
          "fund_unavailable",
          "worker_do_not_publish",
          "worker_listed_restricted",
          "worker_unavailable",
          "worker_unreviewed_security_level",
        ]);
      });
    });

    describe("its grants", () => {
      it("is a stable definer owned by postgres, with an empty search path, reading host and path only", async () => {
        const rows = await read(
          `select pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer,
                  p.provolatile as volatility, p.proconfig as config,
                  pg_get_function_identity_arguments(p.oid) as args,
                  pg_get_function_result(p.oid) as result
             from pg_proc p
            where p.oid = 'public.admit_public_request(text,text)'::regprocedure`,
        );

        expect(rows).toEqual([
          {
            owner: "postgres",
            definer: true,
            volatility: "s",
            config: ['search_path=""'],
            args: "p_host text, p_path text",
            result:
              "TABLE(tenant_id uuid, release_id uuid, listed boolean, site_id uuid, generation bigint)",
          },
        ]);
      });

      it("lets anon, authenticated and service_role execute it, and PUBLIC not", async () => {
        const rows = await read(
          `select coalesce(array_agg(case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
                                     order by case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end), '{}') as grantees
             from pg_proc p, aclexplode(p.proacl) a
            where p.oid = 'public.admit_public_request(text,text)'::regprocedure
              and a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner`,
        );

        expect(readRequiredRow(rows[0]).grantees).toEqual([
          "anon",
          "authenticated",
          "service_role",
        ]);
      });

      it("lets no client role execute the servable rule", async () => {
        const rows = await read(
          `select r as role from unnest(array['anon','authenticated','service_role','tenant_guard']) r
            where has_function_privilege(r, 'private.site_release_servable(uuid,uuid[],uuid[],text)', 'EXECUTE')`,
        );

        expect(rows).toEqual([]);
      });

      it.each([...ADMISSION_TABLES, "tenants"])(
        "leaves anon no column of %s to read",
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
