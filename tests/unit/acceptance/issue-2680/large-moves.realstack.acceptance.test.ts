import { readFileSync } from "node:fs";
import type { RaceFixture } from "./publish-race-fixture";
import { randomUUID } from "node:crypto";
import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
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
  requestIntent,
  seedChildren,
  settle,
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

async function measureLookup(db: Client, host: string, old: boolean) {
  const plans: string[] = [];

  const collect = ({ message }: { message?: string }) => {
    if (message?.includes("plan:")) {
      plans.push(
        ...message
          .split("\n")
          .filter(
            (line) =>
              !line.includes("never executed") &&
              /Scan .*on (site_release_heads|site_releases|site_page_addresses)\b/.test(
                line,
              ),
          )
          .map((line) => line.trim()),
      );
    }
  };

  await db.query("begin read only");

  const counters = async () => {
    const result = await db.query(`
    select coalesce(sum(seq_tup_read+idx_tup_fetch) filter (where relname in
      ('site_release_heads','site_releases','site_page_addresses')),0)::int as reads,
      coalesce(sum(n_tup_ins+n_tup_upd+n_tup_del),0)::int as writes
    from pg_stat_xact_user_tables`);

    return z.object({ reads: z.int(), writes: z.int() }).parse(result.rows[0]);
  };

  const before = await counters();

  await db.query(`
    load 'auto_explain';
    set local auto_explain.log_level='notice';
    set local auto_explain.log_nested_statements=on;
    set local auto_explain.log_analyze=on;
    set local auto_explain.log_timing=off;
    set local auto_explain.log_min_duration=0;
    set local role anon`);
  db.on("notice", collect);
  const destination = "/work/page-2000";
  const path = old ? "/about/page-2000" : destination;

  try {
    const result = await db.query(
      old
        ? "select path from public.read_public_old_address($1,$2)"
        : `select r.body->>'path' as path, t.path as parent, t.title
         from public.admit_public_request_v2($1,$2) a
         cross join lateral public.read_public_release($1,$2,a.release_id) r
         cross join public.read_public_page_trail($1,$2) t`,
      [host, path],
    );

    expect(result.rows).toEqual([
      old
        ? { path: destination }
        : { path: destination, parent: "/work", title: "work" },
    ]);
  } finally {
    db.off("notice", collect);
    await db.query("reset role; set local auto_explain.log_min_duration=-1");
  }

  const after = await counters();
  const reads = after.reads - before.reads;
  const writes = after.writes - before.writes;

  await db.query("commit");
  console.info("Branch lookup", path, { reads, writes }, plans);
  expect(writes).toBe(0);
  expect(reads).toBeGreaterThan(0);
  expect(reads).toBeLessThan(32);
  expect(plans.join("\n")).toMatch(/Index .*Scan .*on site_release_heads\b/);
  expect(plans.join("\n")).toMatch(/Index .*Scan .*on site_releases\b/);
  expect(plans.join("\n")).not.toContain("Seq Scan");

  return plans.join("\n");
}

describe.skipIf(!ADMIN_URL)("Large page moves", () => {
  it("starts at zero without a change notice for another destination", async () => {
    await withFixture(async (f, [writer, , db]) => {
      const root = await publishPage(db, f, "about");
      await seedChildren(db, f, 251);

      const { digest } = progress.parse(
        await reviewBranch(db, f, root, "/work"),
      );

      await step(writer, f, root, digest, 0, "page", 100);
      const next = await reviewBranch(db, f, root, "/next");
      expect(next).toMatchObject({ prepared: 0, search: "", offset: 0 });
      expect(next).not.toMatchObject({ changed: true });

      await expect(reviewBranch(db, f, root, "/work")).resolves.toMatchObject({
        prepared: 250,
        search: "page",
        offset: 100,
      });
    });
  });

  it("ignores expired work below the limit, and a small move clears only the preparation of its own page, person and website", async () => {
    await withFixture(async (f, [writer, other, db]) => {
      const root = await publishPage(db, f, "about");
      await seedChildren(db, f, 251);

      const { digest } = progress.parse(
        await reviewBranch(db, f, root, "/work"),
      );

      const admin = {
        ...f,
        publisher: f.admin,
        devAssignment: f.adminAssignment,
      };

      await step(writer, f, root, digest, 0);
      await step(other, admin, root, digest, 0);

      const last = await db.query(
        "select doc_id,release_id from public.site_release_heads where site_id=$1 and path='/about/page-251'",
        [f.site],
      );

      const child = z
        .object({ doc_id: z.guid(), release_id: z.guid() })
        .parse(last.rows[0]);

      await beginAsUser(other, f.admin, f.tenant, f.adminAssignment);
      await other.query(
        "select public.withdraw_site_release($1,$2,'page',$3,'en','Season ended',$4)",
        [f.tenant, f.site, child.doc_id, child.release_id],
      );
      await other.query("commit");

      await db.query(
        "update private.site_branch_preparations set expires_at=now() where site_id=$1 and actor_id=$2",
        [f.site, f.admin],
      );

      const expired = await reviewBranch(db, admin, root, "/work");
      expect(expired).toMatchObject({ count: 250 });
      expect.soft(expired).not.toMatchObject({ changed: true });
      const small = await reviewBranch(db, f, root, "/work");
      expect(small).toMatchObject({ count: 250, changed: true });
      const current = z.object({ digest: z.string() }).parse(small);

      const secondSite = randomUUID();
      await db.query(
        "insert into public.sites(id,tenant_id,name,status) values($1,$2,'Second','active')",
        [secondSite, f.tenant],
      );

      const own = {
        site_id: f.site,
        actor_id: f.publisher,
        assignment_id: f.devAssignment,
        page_id: root,
      };

      const others = [
        {
          ...own,
          destination: "assignment",
          assignment_id: f.financeAssignment,
        },
        { ...own, destination: "page", page_id: child.doc_id },
        { ...own, destination: "person", actor_id: f.admin },
        { ...own, destination: "website", site_id: secondSite },
      ];

      await db.query(
        `insert into private.site_branch_preparations
           (tenant_id,locale,digest,members,destination,site_id,actor_id,assignment_id,page_id)
         select $1,'en',$2,'[]',o.* from jsonb_to_recordset($3::jsonb)
           o(destination text,site_id uuid,actor_id uuid,assignment_id uuid,page_id uuid)`,
        [f.tenant, digest, JSON.stringify(others)],
      );

      const move = await preparePage(writer, f, root, "work", current.digest);
      await beginAsService(writer);
      await fulfilQuery(writer, move);
      await writer.query("commit");

      const left = await db.query(
        `select destination,site_id,actor_id,assignment_id,page_id from private.site_branch_preparations
          where tenant_id=$1 and used_at is null order by destination collate "C"`,
        [f.tenant],
      );

      expect(left.rows).toEqual([
        {
          ...own,
          destination: "/work",
          actor_id: f.admin,
          assignment_id: f.adminAssignment,
        },
        ...others,
      ]);
      await expect(
        reviewBranch(db, f, root, "/work"),
      ).resolves.not.toMatchObject({ changed: true });
    });
  });

  it.each([
    "published",
    "withdrawn",
    "moved",
    "added",
    "restricted",
    "picture",
    "publisher",
  ])(
    "rejects the whole prepared move when a change occurs before fulfilment (%s)",
    async (change) => {
      await withFixture(async (f, [writer, other, db]) => {
        const root = await publishPage(db, f, "about");
        const asset = await seedChildren(db, f, 250);
        const child = await preparePage(db, f, randomUUID(), "about/story");
        await beginAsService(other);

        const first = await fulfilQuery(other, {
          ...child,
          workers: [f.worker],
        });

        await other.query("commit");

        const release = z
          .object({ res: z.object({ page_release_id: z.guid() }) })
          .parse(first.rows[0]).res.page_release_id;

        const { digest } = progress.parse(
          await reviewBranch(db, f, root, "/work"),
        );

        await step(writer, f, root, digest, 0);
        await expect(step(writer, f, root, digest, 250)).resolves.toBe(251);
        const move = await preparePage(writer, f, root, "work", digest);

        if (change === "added") {
          await publishPage(db, f, "about/new");
        } else if (change === "publisher") {
          await db.query(
            "update authz.memberships set is_active=false, revoked_at=now() where id=$1",
            [f.devAssignment],
          );
        } else if (change === "published" || change === "moved") {
          const slug = change === "published" ? "about/story" : "story";

          const edit = await preparePage(
            db,
            f,
            child.pageDoc,
            slug,
            z
              .object({ digest: z.string() })
              .parse(await reviewBranch(db, f, child.pageDoc, `/${slug}`))
              .digest,
          );

          await beginAsService(other);
          await fulfilQuery(other, edit);
          await other.query("commit");
        } else {
          await beginAsUser(other, f.admin, f.tenant, f.adminAssignment);

          if (change === "withdrawn") {
            await other.query(
              "select public.withdraw_site_release($1,$2,'page',$3,'en','Season ended',$4)",
              [f.tenant, f.site, child.pageDoc, release],
            );
          } else if (change === "picture") {
            await other.query(
              "select public.record_cms_picture_use($1,$2,$3,1,null,null,null,'withdraw','rights')",
              [f.tenant, f.site, asset],
            );
          } else {
            await other.query(
              "select public.restrict_worker_publication($1,$2,'restricted','Pine',null,'Protect this worker')",
              [f.tenant, f.party],
            );
          }

          await other.query("commit");
        }

        await beginAsService(writer);
        await expect(fulfilQuery(writer, move)).rejects.toMatchObject(
          change === "publisher"
            ? { code: "42501" }
            : { code: "40001", hint: "branch_changed" },
        );
        await writer.query("rollback");

        const writes = await db.query(
          "select id from public.site_releases where intent_id=$1 union all select id from public.site_release_heads where site_id=$2 and path like '/work%'",
          [move.intentId, f.site],
        );

        expect(writes.rows).toEqual([]);

        const reopened =
          change === "publisher"
            ? settle(step(writer, f, root, digest, 251))
            : reviewBranch(db, f, root, "/work");

        await expect(reopened).resolves.toMatchObject(
          change === "publisher" ? { code: "42501" } : { changed: true },
        );

        await writer.query("rollback");
      });
    },
  );

  it.each(["none", "unfinished", "expired"])(
    "moves up to 1,000 pages for a build that prepares nothing (preparation left behind: %s)",
    async (left) => {
      await withFixture(async (f, [writer, , db]) => {
        const root = await publishPage(db, f, "about");
        await seedChildren(db, f, 251);

        const { digest } = progress.parse(
          await reviewBranch(db, f, root, "/work", 1),
        );

        if (left !== "none") {
          await step(writer, f, root, digest, 0);
        }

        if (left === "expired") {
          await step(writer, f, root, digest, 250);
          await db.query(
            "update private.site_branch_preparations set expires_at=now() where site_id=$1",
            [f.site],
          );
        }

        const move = await preparePage(writer, f, root, "work", digest);
        await beginAsService(writer);
        await fulfilQuery(writer, move);
        await writer.query("commit");

        const result = await db.query(
          `select count(*) filter (where h.path like '/work/page-%')::int as moved,
                  count(*) filter (where h.path like '/about%')::int as behind,
                  count(a.release_id)::int as pictures,
                  bool_and(r.body->>'path'=h.path and r.path=h.path
                    and r.content_digest=encode(sha256(convert_to(r.body::text,'UTF8')),'hex')
                    and r.screened_text=private.extract_release_screened_text(r.path,r.body))
                    filter (where h.path like '/work/%') as exact,
                  (select count(*) from private.site_branch_preparations p where p.site_id=$1)::int as preparations
             from public.site_release_heads h
             join public.site_releases r on r.id=h.release_id
             left join private.cms_media_release_answers a on a.release_id=r.id
            where h.site_id=$1`,
          [f.site],
        );

        expect(result.rows).toEqual([
          {
            moved: 251,
            behind: 0,
            pictures: 251,
            exact: true,
            preparations: 0,
          },
        ]);
      });
    },
  );

  it("needs the person's own finished preparation above 1,000 pages", async () => {
    await withFixture(async (f, [one, two, db]) => {
      const root = await publishPage(db, f, "about");
      await seedChildren(db, f, 1001);
      const review = await reviewBranch(db, f, root, "/work");

      expect(review).toMatchObject({
        count: 1001,
        tooLarge: true,
        withPreparation: { count: 1001, tooLarge: false },
      });

      const { digest } = progress.parse(review);

      const other = {
        ...f,
        publisher: f.admin,
        devAssignment: f.adminAssignment,
      };

      const attempt = async () => {
        const move = await preparePage(one, f, root, "work", digest);
        await beginAsService(one);
        const answer = await settle(fulfilQuery(one, move));
        await one.query("rollback");

        return answer;
      };

      const refused = { code: "40001", hint: "branch_changed" };
      await expect(attempt()).resolves.toMatchObject(refused);

      for (const prepared of [0, 250, 500, 750, 1000]) {
        await step(two, other, root, digest, prepared);
      }

      await expect(attempt()).resolves.toMatchObject(refused);

      await step(one, f, root, digest, 0);
      await expect(attempt()).resolves.toMatchObject(refused);

      for (const prepared of [250, 500, 750, 1000]) {
        await step(one, f, root, digest, prepared);
      }

      await db.query(
        "update private.site_branch_preparations set expires_at=now() where site_id=$1 and actor_id=$2",
        [f.site, f.publisher],
      );
      await expect(attempt()).resolves.toMatchObject(refused);

      const moved = await db.query(
        "select id from public.site_release_heads where site_id=$1 and path like '/work%'",
        [f.site],
      );

      expect(moved.rows).toEqual([]);
    });
  });

  it("takes the list, the search and every count of a release that can't prepare from the same 1,001 pages", async () => {
    await withFixture(async (f, [db]) => {
      const root = await publishPage(db, f, "about");
      const shared = await seedChildren(db, f, 1101);
      const unanswered = randomUUID();

      await publishPage(db, f, "work");
      await publishPage(db, f, "work/page-998");

      await db.query(
        `insert into public.media_assets
          (id,tenant_id,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height,created_by)
         select $1::uuid,tenant_id,status,declared_byte_size,declared_mime_type,mime_type,repeat(md5($1::uuid::text),2),'cms/'||$1::uuid,byte_size,width,height,created_by
           from public.media_assets where id=$2`,
        [unanswered, shared],
      );

      await db.query(
        `insert into public.media_uses(tenant_id,asset_id,release_id,created_by)
         select h.tenant_id,$1::uuid,h.release_id,$3::uuid from public.site_release_heads h
          where h.site_id=$2 and h.path='/about/page-999'`,
        [unanswered, f.site, f.publisher],
      );

      const view = z.object({
        count: z.number(),
        matches: z.number(),
        blockerCount: z.number(),
        rows: z.array(z.object({ oldPath: z.string() })),
      });

      const review = async (search: string, offset: number) => {
        await beginAsUser(db, f.publisher, f.tenant, f.devAssignment);

        const { rows } = await db.query(
          "select public.review_site_page_branch($1,$2,$3,'/work',$4,$5) as review",
          [f.tenant, f.site, root, search, offset],
        );

        await db.query("commit");

        const { withPreparation, ...plain } = z
          .object({
            review: view.extend({ withPreparation: view }),
          })
          .parse(rows[0]).review;

        const summary = ({ rows: pages, ...counts }: z.infer<typeof view>) => ({
          ...counts,
          shown: pages.length,
          first: pages[0]?.oldPath,
        });

        return [summary(plain), summary(withPreparation)];
      };

      const plain = { count: 1001, matches: 1001, blockerCount: 0 };
      const full = { count: 1101, matches: 1101, blockerCount: 2 };

      await expect(review("", 0)).resolves.toEqual([
        { ...plain, shown: 100, first: "/about/page-1" },
        { ...full, shown: 100, first: "/about/page-998" },
      ]);

      await expect(review("letter", 1000)).resolves.toMatchObject([
        { ...plain, shown: 1 },
        { ...full, shown: 100 },
      ]);

      await expect(review("letter", 1100)).resolves.toMatchObject([
        { ...plain, shown: 0 },
        { ...full, shown: 1 },
      ]);

      await expect(review("page-99", 0)).resolves.toMatchObject([
        { ...plain, matches: 0, shown: 0 },
        { ...full, matches: 11, shown: 11, first: "/about/page-998" },
      ]);

      await beginAsUser(db, f.publisher, f.tenant, f.devAssignment);
      await db.query(
        "select public.record_cms_picture_use($1,$2,$3,1,null,null,null,'withdraw','rights')",
        [f.tenant, f.site, shared],
      );
      await db.query("commit");

      await expect(review("", 1000)).resolves.toMatchObject([
        { ...plain, blockerCount: 1001, shown: 1 },
        { ...full, blockerCount: 1101, shown: 100 },
      ]);
    });
  }, 60_000);

  it("keeps reviews separate across people, assignments, organizations and websites and prunes only abandoned work", async () => {
    await withFixture(async (f, [one, two, db]) => {
      const root = await publishPage(db, f, "about");
      await seedChildren(db, f, 251);

      const other = {
        ...f,
        publisher: f.admin,
        devAssignment: f.adminAssignment,
      };

      const { digest } = progress.parse(
        await reviewBranch(db, f, root, "/work"),
      );

      await expect(
        Promise.all([
          step(one, f, root, digest, 0, "page", 100),
          step(two, other, root, digest, 0, "letter"),
        ]),
      ).resolves.toEqual([250, 250]);

      await expect(reviewBranch(db, f, root, "/work")).resolves.toMatchObject({
        search: "page",
        offset: 100,
      });
      await expect(
        reviewBranch(db, other, root, "/work"),
      ).resolves.toMatchObject({ search: "letter", offset: 0 });
      await step(one, f, root, digest, 250);

      const secondSite = randomUUID();
      await db.query(
        "insert into public.sites(id,tenant_id,name,status) values($1,$2,'Second','active')",
        [secondSite, f.tenant],
      );

      await expect(
        step(two, { ...f, site: secondSite }, root, digest, 250),
      ).rejects.toMatchObject({ hint: "branch_changed" });
      await two.query("rollback");

      for (const outsider of [
        { ...f, devAssignment: f.financeAssignment },
        { ...f, tenant: randomUUID() },
      ]) {
        await expect(
          step(two, outsider, root, digest, 250),
        ).rejects.toMatchObject({ code: "42501" });
        await two.query("rollback");
        await expect(
          reviewBranch(two, outsider, root, "/work"),
        ).rejects.toMatchObject({ code: "42501" });
        await two.query("rollback");
      }

      const move = await preparePage(one, f, root, "work", digest);
      await beginAsService(one);
      await fulfilQuery(one, move);
      await one.query("commit");

      await db.query(
        "update private.site_branch_preparations set expires_at=now() where site_id=$1",
        [f.site],
      );

      const back = await reviewBranch(db, f, root, "/next");
      const next = progress.parse(back).digest;
      await beginAsUser(one, f.publisher, f.tenant, f.devAssignment);
      await one.query(
        "select public.prepare_site_page_branch($1,$2,$3,'/next',$4,0,'',0)",
        [f.tenant, f.site, root, next],
      );
      await one.query("commit");

      const saved = await db.query(
        "select actor_id,used_at is not null as used, jsonb_array_length(compiled) as copies, database_profile from private.site_branch_preparations where site_id=$1 order by used_at nulls last",
        [f.site],
      );

      expect(saved.rows).toEqual([
        {
          actor_id: f.publisher,
          used: true,
          copies: 0,
          database_profile: CAPACITY_PROFILE.version,
        },
        {
          actor_id: f.publisher,
          used: false,
          copies: 250,
          database_profile: CAPACITY_PROFILE.version,
        },
      ]);
    });
  });

  it("round trips an unused schema and refuses to discard an unfinished review or a completed move", async () => {
    await withFixture(async (f, connections) => {
      const db = connections[2];

      const migration = (
        prefix: string,
        name = "20270357366965_al1354_large_moves",
      ) =>
        readFileSync(
          `supabase/migrations/${prefix}${name}.sql`,
          "utf-8",
        ).replaceAll(/^(BEGIN|COMMIT);$/gm, "");

      const schema = async () =>
        (
          await db.query<{
            body: string;
            proacl: string;
          }>(`select pg_get_functiondef(oid) as body,proacl::text from pg_proc
        where proname in ('prepare_site_page_branch','review_site_page_branch','request_site_publish','fulfil_site_publish',
        'site_page_branch','move_site_page_branch','stage_site_branch','take_site_branch','copy_branch_pictures','branch_review_position','check_branch_size')
        union all
        select pg_get_indexdef(indexrelid),'' from pg_index where indrelid='private.site_branch_preparations'::regclass
        union all
        select pg_get_constraintdef(oid),'' from pg_constraint where conrelid='private.site_branch_preparations'::regclass
        union all
        select concat_ws(' ',attname,format_type(atttypid,atttypmod),attnotnull,pg_get_expr(adbin,adrelid)),relacl::text
        from pg_attribute a join pg_class c on c.oid=a.attrelid
        left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
        where a.attnum>0 and ((a.attrelid='private.site_branch_preparations'::regclass and attname<>'database_profile')
          or (a.attrelid='public.site_releases'::regclass and attname='capacity_profile'))
        order by body`)
        ).rows;

      await db.query("begin");
      await db.query("set local search_path = ''");
      const before = await schema();
      const historyBudget = "20270357366967_al1416_history_budget";
      const treeBudget = "20270357366966_al1416_folder_budget";

      await db.query(migration("rollback_", historyBudget));
      const withFolders = await schema();
      await db.query(migration("rollback_", treeBudget));
      const previous = await schema();
      await db.query(migration("rollback_"));
      await db.query(migration(""));
      await expect(schema()).resolves.toEqual(previous);
      await db.query(migration("", treeBudget));
      await expect(schema()).resolves.toEqual(withFolders);
      await db.query(migration("", historyBudget));
      await expect(schema()).resolves.toEqual(before);
      await db.query("rollback");
      const root = await publishPage(db, f, "about");
      await seedChildren(db, f, 251);

      const { digest } = progress.parse(
        await reviewBranch(db, f, root, "/work"),
      );

      await step(db, f, root, digest, 0);
      await db.query("begin");
      await expect(db.query(migration("rollback_"))).rejects.toThrow(
        "A branch preparation exists",
      );
      await db.query("rollback");
      await expect(reviewBranch(db, f, root, "/work")).resolves.toMatchObject({
        prepared: 250,
      });

      await step(db, f, root, digest, 250);
      const move = await preparePage(db, f, root, "work", digest);
      await beginAsService(db);
      await fulfilQuery(db, move);
      await db.query("commit");
      await db.query("begin");
      await expect(db.query(migration("rollback_"))).rejects.toThrow(
        "A branch preparation exists",
      );
      await db.query("rollback");
    });
  });

  it("prepares 2,000 picture pages privately across connections and publishes every address and trail together once", async () => {
    await withFixture(async (f, [writer, reader, db]) => {
      const host = `branch-${randomUUID()}.example.test`;
      await db.query(claimSql({ host, site: f.site, tenant: f.tenant }));
      const root = await publishPage(db, f, "about");
      await seedChildren(db, f, 2000);
      const reviewStart = performance.now();
      const review = await reviewBranch(db, f, root, "/work");
      const reviewMs = Math.round(performance.now() - reviewStart);
      expect(review).toMatchObject({
        count: 1001,
        matches: 1001,
        tooLarge: true,
        withPreparation: { count: 2000, matches: 2000, tooLarge: false },
        prepared: 0,
      });
      const { digest } = progress.parse(review);
      const batches: number[] = [];
      const startingPeakKiB = process.resourceUsage().maxRSS;

      const prepare = async (client: Client, from: number) => {
        const start = performance.now();

        const next = await step(
          client,
          f,
          root,
          digest,
          from,
          from === 0 ? "page" : "",
          from === 0 ? 100 : 0,
        );

        batches.push(Math.round(performance.now() - start));
        expect(next - from).toBe(250);

        return next;
      };

      let prepared = await prepare(writer, 0);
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
        prepared = await prepare(db, prepared);
      }

      expect(batches).toHaveLength(8);

      const original = await db.query(
        "select release_id from public.site_release_heads where site_id=$1 and doc_id=$2",
        [f.site, root],
      );

      const release = z
        .object({ release_id: z.guid() })
        .parse(original.rows[0]).release_id;

      const request = {
        pageDoc: root,
        pageSlug: "work",
        pageVersion: randomUUID(),
        subjectKind: "standard",
        branchDigest: digest,
        confirmation: { key: randomUUID(), release },
      };

      const requestStart = performance.now();
      const intentId = await requestIntent(writer, f, request);
      const requestMs = Math.round(performance.now() - requestStart);

      const move = {
        ...request,
        intentId,
        pageBody: { title: "work", path: "/work", slug: "work", blocks: [] },
        digest: "d".repeat(64),
      };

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
      const activationStart = performance.now();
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
        const fulfilMs = Math.round(performance.now() - activationStart);
        await expect(read()).resolves.toBe(0);
        const commitStart = performance.now();
        await writer.query("commit");
        console.info("Branch move", {
          batches,
          startingPeakKiB,
          reviewMs,
          requestMs,
          activationMs: Math.round(performance.now() - activationStart),
          fulfilMs,
          commitMs: Math.round(performance.now() - commitStart),
          nodePeakKiB: process.resourceUsage().maxRSS,
        });
      } finally {
        completion.abort();
        await visiting;
      }

      await expect(read()).resolves.toBe(2001);
      await expect(requestIntent(db, f, request)).resolves.toBe(intentId);
      await beginAsService(writer);
      const again = await fulfilQuery(writer, move);
      await writer.query("commit");
      expect(again.rows[0]).toMatchObject({ res: { path: "/work" } });

      await db.query(
        "analyze public.site_releases, public.site_release_heads, public.media_uses, private.site_page_addresses, private.cms_media_release_answers",
      );

      await expect(measureLookup(reader, host, true)).resolves.toMatch(
        /Index .*Scan .*on site_page_addresses\b/,
      );
      await measureLookup(reader, host, false);

      const trails = await db.query(
        `select count(distinct r.id)::int as trails from public.site_releases r
          cross join lateral public.read_public_page_trail($2,r.path) t
         where r.intent_id=$1 and t.title='work' and t.path='/work'
           and t.path=regexp_replace(r.path,'/[^/]+$','')`,
        [move.intentId, host],
      );

      expect(trails.rows).toEqual([{ trails: 2000 }]);

      const checks = await db.query(
        `select count(*)::int as moved,
        bool_and(r.path='/work/'||split_part(old.path,'/',3) and h.path=r.path and h.head_revision=2
          and r.body->>'path'=r.path and r.body->>'slug'=substr(r.path,2)
          and r.screened_text=private.extract_release_screened_text(r.path,r.body)
          and r.content_digest=encode(sha256(convert_to(r.body::text,'UTF8')),'hex')) as correct,
        (select count(*)::int from public.audit_logs where tenant_id=$2 and details->>'intent_id'=$1::text) as audits
        from public.site_releases r join public.site_releases old on old.id=r.moved_from_release_id and old.doc_id=r.doc_id
        join public.site_release_heads h on h.tenant_id=r.tenant_id and h.release_id=r.id and h.doc_id=r.doc_id
        join public.media_uses u on u.tenant_id=r.tenant_id and u.release_id=r.id
        join private.cms_media_release_answers a on a.tenant_id=r.tenant_id and a.release_id=r.id and a.asset_id=u.asset_id and a.revision=1
        join private.site_page_addresses prev on prev.tenant_id=r.tenant_id and prev.site_id=r.site_id and prev.locale=r.locale and prev.page_id=r.doc_id and prev.path=old.path and prev.left_at is not null
        join private.site_page_addresses cur on cur.tenant_id=r.tenant_id and cur.site_id=r.site_id and cur.locale=r.locale and cur.page_id=r.doc_id and cur.path=r.path and cur.left_at is null
        where r.intent_id=$1::uuid`,
        [move.intentId, f.tenant],
      );

      expect(checks.rows).toEqual([{ moved: 2000, correct: true, audits: 1 }]);
    });
  }, 60_000);
});
