import { readText } from "../issue-2681/postgres-result";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
} from "./harness";
import {
  commentAuthorsOf,
  commentsForReaderSql,
} from "../shared/comments-for-reader";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2675 the commenters' names on a post, as a member reads them through post_comments_for_reader since AL-2671 (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
    const as = asRole(db, id);
    const post = randomUUID();

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function tx(fn: () => Promise<void>) {
      await db.query("begin");

      try {
        await db.query(fixtureSql(id));
        // A published public post in TA, commented on by the administrator
        // and by the finance and member-care person.
        await db.query(
          `insert into public.posts (id, tenant_id, content, status, visibility)
           values ($1, $2, 'acc2675 post', 'published', 'public')`,
          [post, id.TA],
        );
        await db.query(
          "update public.posts set review_state = 'approved' where id = $1",
          [post],
        );
        await db.query(
          `insert into public.post_comments (post_id, user_id, content)
           values ($1, $2, 'first'), ($1, $3, 'second'), ($1, $2, 'third')`,
          [post, id.UADM, id.UFC],
        );
        await db.query(
          "update public.profiles set avatar_url = 'https://example.org/a.png' where user_id = $1",
          [id.UADM],
        );
        await fn();
      } finally {
        await db.query("rollback");
      }
    }

    /** What `sub` gets for the post, ordered by commenter. */
    const SCOPES = {
      UDON: ["TA", "mDonA"],
      UB: ["TB", "mB"],
      UREV: ["TA", "mRev"],
    } satisfies Record<string, [keyof typeof id, keyof typeof id]>;

    const call = async (sub: keyof typeof SCOPES = "UDON") => {
      const [tenant, assignment] = SCOPES[sub];

      const r = await as(
        "authenticated",
        {
          sub,
          headers: {
            "x-asym-tenant": readText(id[tenant]),
            "x-asym-assignment": readText(id[assignment]),
          },
        },
        commentsForReaderSql(post),
      );

      return { ...r, rows: await commentAuthorsOf(db, r.rows ?? []) };
    };

    const byUser = (
      rows: {
        user_id: string;
        display_name: string | null;
        avatar_url: string | null;
      }[],
    ) => [...rows].sort((a, b) => a.user_id.localeCompare(b.user_id));

    it("gives a member of the post's organization each commenter's display name and avatar, once each", () =>
      tx(async () => {
        // UDON is a donor in TA, the post's organization.
        const r = await call("UDON");
        expect(r.code, r.message).toBeNull();
        expect(r.rows).toEqual(
          byUser([
            {
              user_id: readText(id.UADM),
              display_name: "Blair Admin",
              avatar_url: "https://example.org/a.png",
            },
            {
              user_id: readText(id.UFC),
              display_name: "Avery Finance-Care",
              avatar_url: null,
            },
          ]),
        );
      }));

    it("gives no name for a blank display name, even when first, last and full names are set", () =>
      tx(async () => {
        await db.query(
          `update public.profiles
              set display_name = '   ', first_name = 'Avery', last_name = 'Care',
                  full_name = 'Avery Care'
            where user_id = $1`,
          [id.UFC],
        );
        const r = await call("UDON");
        expect(r.code, r.message).toBeNull();
        expect(r.rows.find((row) => row.user_id === id.UFC)).toEqual({
          user_id: id.UFC,
          display_name: null,
          avatar_url: null,
        });
      }));

    it("gives a signed-in person outside the post's organization no commenter at all (AL-2680, WP7 pull request 1 fix round S7: it answers only for an approved post of the request's organization)", () =>
      tx(async () => {
        // UB is finance staff in TB only; UREV's row in TA is revoked.
        for (const sub of ["UB", "UREV"] satisfies (keyof typeof SCOPES)[]) {
          const r = await call(sub);
          expect(r.code, r.message).toBeNull();
          expect(r.rows, sub).toEqual([]);
        }
      }));

    it("names no one on a post that is not published and public", () =>
      tx(async () => {
        // Each call succeeds, with no row: an empty answer, not a refusal.
        const answer = async () => {
          const r = await call();
          expect(r.code, r.message).toBeNull();

          return r.rows;
        };

        await expect(answer()).resolves.toHaveLength(2);
        await db.query(
          "update public.posts set visibility = 'followers' where id = $1",
          [post],
        );
        await expect(answer()).resolves.toEqual([]);
        await db.query(
          "update public.posts set visibility = 'public', status = 'draft' where id = $1",
          [post],
        );
        await expect(answer()).resolves.toEqual([]);
      }));

    it("is refused to anon; since AL-2671 the member read post_comments_for_reader is a definer owned by postgres with an empty search path executable by authenticated only, authz.post_comment_author_names is executable by no API role, and post_comment_authors, which the build before AL-2671 calls, answers no row", () =>
      tx(async () => {
        const anon = await as("anon", {}, commentsForReaderSql(post));
        expect(anon.code).toBe("42501");

        const retired = await as(
          "authenticated",
          {
            sub: "UDON",
            headers: {
              "x-asym-tenant": readText(id.TA),
              "x-asym-assignment": readText(id.mDonA),
            },
          },
          `select * from public.post_comment_authors('${post}')`,
        );

        expect(retired.code, retired.message).toBeNull();
        expect(retired.rows).toEqual([]);

        const { rows } = await db.query(
          `select p.oid::regprocedure::text as fn, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner,
                  array(
                    select case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end
                      from aclexplode(p.proacl) a
                     where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
                     order by 1
                  ) as grantees
             from pg_proc p
            where p.oid in ('public.post_comment_authors(uuid)'::regprocedure,
                            'public.post_comments_for_reader(uuid)'::regprocedure,
                            'authz.post_comment_author_names(uuid)'::regprocedure)
            order by 1`,
        );

        expect(rows).toEqual([
          {
            fn: "authz.post_comment_author_names(uuid)",
            prosecdef: true,
            proconfig: ['search_path=""'],
            owner: "postgres",
            grantees: [],
          },
          {
            fn: "post_comment_authors(uuid)",
            prosecdef: false,
            proconfig: ['search_path=""'],
            owner: "postgres",
            grantees: ["authenticated"],
          },
          {
            fn: "post_comments_for_reader(uuid)",
            prosecdef: true,
            proconfig: ['search_path=""'],
            owner: "postgres",
            grantees: ["authenticated"],
          },
        ]);
      }));
  },
);
