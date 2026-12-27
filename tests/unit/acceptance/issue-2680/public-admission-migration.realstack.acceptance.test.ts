import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { PERMANENT_PUBLIC_PAGE_SEGMENTS } from "@asym/lib/cms/public-page";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { claimSql } from "../issue-2676/site-fixture";
import { fixtureSessionId } from "../shared/provider-session";
import {
  pgError,
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
  migration,
  who,
} from "./harness";
import type { Ids } from "./harness";
import { insertRelease } from "./public-admission-fixture";
import { readRequiredRow, readText } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const RESERVED_LATER = new Set<string>(["choose-organization", "operator"]);

const TYPESCRIPT_RESERVED = PERMANENT_PUBLIC_PAGE_SEGMENTS.filter(
  (name) => !RESERVED_LATER.has(name),
);

const FREED_LATER = ["donate", "give", "missionaries"];

const RESERVED_HEAD_PATHS = [
  "/workers",
  "/missionaries",
  "/give",
  "/donate/monthly",
] as const;

const RESERVED_LIVE_HEADS = `select pg_catalog.count(*)::int as heads
   from public.site_release_heads
  where status = 'live'
    and doc_kind = 'page'
    and pg_catalog.split_part(path, '/', 2) in
        ('care', 'donate', 'funds', 'give', 'missionaries', 'projects', 'workers')`;

const NOTICE =
  /^(\d+) live page heads sit under care, donate, funds, give, missionaries, projects or workers: left in place, never admitted\.$/;

type Outcome = { code: string | null; message: string; hint: string | null };

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 4c: the migration over a live page head under a name it reserves (real database, rolled back)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Ids = fixtureIds();
    const dev = who(id, "UST", "mST", "TA");
    const site = randomUUID();
    const host = `reserved.${id.TA}.example.org`;
    const notices: string[] = [];
    const reservedReleases = new Map<string, string>();
    let expected = 0;
    let application: { result: unknown } | undefined;

    const file = migration("_wp7_4c_public_admission");
    const text = readFileSync(file, "utf-8");

    const admit = async (path: string) => {
      await db.query("savepoint admit");

      try {
        await db.query("set local role anon");

        return (
          await db.query<{ tenant_id: string; release_id: string }>(
            "select tenant_id, release_id from public.admit_public_request($1, $2)",
            [host, path],
          )
        ).rows;
      } finally {
        await db.query("rollback to savepoint admit");
      }
    };

    const republish = async (slug: string): Promise<Outcome> => {
      await db.query("savepoint publish");

      try {
        const session = await fixtureSessionId(db, "authenticated", id.UST);
        await db.query("set local role authenticated");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              session_id: session,
              sub: id.UST,
              role: "authenticated",
            }),
            JSON.stringify(dev.headers),
          ],
        );
        await db.query(
          `select public.request_site_publish(
             $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, 'standard',
             null::uuid, null::uuid, '{}'::uuid[], '{}'::uuid[],
             null::uuid, null::timestamptz, 'listed', 'en')`,
          [id.TA, site, randomUUID(), randomUUID(), slug],
        );

        return { code: null, message: "", hint: null };
      } catch (error) {
        const e = pgError(error);

        return {
          code: e.code ?? null,
          message: e.message ?? String(error),
          hint: e.hint ?? null,
        };
      } finally {
        await db.query("rollback to savepoint publish");
      }
    };

    async function prepareAdmissionMigration() {
      await db.connect();
      db.on("notice", (notice) => {
        notices.push(notice.message ?? "");
      });
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Reserved', false, 'active')",
        [site, id.TA],
      );
      await db.query(claimSql({ host, tenant: id.TA, site }));

      for (const statement of text.matchAll(/^-- {3}(DROP FUNCTION .+;)$/gm)) {
        await db.query(readText(statement[1]));
      }

      const before = readFileSync(
        migration("_wp7_3_publish_commands"),
        "utf-8",
      );

      const normaliser = readText(
        /CREATE FUNCTION private\.normalize_site_page_path\(p_slug TEXT\)[\s\S]*?\n\$\$;/.exec(
          before,
        )?.[0],
      );

      await db.query(
        normaliser.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"),
      );

      const publisher = { user: id.UST, assignment: id.mST };

      for (const path of ["/about-us", ...RESERVED_HEAD_PATHS]) {
        const release = await insertRelease(db, publisher, {
          tenant: id.TA,
          site,
          path,
          kind: "page",
        });

        if (path !== "/about-us") {
          reservedReleases.set(path, release);
        }
      }

      expected = readRequiredRow(
        (await db.query<{ heads: number }>(RESERVED_LIVE_HEADS)).rows[0],
      ).heads;

      expect(text.match(/^BEGIN;$/gm)).toHaveLength(1);
      expect(text.match(/^COMMIT;$/gm)).toHaveLength(1);
      notices.length = 0;

      const result = await db
        .query(text.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""))
        .then(() => null)
        .catch((error: unknown) => error);

      application = { result };
    }

    beforeAll(prepareAdmissionMigration, 120_000);

    afterAll(async () => {
      await db.query("rollback").catch(() => undefined);
      await db.end();
    });

    it("applies without raising and reports the live heads under those names with a NOTICE", () => {
      expect(application ? application.result : "not run").toBeNull();
      expect(expected).toBeGreaterThanOrEqual(RESERVED_HEAD_PATHS.length);

      const counted = notices.flatMap((message) => {
        const match = NOTICE.exec(message);

        return match === null ? [] : [match];
      });

      expect(counted, notices.join("\n")).toHaveLength(1);
      expect(Number(readText(counted[0]?.[1]))).toBe(expected);
    });

    it("counts in a bigint, so no count of heads can raise", () => {
      const step = /DO \$count\$[\s\S]*?\$count\$;/.exec(text)?.[0] ?? "";
      expect(step).toMatch(/v_heads bigint;/);
      expect(step).not.toMatch(/::int/);
    });

    it.each(RESERVED_HEAD_PATHS)(
      "leaves the head at %s live on its release",
      async (path) => {
        const { rows } = await db.query(
          "select status, release_id from public.site_release_heads where tenant_id = $1 and site_id = $2 and path = $3",
          [id.TA, site, path],
        );

        expect(rows).toEqual([
          { status: "live", release_id: reservedReleases.get(path) },
        ]);
      },
    );

    it.each(RESERVED_HEAD_PATHS)(
      "does not admit the page at %s",
      async (path) => {
        await expect(admit(path)).resolves.toEqual([]);
      },
    );

    it("still admits /about-us on the same Site (guard)", async () => {
      const releaseId: unknown = expect.any(String);
      await expect(admit("/about-us")).resolves.toEqual([
        { tenant_id: id.TA, release_id: releaseId },
      ]);
    });

    it.each(TYPESCRIPT_RESERVED)(
      "the normaliser refuses %s, a name TypeScript reserves, alone and with a deeper segment",
      async (name) => {
        const { rows } = await db.query(
          "select private.normalize_site_page_path($1) as alone, private.normalize_site_page_path($1 || '/x') as deeper",
          [name],
        );

        expect(rows).toEqual([
          { alone: name === "home" ? "/" : null, deeper: null },
        ]);
      },
    );

    it("the applied normaliser reserves no first segment TypeScript does not, but donate, give and missionaries (D-18: later migrations free donate, give and missionaries as one segment, so the normaliser as this migration applies it reserves exactly those three beyond TypeScript's names; AL-2671 FR-167: a later migration reserves choose-organization and operator, so this one does not; site-reads.realstack holds the current normaliser to TypeScript's names exactly)", async () => {
      const { rows } = await db.query<{ definition: string }>(
        "select pg_catalog.pg_get_functiondef('private.normalize_site_page_path(text)'::regprocedure) as definition",
      );

      const list = /v_first = ANY \(ARRAY\[([\s\S]*?)\]\)/.exec(
        readRequiredRow(rows[0]).definition,
      )?.[1];

      expect(list).toBeTruthy();

      const segments = Array.from(readText(list).matchAll(/'([^']+)'/g), (m) =>
        readText(m[1]),
      );

      expect([...segments].sort()).toEqual(
        [...TYPESCRIPT_RESERVED, ...FREED_LATER].sort(),
      );
    });

    it.each(RESERVED_HEAD_PATHS.map((path) => path.slice(1)))(
      "a republish of the page at %s answers invalid_page_path",
      async (slug) => {
        await expect(republish(slug)).resolves.toEqual({
          code: "22023",
          message: "Page address is invalid or reserved",
          hint: "invalid_page_path",
        });
      },
    );

    it("about-us is not refused at its address (guard)", async () => {
      expect((await republish("about-us")).hint).not.toBe("invalid_page_path");
    });
  },
);
