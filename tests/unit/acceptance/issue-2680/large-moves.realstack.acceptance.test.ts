import type { RaceFixture } from "./publish-race-fixture";
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { describe, expect, it, test } from "vitest";
import { z } from "zod";
import { claimSql } from "../issue-2676/site-fixture";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import {
  beginAsService,
  beginAsUser,
  fulfilQuery,
  preparePage,
  publishPage,
  reviewBranch,
  seedChildren,
  withFixture,
} from "./publish-race-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const progress = z.object({
  digest: z.string(),
  prepared: z.number(),
  count: z.number(),
});

async function step(
  db: Client,
  f: RaceFixture,
  root: string,
  digest: string,
  prepared: number,
  search = "",
  offset = 0,
) {
  await beginAsUser(db, f.publisher, f.tenant, f.devAssignment);

  const result = await db.query(
    "select public.prepare_site_page_branch($1,$2,$3,'/work',$4,$5,$6,$7) as step",
    [f.tenant, f.site, root, digest, prepared, search, offset],
  );

  await db.query("commit");

  return z
    .object({ step: z.object({ prepared: z.number() }) })
    .parse(result.rows[0]).step.prepared;
}

describe.skipIf(!ADMIN_URL)("Large page moves", () => {
  it("prepares 2,000 picture pages privately across connections and publishes every address and trail together once", async () => {
    await withFixture(async (f, [writer, reader, db]) => {
      const host = `branch-${randomUUID()}.example.test`;
      await db.query(claimSql({ host, site: f.site, tenant: f.tenant }));
      const root = await publishPage(db, f, "about");
      await seedChildren(db, f, 2000);
      const review = await reviewBranch(db, f, root, "/work");
      expect(review).toMatchObject({
        count: 2000,
        tooLarge: false,
        prepared: 0,
      });
      const { digest } = progress.parse(review);
      let prepared = await step(writer, f, root, digest, 0, "page", 100);
      expect(prepared).toBeGreaterThan(0);
      expect(prepared).toBeLessThan(2000);
      await expect(step(db, f, root, digest, 0, "page", 100)).resolves.toBe(
        prepared,
      );

      await expect(reviewBranch(db, f, root, "/work")).resolves.toMatchObject({
        prepared,
        digest,
        search: "page",
        offset: 100,
      });

      while (prepared < 2000) {
        const next = await step(db, f, root, digest, prepared);
        expect(next).toBeGreaterThan(prepared);
        prepared = next;
      }

      const move = await preparePage(writer, f, root, "work", digest);

      const read = async () => {
        const result = await reader.query(
          `select count(*)::int as total,count(*) filter(where path like '/work%')::int as moved from public.site_release_heads where site_id=$1`,
          [f.site],
        );

        const { total, moved } = z
          .object({ total: z.number(), moved: z.number() })
          .parse(result.rows[0]);

        expect(total).toBe(2001);
        expect([0, 2001]).toContain(moved);

        return moved;
      };

      await expect(read()).resolves.toBe(0);
      await beginAsService(writer);
      const publishing = fulfilQuery(writer, move);
      const completion = new AbortController();

      const observe = async () => {
        do {
          await read();
        } while (!completion.signal.aborted);
      };

      const visiting = observe();

      try {
        await publishing;
        await expect(read()).resolves.toBe(0);
        await writer.query("commit");
      } finally {
        completion.abort();
        await visiting;
      }

      await expect(read()).resolves.toBe(2001);
      await beginAsService(writer);
      const again = await fulfilQuery(writer, move);
      await writer.query("commit");
      expect(again.rows[0]).toMatchObject({ res: { path: "/work" } });

      const checks = await db.query(
        `select count(*)::int as moved,
        bool_and(r.path='/work/'||split_part(old.path,'/',3) and h.path=r.path and h.head_revision=2
          and r.body->>'path'=r.path and r.body->>'slug'=substr(r.path,2)
          and r.screened_text=private.extract_release_screened_text(r.path,r.body)
          and r.content_digest=encode(sha256(convert_to(r.body::text,'UTF8')),'hex')
          and trail.path='/work' and trail.title='work') as correct,
        (select count(*)::int from public.audit_logs where tenant_id=$2 and details->>'intent_id'=$1::text) as audits
        from public.site_releases r join public.site_releases old on old.id=r.moved_from_release_id and old.doc_id=r.doc_id
        join public.site_release_heads h on h.release_id=r.id and h.doc_id=r.doc_id
        join public.media_uses u on u.release_id=r.id
        join private.cms_media_release_answers a on a.release_id=r.id and a.asset_id=u.asset_id and a.revision=1
        join private.site_page_addresses prev on prev.page_id=r.doc_id and prev.path=old.path and prev.left_at is not null
        join private.site_page_addresses cur on cur.page_id=r.doc_id and cur.path=r.path and cur.left_at is null
        cross join lateral public.read_public_page_trail($3,r.path) trail
        where r.intent_id=$1::uuid`,
        [move.intentId, f.tenant, host],
      );

      expect(checks.rows).toEqual([{ moved: 2000, correct: true, audits: 1 }]);
    });
  }, 60_000);
});
