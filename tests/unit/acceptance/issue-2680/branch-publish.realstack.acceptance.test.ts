import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { claimSql } from "../issue-2676/site-fixture";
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
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
  keepAs,
  lit,
  who,
} from "./harness";
import { confirmPicture } from "./picture-fixture";
import { readColumn, readRows, readText } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("Publishing a branch", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const id = fixtureIds();
  const run = keepAs(db, id);
  const author = who(id, "UST", "mST", "TA");
  const site = randomUUID();
  const root = randomUUID();
  const team = randomUUID();
  const last = randomUUID();
  const media = randomUUID();
  const saved = "2026-12-22T03:25:12.123Z";
  const scope = `${lit(id.TA)},${lit(site)}`;
  const field = (row: unknown, key: string) => readText(readColumn(row, key));

  async function answer(query: ReturnType<typeof run>) {
    const reply = await query;
    expect(reply.code, reply.message).toBeNull();

    return readColumn(reply.rows[0], "receipt");
  }

  const review = (path = "/work", filter = "", offset = 0) =>
    answer(
      run(
        "authenticated",
        author,
        `select public.review_site_page_branch(${scope},${lit(root)},${lit(path)},${lit(filter)},${offset}) as receipt`,
      ),
    );

  function plan(
    page: string,
    slug: string,
    digest?: string,
    expected?: string,
    updatedAt: string | null = saved,
    family: "standard" | "article" = "standard",
  ) {
    const version = randomUUID();
    const key = randomUUID();

    const article =
      family === "article" ? { family, articleDate: "2026-12-01" } : undefined;

    const body = JSON.stringify({
      title: slug,
      path: `/${slug}`,
      slug,
      ...article,
    });

    const requestBody = JSON.stringify({
      title: slug,
      branchDigest: digest,
      ...article,
    });

    const open = () =>
      run(
        "authenticated",
        author,
        `select public.request_site_publish(
      ${scope},${lit(page)},${lit(version)},${lit(slug)},${lit(family)},null,null,'{}','{}',null,null,'listed','en',
      p_page_version_updated_at=>${lit(updatedAt)},p_page_body=>${lit(requestBody)}
      ${expected ? `,p_request_key=>${lit(key)},p_request_fingerprint=>repeat('f',64),p_expected_page_release_id=>${lit(expected)}` : ""}) as receipt`,
      );

    const fulfil = (intent: string) =>
      run(
        "service_role",
        {},
        `select public.fulfil_site_publish(
      ${lit(intent)},${lit(page)},${lit(version)},${lit(slug)},${lit(body)},${page === team ? `array[${lit(media)}::uuid]` : "'{}'"},
      '{}','{}',null,null,null,repeat('a',64),p_page_version_updated_at=>${lit(updatedAt)}) as receipt`,
      );

    const start = async () => field(await answer(open()), "intent_id");

    const publish = async () =>
      field(await answer(fulfil(await start())), "page_release_id");

    return { open, start, fulfil, publish, key, version };
  }

  async function seedPicture(asset: string) {
    await db.query(
      `insert into public.media_assets
        (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type,
         content_hash, master_key, byte_size, width, height, created_by)
       values ($1::uuid,$2,'ready',1000,'image/webp','image/webp',
          encode(sha256(convert_to($1::text,'UTF8')),'hex'),'cms/' || $1::text,1000,10,10,$3)`,
      [asset, id.TA, id.UST],
    );
  }

  beforeAll(async () => {
    await db.connect();
    await db.query("begin");
    await db.query(fixtureSql(id));
    await db.query(
      "insert into cms.site_presentations(id,tenant) values($1,$2)",
      [site, id.TA],
    );
    await db.query(
      "insert into public.sites (id,tenant_id,name,status) values ($1,$2,'A','active')",
      [site, id.TA],
    );
    await seedPicture(media);

    const confirmation = await run(
      "authenticated",
      author,
      confirmPicture(id.TA, site, media),
    );

    if (confirmation.code !== null) {
      throw new Error(confirmation.message);
    }
  }, 60_000);

  beforeEach(async () => {
    await db.query("savepoint scenario");
  });
  afterEach(async () => {
    await db.query("rollback to scenario");
  });

  afterAll(async () => {
    await db.query("rollback");
    await db.end();
  });

  async function branch() {
    await db.query(
      "insert into cms.pages(id,site_id,tenant,slug) values($1,$4,$5,'about'),($2,$4,$5,'team'),($3,$4,$5,'end')",
      [root, team, last, site, id.TA],
    );
    const first = await plan(root, "about").publish();
    const child = plan(team, "about/team");
    const second = await child.publish();
    await plan(last, "about/team/end").publish();

    return { first, second, child };
  }

  async function snapshot() {
    const { rows } = await db.query(
      `select
    (select jsonb_agg(h order by id) from public.site_release_heads h where site_id=$1) heads,
    (select jsonb_agg(a order by path_key) from private.site_page_addresses a where site_id=$1) addresses,
    (select jsonb_agg(i order by id) from public.publish_intents i where site_id=$1) intents,
    (select count(*) from public.site_releases where site_id=$1) releases,
    (select count(*) from public.media_uses where tenant_id=$2) uses,
    (select count(*) from public.audit_logs where tenant_id=$2) audits`,
      [site, id.TA],
    );

    return readRows(rows);
  }

  it("keeps the published addresses of renamed pages through both upgrades and publication", async () => {
    const core = (prefix: string, name = "20270357366793_al1354_page_tree") =>
      readFileSync(`supabase/migrations/${prefix}${name}.sql`, "utf-8")
        .replace(/^BEGIN;$/m, "")
        .replace(/^COMMIT;$/m, "");

    const file = readFileSync(
      "apps/admin/src/migrations/20261229_030000_page_tree.ts",
      "utf-8",
    );

    const [up, down] = [...file.matchAll(/execute\(sql`([\s\S]+?)`\)/g)].map(
      (match) => match[1],
    );

    if (!up || !down) {
      throw new Error("Missing page migration");
    }

    const largeMoves = "20270357366965_al1354_large_moves";
    await db.query(down);
    await db.query(core("rollback_", largeMoves));
    await db.query(core("rollback_"));

    const live = new Map<string, string>([
      [root, "about"],
      [team, "home"],
      [last, "team"],
    ]);

    const expected = new Map<string, string>();

    for (const [page, slug] of live) {
      const rival = randomUUID();
      const extra = randomUUID();
      const owner = randomUUID();

      const claims = [
        [page, `new-${slug}`, slug],
        [rival, slug === "team" ? rival : slug, slug],
        [extra, extra, slug],
      ];

      if (slug === "team") {
        claims.push([owner, slug, "company"]);
        expected.set(owner, "company");
      }

      for (const claim of claims) {
        await db.query(
          "insert into cms.pages(id,tenant,site_id,slug) values($1,$2,$3,$4)",
          [claim[0], id.TA, site, claim[1]],
        );
        await db.query(
          "insert into cms._pages_v(parent_id,version_tenant,version_site_id,version_slug,latest) values($1,$2,$3,$4,true)",
          [claim[0], id.TA, site, claim[2]],
        );
      }

      expected.set(page, slug);
      expected.set(rival, `${slug}-${rival.slice(0, 8)}`);
      expected.set(extra, `${slug}-${extra.slice(0, 8)}`);
      await plan(page, slug).publish();
    }

    await db.query(core(""));
    await db.query(core("rollback_"));
    await db.query(core(""));
    await db.query(up);

    const { rows } = await db.query<{
      id: string;
      slug: string;
      version_slug: string;
    }>(
      "select p.id,p.slug,v.version_slug from cms.pages p join cms._pages_v v on v.parent_id=p.id and v.latest where p.site_id=$1",
      [site],
    );

    expect(rows).toHaveLength(expected.size);

    for (const row of rows) {
      expect.soft(row.slug).toBe(expected.get(row.id));
      expect.soft(row.version_slug).toBe(row.slug);

      if (live.has(row.id)) {
        await plan(row.id, row.version_slug).publish();
      }
    }

    const heads = await db.query(
      "select path,head_revision::int as revision from public.site_release_heads where site_id=$1 order by path",
      [site],
    );

    expect(heads.rows).toEqual(
      ["/", "/about", "/team"].map((path) => ({ path, revision: 2 })),
    );
  }, 30_000);

  const article = (page: string, slug: string) =>
    plan(page, slug, undefined, undefined, saved, "article");

  it("refuses a new page, an article and a branch move under a published article before issuing an intent", async () => {
    await article(root, "news").publish();
    const before = await snapshot();

    for (const child of [
      plan(last, "news/page"),
      article(last, "news/story"),
    ]) {
      await expect(child.open()).resolves.toMatchObject({
        code: "22023",
        message: "Publish an ordinary page at the parent address first.",
      });
    }

    await expect(
      run(
        "authenticated",
        author,
        `select public.review_site_page_branch(${scope},${lit(last)},'/news/moved')`,
      ),
    ).resolves.toMatchObject({
      code: "22023",
      message: "Publish an ordinary page at the parent address first.",
    });
    await expect(snapshot()).resolves.toEqual(before);
  });

  it("keeps a published parent with children from becoming an article even when its path stays the same", async () => {
    await branch();
    const before = await snapshot();

    for (const slug of ["about", "renamed"]) {
      await expect(article(root, slug).open()).resolves.toMatchObject({
        code: "22023",
        message: "Move the pages below this page first.",
      });
      await expect(snapshot()).resolves.toEqual(before);
    }
  });

  it("checks again when a child goes live between the parent request and fulfilment", async () => {
    await plan(root, "about").publish();
    const correction = article(root, "about");
    const intent = await correction.start();
    await plan(last, "about/new").publish();
    const before = await snapshot();
    await expect(correction.fulfil(intent)).resolves.toMatchObject({
      code: "40001",
      message:
        "The website changed while you were looking. Check the list again.",
    });
    await expect(snapshot()).resolves.toEqual(before);
  });

  it("checks again when the parent becomes an article before the first child goes live", async () => {
    await plan(root, "about").publish();
    const child = plan(last, "about/new");
    const intent = await child.start();
    await article(root, "about").publish();
    const before = await snapshot();
    await expect(child.fulfil(intent)).resolves.toMatchObject({
      code: "40001",
      message:
        "The website changed while you were looking. Check the list again.",
    });
    await expect(snapshot()).resolves.toEqual(before);
  });

  it("requires a live parent even for an older publisher", async () => {
    const missing = plan(team, "about/team");
    await expect(missing.open()).resolves.toMatchObject({ code: "22023" });
  });

  it.each(["unanswered", "withdrawn", "expired"])(
    "keeps the whole branch in place when a child’s picture is %s",
    async (reason) => {
      const { first, second } = await branch();
      const move = plan(root, "work", field(await review(), "digest"), first);
      const intent = await move.start();

      if (reason === "unanswered") {
        const legacy = randomUUID();
        await seedPicture(legacy);
        await db.query(
          "insert into public.media_uses(tenant_id,asset_id,release_id,created_by) values($1,$2,$3,$4)",
          [id.TA, legacy, second, id.UST],
        );
      } else {
        const answerValues =
          reason === "withdrawn"
            ? "null,null,null,'withdraw','rights'"
            : "'own','2000-01-01','no','confirm',null";

        await answer(
          run(
            "authenticated",
            author,
            `select public.record_cms_picture_use(${scope},${lit(media)},1,${answerValues}) as receipt`,
          ),
        );
      }

      const before = await snapshot();
      const preview = await review();
      expect(preview).toMatchObject({
        count: 2,
        matches: 2,
        blockerCount: 1,
        rows: [
          {
            pageId: team,
            oldPath: "/about/team",
            blocker: "Check the pictures on this page before moving it.",
            pictureBlocked: true,
          },
          { pageId: last, blocker: null },
        ],
      });
      expect(JSON.stringify(preview)).not.toContain(media);
      expect(JSON.stringify(preview)).not.toContain(second);
      await expect(review("/work", "end")).resolves.toMatchObject({
        matches: 1,
        blockerCount: 1,
        rows: [{ pageId: last, blocker: null }],
      });
      await expect(review("/work", "", 1)).resolves.toMatchObject({
        matches: 2,
        blockerCount: 1,
        rows: [{ pageId: last, blocker: null }],
      });
      await expect(move.fulfil(intent)).resolves.toMatchObject({
        code: "42501",
        message: reason,
      });
      await expect(snapshot()).resolves.toEqual(before);
    },
  );

  it("shows a picture that was withdrawn and confirmed again once its page moves with the parent", async () => {
    const { first } = await branch();

    const record = (revision: number, values: string) =>
      answer(
        run(
          "authenticated",
          author,
          `select public.record_cms_picture_use(${scope},${lit(media)},${revision},${values}) as receipt`,
        ),
      );

    const served = async () => {
      const { rows } = await db.query<{ served: boolean }>(
        "select private.cms_picture_served(tenant_id,site_id,locale,$1,release_id) as served from public.site_release_heads where doc_id=$2",
        [media, team],
      );

      return rows;
    };

    await expect(served()).resolves.toEqual([{ served: true }]);
    await record(1, "null,null,null,'withdraw','rights'");
    await record(2, "'own',null,'no','confirm',null");
    await expect(served()).resolves.toEqual([{ served: false }]);
    await plan(root, "work", field(await review(), "digest"), first).publish();
    await expect(served()).resolves.toEqual([{ served: true }]);
  });

  it("moves exactly the released versions with media, screens the new address, and recovers the requested page after a lost reply", async () => {
    const { first, second, child } = await branch();
    const preview = await review();
    expect(preview).toMatchObject({
      count: 2,
      blockerCount: 0,
      rows: [
        { pageId: team, oldPath: "/about/team", newPath: "/work/team" },
        { pageId: last, oldPath: "/about/team/end", newPath: "/work/team/end" },
      ],
    });
    const digest = field(preview, "digest");
    await expect(review("/work", "END")).resolves.toMatchObject({
      count: 2,
      digest,
      rows: [{ pageId: last }],
    });
    const move = plan(root, "work", digest, first);
    const intent = await move.start();
    const result = await answer(move.fulfil(intent));
    const release = field(result, "page_release_id");

    const { rows } = await db.query(
      `select h.path,h.doc_id,h.head_revision::int,r.id,r.moved_from_release_id,r.body,r.doc_version_id,r.doc_updated_at,r.path as released_path,
      r.screened_text = private.extract_release_screened_text(h.path,r.body) as screened,
      (select count(*)::int from public.media_uses m where m.release_id=r.id and m.asset_id=$2) as uses
      from public.site_release_heads h join public.site_releases r on r.id=h.release_id
      where r.intent_id=$1 order by h.path`,
      [intent, media],
    );

    expect(rows).toMatchObject([
      { path: "/work", doc_id: root, id: release, head_revision: 2 },
      {
        path: "/work/team",
        doc_id: team,
        head_revision: 2,
        moved_from_release_id: second,
        doc_version_id: child.version,
        doc_updated_at: new Date(saved),
        screened: true,
        uses: 1,
        released_path: "/work/team",
        body: { title: "about/team", slug: "work/team", path: "/work/team" },
      },
      {
        path: "/work/team/end",
        doc_id: last,
        head_revision: 2,
        released_path: "/work/team/end",
        screened: true,
      },
    ]);

    const book = await db.query(
      "select path,left_at is null as current from private.site_page_addresses where site_id=$1 order by path",
      [site],
    );

    expect(book.rows).toEqual(
      [
        "/about",
        "/about/team",
        "/about/team/end",
        "/work",
        "/work/team",
        "/work/team/end",
      ].map((path) => ({ path, current: path.startsWith("/work") })),
    );
    const after = await snapshot();
    await expect(move.start()).resolves.toBe(intent);
    await expect(answer(move.fulfil(intent))).resolves.toMatchObject({
      page_release_id: release,
      already_fulfilled: true,
    });
    await expect(
      answer(
        run(
          "authenticated",
          author,
          `select public.read_site_publish_result(${scope},${lit(move.key)}) receipt`,
        ),
      ),
    ).resolves.toMatchObject({ pageReleaseId: release, pageState: "current" });
    await expect(snapshot()).resolves.toEqual(after);
  });

  it.each(["digest", "copy"])(
    "keeps the release history when rolling back after a %s",
    async (kind) => {
      const source = await plan(root, "about").publish();

      if (kind === "digest") {
        await plan(root, "work", field(await review(), "digest")).start();
      } else {
        await db.query(`create function pg_temp.copy_source() returns trigger language plpgsql as $$begin new.moved_from_release_id=${lit(source)}; return new; end$$;
        create trigger copy_source before insert on public.site_releases for each row execute function pg_temp.copy_source()`);
        await plan(root, "about").publish();
      }

      const undo = readFileSync(
        "supabase/migrations/rollback_20270357366793_al1354_page_tree.sql",
        "utf-8",
      )
        .replace(/^BEGIN;$/m, "")
        .replace(/^COMMIT;$/m, "");

      await expect(db.query(undo)).rejects.toThrow("A reviewed move exists.");
    },
  );

  it("recognizes the confirmed document even when its release also names a source", async () => {
    const { first } = await branch();
    const move = plan(root, "work", field(await review(), "digest"), first);
    await db.query(`create function pg_temp.note_source() returns trigger language plpgsql as $$begin new.moved_from_release_id=${lit(first)}; return new; end$$;
      create trigger note_source before insert on public.site_releases for each row when (new.doc_id=${lit(root)}) execute function pg_temp.note_source()`);

    const release = await move.publish();
    await expect(
      answer(
        run(
          "authenticated",
          author,
          `select public.read_site_publish_result(${scope},${lit(move.key)}) receipt`,
        ),
      ),
    ).resolves.toMatchObject({ pageReleaseId: release, pageState: "current" });
  });

  it("keeps the current address publishable without its parent, then moves the live children when the withdrawn page returns", async () => {
    await branch();

    await db.query(
      "update public.site_release_heads set head_revision=head_revision+1,status='withdrawn',release_id=null,withdrawal_cause='manual' where doc_id=$1",
      [root],
    );

    await plan(team, "about/team").publish();
    await expect(plan(team, "about/people").open()).resolves.toMatchObject({
      code: "22023",
    });
    const preview = await review();
    expect(preview).toMatchObject({ count: 2 });
    await plan(root, "work", field(preview, "digest")).publish();

    const { rows } = await db.query(
      "select path from public.site_release_heads where site_id=$1 order by path",
      [site],
    );

    expect(rows).toEqual([
      { path: "/work" },
      { path: "/work/team" },
      { path: "/work/team/end" },
    ]);
  });

  it("an older publisher can edit in place but cannot move unreviewed children or place the parent below one", async () => {
    await branch();
    await plan(root, "about").publish();
    await expect(plan(root, "about/team/new").open()).resolves.toMatchObject({
      code: "22023",
      message: "Publish “about/team” first.",
    });
    const move = plan(root, "work");
    const intent = await move.start();
    const before = await snapshot();
    await expect(move.fulfil(intent)).resolves.toMatchObject({ code: "40001" });
    await expect(snapshot()).resolves.toEqual(before);
  });

  it("refuses both sides of a sibling swap and keeps both branches intact", async () => {
    await branch();
    const sibling = randomUUID();
    await plan(sibling, "about/news").publish();

    for (const { page, slug } of [
      { page: team, slug: "about/news" },
      { page: sibling, slug: "about/team" },
    ]) {
      const preview = await answer(
        run(
          "authenticated",
          author,
          `select public.review_site_page_branch(${scope},${lit(page)},${lit(`/${slug}`)}) receipt`,
        ),
      );

      expect(preview).toMatchObject({
        rootBlocker: "This address is already in use or reserved.",
      });
      const swap = plan(page, slug, field(preview, "digest"));
      const intent = await swap.start();
      const before = await snapshot();
      await expect(swap.fulfil(intent)).resolves.toMatchObject({
        code: "23505",
      });
      await expect(snapshot()).resolves.toEqual(before);
    }
  });

  it("rejects review for another organization or website and exposes no address history for either", async () => {
    await branch();
    const move = plan(root, "work", field(await review(), "digest"));
    await move.publish();

    for (const { tenant, website } of [
      { tenant: id.TB, website: site },
      { tenant: id.TA, website: randomUUID() },
    ]) {
      const scopeIds = `${lit(tenant)},${lit(website)}`;

      await expect(
        run(
          "authenticated",
          author,
          `select public.review_site_page_branch(${scopeIds},${lit(root)},'/next')`,
        ),
      ).resolves.toMatchObject({ code: "42501" });

      const lookup = await answer(
        run(
          "authenticated",
          author,
          `select public.web_studio_page_links(${scopeIds},array['/about/team'],${lit(team)},${lit(root)}) receipt`,
        ),
      );

      expect(lookup).toBeNull();
    }
  });

  it("screens a protected full name split between the new prefix and the child", async () => {
    await branch();

    await db.query(
      "update public.parties set display_name='Work Team',public_alias='Field group',security_level='restricted',security_level_source='manual' where id=$1",
      [id.pMN],
    );

    const preview = await review();
    expect(preview).toMatchObject({
      blockerCount: 2,
      rows: [
        { blocker: "Choose another address to protect a worker." },
        { blocker: "Choose another address to protect a worker." },
      ],
    });
    const move = plan(root, "work", field(preview, "digest"));
    const intent = await move.start();
    const before = await snapshot();
    const refusal = await move.fulfil(intent);
    expect(refusal.code).toBe("22023");
    expect(refusal.message).toContain("about/team/end");
    await expect(snapshot()).resolves.toEqual(before);
  });

  it("reports all reserved addresses but names only the first ten on refusal", async () => {
    await plan(root, "about").publish();

    for (let index = 0; index < 12; index++) {
      await plan(
        randomUUID(),
        `about/office-${String(index).padStart(2, "0")}`,
      ).publish();
    }

    const preview = await review("/give");
    expect(preview).toMatchObject({ count: 12, blockerCount: 12 });
    const move = plan(root, "give", field(preview, "digest"));
    const intent = await move.start();
    const before = await snapshot();
    const refusal = await move.fulfil(intent);
    expect(refusal.code).toBe("22023");
    expect(refusal.message).toContain("(12)");
    expect(refusal.message).toContain("office-09");
    expect(refusal.message).not.toContain("office-10");
    await expect(snapshot()).resolves.toEqual(before);
  });

  it.each([
    "public.site_release_heads",
    "public.media_uses",
    "private.site_page_addresses",
    "public.audit_logs",
  ])("rolls back the whole move on a late failure at %s", async (table) => {
    await branch();
    const move = plan(root, "work", field(await review(), "digest"));
    const intent = await move.start();
    const before = await snapshot();

    const when =
      table === "public.site_release_heads"
        ? "when (new.path='/work/team/end')"
        : "";

    await db.query(`create function pg_temp.refuse_move() returns trigger language plpgsql as $$begin raise exception 'late failure'; end$$;
      create trigger refuse_move after insert or update on ${table} for each row ${when} execute function pg_temp.refuse_move()`);
    await expect(move.fulfil(intent)).resolves.toMatchObject({
      message: "late failure",
    });
    await expect(snapshot()).resolves.toEqual(before);
  });

  it.each(["published", "withdrawn", "restricted", "added"])(
    "detects a child %s between review and activation under the lock",
    async (change) => {
      await branch();
      const move = plan(root, "work", field(await review(), "digest"));
      const intent = await move.start();

      if (change === "published" || change === "added") {
        const existing = change === "published";
        await plan(
          existing ? last : randomUUID(),
          change === "published" ? "about/team/end" : "about/new",
        ).publish();
      } else {
        await db.query(
          "update public.site_release_heads set head_revision=head_revision+1,status='withdrawn',release_id=null,withdrawal_cause=$2,path=case when $2='manual' then path else null end where doc_id=$1",
          [last, change === "withdrawn" ? "manual" : "worker_restriction"],
        );
      }

      const before = await snapshot();
      await expect(move.fulfil(intent)).resolves.toMatchObject({
        code: "40001",
        message:
          "The website changed while you were looking. Check the list again.",
      });
      await expect(snapshot()).resolves.toEqual(before);
    },
  );

  it("answers consistently outside the selected organization", async () => {
    const caller = who(id, "UMBO", "mMBO", "TB");

    for (const header of [id.TB, "not-a-uuid"]) {
      for (const call of ["web_studio_page_links", "review_site_page_branch"]) {
        const ask = (website: string) =>
          run(
            "authenticated",
            caller,
            `with context as materialized (select set_config('request.headers',${lit(JSON.stringify({ ...caller.headers, "x-asym-tenant": header }))},true))
           select public.${call}(${lit(id.TA)},${lit(website)},${call === "web_studio_page_links" ? "'{}'" : `${lit(root)},'/next'`}) receipt from context`,
          );

        const real = await ask(site);
        const missing = await ask(randomUUID());
        expect(real).toEqual(missing);

        expect(real).toMatchObject(
          call === "web_studio_page_links"
            ? { rows: [{ receipt: null }], code: null }
            : { rows: [], code: "42501" },
        );
      }
    }
  });

  it("limits address lookups to 500 spellings", async () => {
    const lookup = (size: number) =>
      run(
        "authenticated",
        author,
        `select public.web_studio_page_links(${scope},array_fill('/about'::text,array[${size}])) receipt`,
      );

    await expect(answer(lookup(500))).resolves.toMatchObject({ links: {} });
    await expect(answer(lookup(501))).resolves.toBeNull();
  });

  const takeOffline = (doc: string, release: string) =>
    run(
      "authenticated",
      author,
      `select public.withdraw_site_release(${scope},'page',${lit(doc)},'en','Requested',${lit(release)}) receipt`,
    );

  it("keeps only the former address reserved after an offline page is deleted", async () => {
    await branch();
    const previous = await plan(last, "about/team/end").publish();
    await answer(takeOffline(last, previous));
    await db.query("delete from cms.pages where id=$1", [last]);
    const list = await review();
    expect(list).toMatchObject({ count: 1, rows: [{ pageId: team }] });
    await plan(root, "work", field(list, "digest")).publish();
    await plan(randomUUID(), "work/team/end").publish();

    const book = await db.query(
      "select path from private.site_page_addresses where site_id=$1 and page_id=$2",
      [site, last],
    );

    expect(book.rows).toEqual([{ path: "/about/team/end" }]);
  });

  it.each(["move", "withdrawal"])(
    "refuses a first publication after its parent changes by %s",
    async (action) => {
      const published = await plan(root, "about").publish();
      const child = plan(team, "about/team");
      const intent = await child.start();

      await (action === "move"
        ? plan(root, "work", field(await review(), "digest")).publish()
        : answer(takeOffline(root, published)));

      const before = await snapshot();
      await expect(child.fulfil(intent)).resolves.toMatchObject({
        code: "40001",
        message:
          "The website changed while you were looking. Check the list again.",
      });
      await expect(snapshot()).resolves.toEqual(before);
      await expect(child.open()).resolves.toMatchObject({ code: "22023" });
    },
  );

  it("keeps a confirmed publication current through moves until someone republishes", async () => {
    const { second } = await branch();
    const publish = plan(team, "about/team", undefined, second);
    const confirmed = await publish.publish();

    const result = (key: string, withdrawal = false) =>
      answer(
        run(
          "authenticated",
          author,
          `select public.read_site_publish_result(${scope},${lit(key)},null,${withdrawal}) receipt`,
        ),
      );

    await expect(result(publish.key)).resolves.toMatchObject({
      pageReleaseId: confirmed,
      pageState: "current",
    });
    await plan(root, "work", field(await review(), "digest")).publish();
    await plan(root, "news", field(await review("/news"), "digest")).publish();

    const moved = await db.query(
      "select release_id from public.site_release_heads where doc_id=$1",
      [team],
    );

    await expect(result(publish.key)).resolves.toMatchObject({
      pageReleaseId: confirmed,
      pageState: "current",
    });
    await expect(result(confirmed, true)).resolves.toEqual({
      status: "not_withdrawn",
      movedToReleaseId: field(moved.rows[0], "release_id"),
    });
    await plan(team, "news/team").publish();
    await plan(root, "next", field(await review("/next"), "digest")).publish();
    await expect(result(publish.key)).resolves.toMatchObject({
      pageState: "replaced",
    });
    await expect(result(confirmed, true)).resolves.toEqual({
      status: "not_withdrawn",
    });
  });

  it.each(["manual", "worker_restriction"])(
    "keeps children with their offline parent after a move and a return (%s)",
    async (cause) => {
      const host = `offline-${randomUUID()}.example.test`;
      await db.query(claimSql({ host, site, tenant: id.TA }));
      const { second } = await branch();

      await (cause === "manual"
        ? answer(takeOffline(team, second))
        : db.query(
            "update public.site_release_heads set status='withdrawn',withdrawal_cause=$2,release_id=null,path=null,head_revision=head_revision+1 where doc_id=$1",
            [team, cause],
          ));

      await plan(root, "work", field(await review(), "digest")).publish();

      const head = await db.query(
        "select path,head_revision::int,status,release_id from public.site_release_heads where doc_id=$1",
        [team],
      );

      expect(head.rows).toEqual([
        {
          path: cause === "manual" ? "/work/team" : null,
          head_revision: 2,
          status: "withdrawn",
          release_id: null,
        },
      ]);

      const book = await db.query(
        "select path,left_at is null as current from private.site_page_addresses where page_id=$1 order by path",
        [team],
      );

      expect(book.rows).toEqual(
        cause === "manual"
          ? [
              { path: "/about/team", current: false },
              { path: "/work/team", current: true },
            ]
          : [{ path: null, current: true }],
      );

      const lookup = await answer(
        run(
          "authenticated",
          author,
          `select public.web_studio_page_links(${scope},'{}',${lit(last)},${lit(team)}) receipt`,
        ),
      );

      expect(lookup).toMatchObject({ unchangedParent: true });
      await plan(last, "work/team/end").publish();
      const rival = plan(randomUUID(), "work/team");
      await expect(rival.fulfil(await rival.start())).resolves.toMatchObject({
        code: "23505",
      });

      const target = await db.query(
        "select release_id from public.site_release_heads where doc_id=$1",
        [root],
      );

      await expect(
        run(
          "authenticated",
          author,
          `select public.repair_site_address(${scope},'/work/team',${lit(field(target.rows[0], "release_id"))},null,${lit(randomUUID())}) receipt`,
        ),
      ).resolves.toMatchObject({
        code: "23505",
        message: "This address is reserved. Choose another web address.",
      });
      await db.query("savepoint return_case");
      await plan(team, "work/team").publish();

      const redirect = () =>
        run(
          "anon",
          {},
          `select path from public.read_public_old_address(${lit(host)},'/about/team')`,
        );

      await expect(redirect()).resolves.toMatchObject({
        rows: [{ path: "/work/team" }],
      });
      await db.query("rollback to return_case");

      const renamed = await answer(
        run(
          "authenticated",
          author,
          `select public.review_site_page_branch(${scope},${lit(team)},'/work/people') receipt`,
        ),
      );

      expect(renamed).toMatchObject({
        count: 1,
        rows: [{ pageId: last, newPath: "/work/people/end" }],
      });
      await plan(team, "work/people", field(renamed, "digest")).publish();
      await expect(redirect()).resolves.toMatchObject({
        rows: [{ path: "/work/people" }],
      });
      expect(
        (
          await db.query(
            "select path from public.site_release_heads where doc_id=$1",
            [last],
          )
        ).rows,
      ).toEqual([{ path: "/work/people/end" }]);
    },
  );

  it("keeps an unreviewed nested leaf in place for an older publisher", async () => {
    await branch();
    await plan(last, "about/team/end").publish();
    const move = plan(last, "end");
    await expect(move.fulfil(await move.start())).resolves.toMatchObject({
      code: "40001",
      message:
        "The website changed while you were looking. Check the list again.",
    });
  });

  it("reports a changed publication to an editor waiting behind the parent move", async () => {
    await branch();
    const edit = plan(team, "about/team");
    const intent = await edit.start();
    await plan(root, "work", field(await review(), "digest")).publish();
    await expect(edit.fulfil(intent)).resolves.toMatchObject({
      code: "40001",
      message: "Page head changed while publishing",
    });
  });

  it("withdraws the confirmed content through two moves and recovers the same receipt", async () => {
    const { second } = await branch();
    await plan(root, "work", field(await review(), "digest")).publish();
    await plan(root, "news", field(await review("/news"), "digest")).publish();
    await db.query("savepoint before_withdrawal");
    const receipt = await answer(takeOffline(team, second));
    expect(receipt).toMatchObject({
      withdrawn_release_id: second,
      status: "withdrawn",
    });
    await expect(answer(takeOffline(team, second))).resolves.toMatchObject({
      withdrawn_release_id: second,
    });

    const read = await answer(
      run(
        "authenticated",
        author,
        `select public.read_site_publish_result(${scope},${lit(second)},null,true) receipt`,
      ),
    );

    expect(read).toMatchObject({
      withdrawnReleaseId: second,
      status: "withdrawn",
    });

    const audit = await db.query(
      "select details->>'withdrawn_release_id' confirmed from public.audit_logs where tenant_id=$1 and action='site_release.withdrawn' and details->>'doc_id'=$2",
      [id.TA, team],
    );

    expect(audit.rows).toEqual([{ confirmed: second }]);
    await db.query("rollback to before_withdrawal");
    await plan(team, "news/team").publish();
    await plan(root, "now", field(await review("/now"), "digest")).publish();
    await expect(takeOffline(team, second)).resolves.toMatchObject({
      code: "40001",
    });
  });

  it("preserves the original publication time for a version without a save time", async () => {
    await plan(root, "about").publish();

    await db.query(`create function pg_temp.earlier_release() returns trigger language plpgsql as $$begin new.published_at=now()-interval '1 day'; return new; end$$;
      create trigger earlier_release before insert on public.site_releases for each row when (new.doc_id=${lit(team)} and new.moved_from_release_id is null) execute function pg_temp.earlier_release()`);

    const original = await plan(
      team,
      "about/team",
      undefined,
      undefined,
      null,
    ).publish();

    await plan(root, "work", field(await review(), "digest")).publish();

    const result = await db.query(
      "select r.doc_updated_at=source.published_at and source.published_at<r.published_at as kept from public.site_releases r join public.site_releases source on source.id=r.moved_from_release_id where source.id=$1",
      [original],
    );

    expect(result.rows).toEqual([{ kept: true }]);
  });
});
