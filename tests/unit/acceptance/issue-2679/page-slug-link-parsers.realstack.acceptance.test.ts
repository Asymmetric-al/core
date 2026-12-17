import { randomUUID } from "node:crypto";

import { NON_PAGE_FIRST_SEGMENTS } from "@asym/lib/payments/checkout-designations";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import type { CmsStack, Person } from "./cms-harness";
import { readRowId } from "../../../fixtures/pg-results";

vi.mock(
  "@payload-config",
  () => import("../../../../apps/admin/payload.config"),
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const ORDINARY = ["about-us", "where-we-work"];
const FREED = ["donate", "give"];

const PROBED = [
  ...new Set([...NON_PAGE_FIRST_SEGMENTS, ...FREED, ...ORDINARY]),
].sort();

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 part 4b: a first segment either link parser never reads as a Page path is refused as a Page slug (real stack, as cms_runtime)",
  { timeout: 120_000 },
  () => {
    let s: CmsStack;
    const A = randomUUID();
    let editor: Person;
    let databaseRefuses: string[] = [];

    beforeAll(async () => {
      s = await bootCmsStack();
      editor = await s.person(A);

      const read = await s.admin.query<{ name: string; page_paths: string[] }>(
        `select probe.name, links.page_paths
           from pg_catalog.unnest($2::text[]) as probe(name)
           cross join lateral private.extract_core_links_from_body(
             $1::uuid,
             pg_catalog.jsonb_build_object('href', '/' || probe.name)
           ) as links`,
        [A, PROBED],
      );

      databaseRefuses = read.rows
        .filter((row) => !row.page_paths.includes(`/${row.name}`))
        .map((row) => row.name)
        .sort();
    }, 180_000);

    afterAll(async () => {
      await s?.cleanup();
    }, 120_000);

    const asA = <T extends object>(extra: T) => ({
      overrideAccess: false,
      user: editor,
      ...extra,
    });

    const refusedAtTheSlug = async (slug: string) => {
      const site = await s.site(A);
      const page = await s.page(A, site.id);

      const version = await s.admin.query(
        "update cms._pages_v set version_slug = $1 where parent_id = $2 returning id",
        [slug, page.id],
      );

      const refused = { ok: false, status: 400, paths: ["slug"] };
      expect
        .soft(await s.settle(s.page(A, site.id, { slug })), `create ${slug}`)
        .toMatchObject(refused);
      expect
        .soft(
          await s.settle(
            s.payload.update(
              asA({
                collection: "pages",
                draft: true,
                id: page.id,
                data: { slug },
              }),
            ),
          ),
          `update ${slug}`,
        )
        .toMatchObject(refused);
      expect
        .soft(
          await s.settle(
            s.payload.restoreVersion(
              asA({
                collection: "pages",
                draft: true,
                id: readRowId(version.rows[0]),
              }),
            ),
          ),
          `restore ${slug}`,
        )
        .toMatchObject(refused);
    };

    it("the database parser reads each ordinary name as a Page path, so what it refuses is its own (guard)", () => {
      expect(databaseRefuses.filter((name) => ORDINARY.includes(name))).toEqual(
        [],
      );
      expect(databaseRefuses.length).toBeGreaterThan(0);
    });

    it.each([...NON_PAGE_FIRST_SEGMENTS].sort())(
      "%s, which the TypeScript parser refuses, is refused on create, update and historical version restore at the slug field",
      async (slug) => {
        expect.assertions(3);
        await refusedAtTheSlug(slug);
      },
    );

    it("give and donate, Page names since AL-2680 4e part 2, are read as Page paths by the database parser, which TypeScript's list never names, and a Page takes either slug", async () => {
      expect(databaseRefuses.filter((name) => FREED.includes(name))).toEqual(
        [],
      );
      expect(FREED.filter((name) => NON_PAGE_FIRST_SEGMENTS.has(name))).toEqual(
        [],
      );

      for (const slug of FREED) {
        const site = await s.site(A);
        await expect(
          s.settle(s.page(A, site.id, { slug })),
        ).resolves.toMatchObject({ ok: true });
      }
    });

    it("every name the database parser refuses is refused on create, update and historical version restore at the slug field", async () => {
      expect.hasAssertions();

      for (const slug of databaseRefuses) {
        await refusedAtTheSlug(slug);
      }
    }, 600_000);
  },
);
