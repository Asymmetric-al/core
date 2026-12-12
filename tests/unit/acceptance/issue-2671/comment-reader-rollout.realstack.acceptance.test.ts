import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { migrationBody } from "../issue-2674/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies the comment rollout database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-2671 member comment rollout", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const ids = fixtureIds();
  const as = asRole(db, ids);
  const post = randomUUID();
  const root = randomUUID();
  const reply = randomUUID();
  const reader = `select * from public.post_comments_for_reader('${post}')`;
  const raw = `select id, post_id, user_id, parent_id, content, created_at, updated_at
                 from public.post_comments where post_id = '${post}' order by created_at`;
  const names = `select * from public.post_comment_authors('${post}')`;
  const member = (sql: string, secondTenant = false) =>
    as(
      "authenticated",
      {
        sub: "UDON",
        headers: {
          "x-asym-tenant": ids[secondTenant ? "TB" : "TA"]!,
          "x-asym-assignment": ids[secondTenant ? "mDonB" : "mDonA"]!,
        },
      },
      sql,
    );

  beforeAll(async () => {
    await db.connect();
    await db.query("begin");
    await db.query(fixtureSql(ids));
    await db.query(
      "insert into public.posts (id, tenant_id, content, status, visibility) values ($1, $2, 'Update', 'published', 'public')",
      [post, ids.TA],
    );
    await db.query(
      "update public.posts set review_state = 'approved' where id = $1",
      [post],
    );
    await db.query(
      "update public.profiles set avatar_url = 'https://example.test/avatar.png' where user_id = $1",
      [ids.UADM],
    );
    await db.query(
      `insert into public.post_comments (id, tenant_id, post_id, user_id, content, parent_id, created_at)
       values ($1, $2, $3, $4, 'Root', null, now()),
              ($5, $2, $3, $6, 'Reply', $1, null)`,
      [root, ids.TA, post, ids.UADM, reply, ids.UFC],
    );
  });
  afterAll(async () => {
    await db.query("rollback");
    await db.end();
  });

  async function expectLegacyThread() {
    const rows = await member(raw);
    const authors = await member(names);
    expect(rows.code, rows.message).toBeNull();
    expect(authors.code, authors.message).toBeNull();
    const byLogin = new Map(authors.rows.map((a) => [a.user_id, a]));
    expect(
      rows.rows.map((row) => [
        row.id,
        row.parent_id,
        row.content,
        byLogin.get(row.user_id)?.display_name,
        byLogin.get(row.user_id)?.avatar_url,
      ]),
    ).toEqual([
      [root, null, "Root", "Blair Admin", "https://example.test/avatar.png"],
      [reply, root, "Reply", "Avery Finance-Care", null],
    ]);
  }

  async function expectReaderThread() {
    const result = await member(reader);
    expect(result.code, result.message).toBeNull();
    expect(result.rows).toEqual([
      {
        id: root,
        post_id: post,
        parent_id: null,
        content: "Root",
        created_at: expect.any(Date),
        updated_at: expect.anything(),
        author_name: "Blair Admin",
        author_avatar_url: "https://example.test/avatar.png",
      },
      {
        id: reply,
        post_id: post,
        parent_id: root,
        content: "Reply",
        created_at: null,
        updated_at: expect.anything(),
        author_name: "Avery Finance-Care",
        author_avatar_url: null,
      },
    ]);
    const { rows } = await db.query(
      `select pg_get_userbyid(p.proowner) as owner, p.prosecdef, p.provolatile, p.proconfig,
              array(select a.grantee::regrole::text from aclexplode(p.proacl) a
                     where a.privilege_type = 'EXECUTE' order by 1) as executors
         from pg_proc p where p.oid = 'public.post_comments_for_reader(uuid)'::regprocedure`,
    );
    expect(rows).toEqual([
      {
        owner: "postgres",
        prosecdef: true,
        provolatile: "s",
        proconfig: ['search_path=""'],
        executors: ["authenticated", "postgres"],
      },
    ]);
  }

  const contract = "20270158040000_al2671_engagement_privacy.sql";

  async function expectContract() {
    await expectReaderThread();
    for (const sql of [raw, names])
      expect(await member(sql)).toMatchObject({ code: null, rows: [] });
    expect(
      (await member(`select * from authz.post_comment_author_names('${post}')`))
        .code,
    ).toBe("42501");
  }

  it("keeps the same populated reader and grants across contract, database rollback and reapplication", async () => {
    await expectContract();
    const identity = async () =>
      (
        await db.query(
          "select 'public.post_comments_for_reader(uuid)'::regprocedure::oid as id",
        )
      ).rows[0].id;
    const original = await identity();
    await db.query("savepoint cutover");
    try {
      await db.query(migrationBody(`supabase/migrations/rollback_${contract}`));
      await expectReaderThread();
      expect(await identity()).toBe(original);
      await expectLegacyThread();
      await expectReaderThread();
      const up = migrationBody(`supabase/migrations/${contract}`);
      await db.query(
        "select platform.record_migration_head('supabase', '20270154010000')",
      );
      await db.query("savepoint premature");
      await expect(db.query(up)).rejects.toMatchObject({ code: "55000" });
      await db.query("rollback to savepoint premature");
      await expectLegacyThread();
      await db.query(
        "select platform.record_migration_head('supabase', '20270158000000')",
      );
      await db.query("savepoint missing_grant");
      await db.query(
        "revoke execute on function public.post_comments_for_reader(uuid) from authenticated",
      );
      await expect(db.query(up)).rejects.toMatchObject({ code: "55000" });
      await db.query("rollback to savepoint missing_grant");
      await db.query(up);
      expect(await identity()).toBe(original);
      await expectContract();
    } finally {
      await db.query("rollback to savepoint cutover");
    }
  });

  it("follows the selected assignment and post visibility, even when called directly", async () => {
    expect((await as("anon", {}, reader)).code).toBe("42501");
    expect(await member(reader, true)).toMatchObject({ code: null, rows: [] });
    await db.query("savepoint visibility");
    try {
      await db.query(
        "update public.posts set visibility = 'followers' where id = $1",
        [post],
      );
      expect(await member(reader)).toMatchObject({ code: null, rows: [] });
      await db.query(
        "update public.posts set visibility = 'public', status = 'draft' where id = $1",
        [post],
      );
      expect(await member(reader)).toMatchObject({ code: null, rows: [] });
    } finally {
      await db.query("rollback to savepoint visibility");
    }
  });
});
