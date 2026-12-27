import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  pgError,
  ADMIN_URL,
  IN_MIGRATE_JOB,
  STAFF_ROLES,
  approveSql,
  asRole,
  counts,
  fixtureIds,
  fixtureSql,
  keepAs,
  lit,
  rejectSql,
  reviewedAsStandardSql,
  submitSql,
  versionOf,
  who,
  withdrawOwnSql,
  withdrawSql,
} from "./harness";
import {
  asCommentAuthors,
  commentsForReaderSql,
} from "../shared/comments-for-reader";

import type { Ids, Who } from "./harness";
import {
  readColumn,
  readInteger,
  readRequiredRow,
  readRowId,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const NO_MINISTRY = "tenant_guard: the caller has no ministry in this tenant";
const CHANGED = "The update changed since it was read";
const OWN_WITHDRAW = "Only a submitted or approved update can be withdrawn";

const BASE_COLUMNS = [
  "comment_count",
  "content",
  "created_at",
  "fires_count",
  "id",
  "image_url",
  "like_count",
  "media",
  "ministry_assignment_id",
  "missionary_id",
  "post_type",
  "prayer_count",
  "status",
  "tenant_id",
  "title",
  "type",
  "updated_at",
  "visibility",
];

const REVIEW_COLUMNS = [
  "author_user_id",
  "content_version",
  "review_reason",
  "review_state",
  "reviewed_at",
  "reviewed_by",
  "reviewed_by_assignment_id",
  "worker_withheld",
];

const SERVICE_UPDATES = [
  "comment_count",
  "content",
  "fires_count",
  "like_count",
  "media",
  "post_type",
  "prayer_count",
  "status",
  "title",
  "updated_at",
  "visibility",
];

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 pull request 1, fix round: what the review's fixes close",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Ids = fixtureIds();
    const queryAs = asRole(db, id);
    const writeAs = keepAs(db, id);

    const missionary = who(id, "UM", "mM", "TA");
    const secondMissionary = who(id, "UM2", "mM2", "TA");
    const unlinked = who(id, "UMN", "mMN", "TA");
    const noWorker = who(id, "UML", "mML", "TA");
    const reviewer = who(id, "UST", "mST", "TA");
    const admin = who(id, "US", "mS", "TA");
    const follower = who(id, "UDA", "mDA", "TA");
    const nonFollower = who(id, "UD2", "mD2", "TA");
    const staffB = who(id, "UBS", "mBS", "TB");

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const read = (caller: Who, sql: string) =>
      queryAs("authenticated", caller, sql);

    const refusedToAnon = async (sql: string) => {
      const r = await queryAs("anon", {}, sql);
      expect(r.code, `${sql}: ${r.message}`).toBe("42501");
      expect(r.message).toMatch(/^permission denied for table /);
    };

    const anonRefused = (post: string) =>
      refusedToAnon(`select id from public.posts where id = ${lit(post)}`);

    const act = (caller: Who, sql: string) =>
      writeAs("authenticated", caller, sql);

    const sees = async (caller: Who, post: string) => {
      const r = await read(
        caller,
        `select id from public.posts where id = ${lit(post)}`,
      );

      expect(r.code, r.message).toBeNull();

      return r.rows.length === 1;
    };

    const submit = async (
      caller: Who,
      title: string,
      options: { visibility?: string; publish?: boolean; post?: string } = {},
    ) => {
      const r = await act(
        caller,
        submitSql(id.TA, options.post ?? null, title, options),
      );

      expect(r.code, r.message).toBeNull();

      return readRowId(r.rows[0]);
    };

    const approve = async (post: string) => {
      const r = await act(
        reviewer,
        approveSql(id.TA, post, readInteger(await versionOf(db, post))),
      );

      expect(r.code, r.message).toBeNull();
    };

    const command = (sql: string) =>
      act(admin, sql).then((r) => expect(r.code, r.message).toBeNull());

    const restrict = (
      party: string,
      level: string,
      alias: string | null,
      doNotPublish: boolean | null,
    ) =>
      command(
        `select public.restrict_worker_publication(${lit(id.TA)}, ${lit(party)}, ${lit(level)}, ${lit(alias)}, ${doNotPublish ?? "null"}, 'Threat reported') as r`,
      );

    const automatic = async () => {
      await command(reviewedAsStandardSql(id.TA, id.pMA));
      await command(
        `select public.set_publication_policy(${lit(id.TA)}, ${lit(id.mA)}, 'update', 'automatic', 'Trusted writer')`,
      );
    };

    const state = async (post: string) =>
      readRequiredRow(
        (
          await db.query<{
            review_state: string;
            reviewed_by: string | null;
            review_reason: string | null;
            author_user_id: string | null;
            title: string | null;
            worker_withheld: boolean;
            ministry_assignment_id: string | null;
          }>(
            "select title, review_state, reviewed_by, review_reason, author_user_id, worker_withheld, ministry_assignment_id from public.posts where id = $1",
            [post],
          )
        ).rows[0],
      );

    const audits = async (post: string) =>
      (
        await db.query<{
          action: string;
          user_id: string | null;
          assignment: string | null;
          reason: string | null;
        }>(
          "select action, user_id, details->>'assignment_id' assignment, details->>'reason' reason from public.audit_logs where tenant_id = $1 and resource_id = $2 order by action",
          [id.TA, post],
        )
      ).rows;

    const inSavepoint = async (body: () => Promise<void>) => {
      await db.query("savepoint s");

      try {
        await body();
      } finally {
        await db.query("rollback to savepoint s");
      }
    };

    it("S1: a missionary whose worker row has no profile, or shares its profile with another worker row, cannot submit (42501, in words their page can show) and nothing is written (D-18, AL-2678 WP5 rest part C: own_ministry now refuses both first, with the hint the routes answer as the workspace's 409) (D-18, AL-2678 WP5-Expand: a worker answers for a login through its account link only while that login is its Party's sole link, so the login with no profile is linked to a Party with no worker row and the shared profile is a second login linked to the missionary's Party)", () =>
      inSavepoint(async () => {
        const before = await counts(db, id.TA);
        const noWorkerParty = randomUUID();
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Login with no worker')",
          [noWorkerParty, id.TA],
        );
        await db.query(
          "delete from public.account_links where tenant_id = $1 and user_id = $2",
          [id.TA, id.UMN],
        );
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
          [id.TA, id.UMN, noWorkerParty],
        );
        const none = await act(unlinked, submitSql(id.TA, null, "No profile"));
        expect(none.code).toBe("42501");
        expect(none.message).toBe(NO_MINISTRY);

        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
          [id.TA, id.UML, id.pM2],
        );

        const shared = await act(
          secondMissionary,
          submitSql(id.TA, null, "Shared profile"),
        );

        expect(shared.code).toBe("42501");
        expect(shared.message).toBe(NO_MINISTRY);
        await expect(counts(db, id.TA)).resolves.toEqual(before);
      }));

    it("S1: a restricted worker's update waits and is withheld under automatic policy, a Release 10 writer naming missionary_id without author_user_id still fills author_user_id through posts_review_on_write, and cross-tenant or bogus worker keys are refused (D-18, AL-2678 worker-keys expand: derivation ended, so ministry_assignment_id is written directly and enforced by posts_assignment_fkey)", () =>
      inSavepoint(async () => {
        await automatic();
        await restrict(id.pM2, "restricted", "Cedar", null);

        const submitted = await submit(
          secondMissionary,
          "Submitted restricted",
        );

        await expect(state(submitted)).resolves.toMatchObject({
          ministry_assignment_id: id.m2,
          review_state: "submitted",
          worker_withheld: true,
          author_user_id: id.UM2,
        });
        await anonRefused(submitted);

        for (const caller of [follower, nonFollower]) {
          await expect(sees(caller, submitted)).resolves.toBe(false);
        }

        const inserted = await db.query(
          "insert into public.posts (tenant_id, missionary_id, ministry_assignment_id, title, content, status, visibility) values ($1, $2, $3, 'Crossed', 'Body', 'published', 'public') returning id",
          [id.TA, id.UM2, id.m2],
        );

        const post = readRowId(inserted.rows[0]);
        await expect(state(post)).resolves.toMatchObject({
          ministry_assignment_id: id.m2,
          review_state: "submitted",
          worker_withheld: true,
          author_user_id: id.UM2,
        });
        await anonRefused(post);

        for (const caller of [follower, nonFollower]) {
          await expect(sees(caller, post)).resolves.toBe(false);
        }

        await db.query("savepoint bad_key");

        const badKey = await db
          .query(
            "insert into public.posts (tenant_id, ministry_assignment_id, title, content, status, visibility) values ($1, $2, 'Foreign key', 'Body', 'published', 'public')",
            [id.TA, id.mB],
          )
          .then(() => null)
          .catch((error: unknown) => pgError(error).code ?? "err");

        await db.query("rollback to savepoint bad_key");
        expect(badKey).toBe("23503");
      }));

    it("S4: an approval or a rejection names the version the reviewer read: after the author's edit it is refused (22023) and the update waits with its new words; the version moves only with the words, and the current one approves", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, "Version one");
        const seen = readInteger(await versionOf(db, post));
        await submit(missionary, "Version two", { post });

        for (const sql of [
          approveSql(id.TA, post, seen),
          rejectSql(id.TA, post, seen, "Too long"),
        ]) {
          const r = await act(reviewer, sql);
          expect(r.code, sql).toBe("22023");
          expect(r.message).toBe(CHANGED);
        }

        await expect(state(post)).resolves.toMatchObject({
          title: "Version two",
          review_state: "submitted",
        });
        expect((await audits(post)).map((a) => a.action)).toEqual([
          "ministry_update.submit",
          "ministry_update.submit",
        ]);
        const current = readInteger(await versionOf(db, post));
        expect(current).toBe(seen + 1);
        await db.query("select public.atomic_like_post($1, $2, $3)", [
          post,
          id.UDA,
          id.TA,
        ]);
        await expect(versionOf(db, post)).resolves.toBe(current);
        const approved = await act(reviewer, approveSql(id.TA, post, current));
        expect(approved.code, approved.message).toBeNull();
        await expect(versionOf(db, post)).resolves.toBe(current);
        await expect(sees(follower, post)).resolves.toBe(true);
        await anonRefused(post);
      }));

    it("S5: the service key writes no review column, author or version (42501); it writes only the columns its writers name, and a content write resubmits", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, "Service key");
        await approve(post);
        const target = `where id = ${lit(post)}`;

        for (const sql of [
          `update public.posts set review_state = 'approved' ${target}`,
          `update public.posts set reviewed_by = null ${target}`,
          `update public.posts set reviewed_by_assignment_id = null ${target}`,
          `update public.posts set reviewed_at = null ${target}`,
          `update public.posts set review_reason = 'x' ${target}`,
          `update public.posts set author_user_id = ${lit(id.UM2)} ${target}`,
          `update public.posts set worker_withheld = true ${target}`,
          `update public.posts set content_version = 9 ${target}`,
          `insert into public.posts (tenant_id, title, content, author_user_id) values (${lit(id.TA)}, 'x', 'x', ${lit(id.UM2)})`,
          `insert into public.posts (tenant_id, title, content, review_state) values (${lit(id.TA)}, 'x', 'x', 'approved')`,
          `insert into public.posts (tenant_id, title, content, worker_withheld) values (${lit(id.TA)}, 'x', 'x', false)`,
        ]) {
          const r = await queryAs("service_role", {}, sql);
          expect(r.code, sql).toBe("42501");
        }

        const privileges = await db.query<{
          attname: string;
          can_update: boolean;
        }>(
          `select attname,
                  has_column_privilege('service_role', 'public.posts', attname, 'UPDATE') as can_update
             from pg_catalog.pg_attribute
            where attrelid = 'public.posts'::regclass and attnum > 0 and not attisdropped
            order by attname`,
        );

        expect(
          privileges.rows.filter((r) => r.can_update).map((r) => r.attname),
        ).toEqual(SERVICE_UPDATES);

        const edit = await writeAs(
          "service_role",
          {},
          `update public.posts set content = 'Edited by the service key', updated_at = now() ${target}`,
        );

        expect(edit.code, edit.message).toBeNull();
        await expect(state(post)).resolves.toMatchObject({
          review_state: "submitted",
        });
        await expect(sees(follower, post)).resolves.toBe(false);
        await anonRefused(post);
      }));

    it("S5: anon reads no posts column since WP7 part 4b, neither a review column nor one that existed before review, so not an approved update's words and counts either (42501 on each)", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, "Public words");
        await approve(post);

        for (const column of [...REVIEW_COLUMNS, ...BASE_COLUMNS]) {
          await refusedToAnon(
            `select ${column} from public.posts where id = ${lit(post)}`,
          );
        }

        await refusedToAnon(
          `select id, content, like_count, prayer_count, fires_count, comment_count from public.posts where id = ${lit(post)}`,
        );

        const readable = await db.query(
          `select attname from pg_catalog.pg_attribute
            where attrelid = 'public.posts'::regclass and attnum > 0 and not attisdropped
              and has_column_privilege('anon', 'public.posts', attname, 'SELECT')
            order by attname`,
        );

        expect(readable.rows.map((r) => readColumn(r, "attname"))).toEqual([]);
      }));

    it("S6: under automatic, an author's edit of an update a reviewer rejected or withdrew, or the author withdrew, waits again instead of being approved; an approved one stays approved", () =>
      inSavepoint(async () => {
        const rejected = await submit(missionary, "Rejected first");

        const reject = await act(
          reviewer,
          rejectSql(
            id.TA,
            rejected,
            readInteger(await versionOf(db, rejected)),
            "Names a village",
          ),
        );

        expect(reject.code, reject.message).toBeNull();
        const pulled = await submit(missionary, "Withdrawn by a reviewer");
        await approve(pulled);

        const pull = await act(
          reviewer,
          withdrawSql(id.TA, pulled, "Names a partner"),
        );

        expect(pull.code, pull.message).toBeNull();
        const own = await submit(missionary, "Withdrawn by its author");
        const ownPull = await act(missionary, withdrawOwnSql(id.TA, own));
        expect(ownPull.code, ownPull.message).toBeNull();

        await automatic();

        for (const post of [rejected, pulled, own]) {
          await submit(missionary, "Edited after", { post });
          expect((await state(post)).review_state, post).toBe("submitted");
          await expect(sees(follower, post)).resolves.toBe(false);
          await anonRefused(post);
        }

        const straight = await submit(missionary, "Approved under automatic");
        expect((await state(straight)).review_state).toBe("approved");
        await submit(missionary, "Edited under automatic", { post: straight });
        expect((await state(straight)).review_state).toBe("approved");
      }));

    const unread = async (post: string) => {
      await anonRefused(post);

      for (const caller of [follower, nonFollower]) {
        await expect(sees(caller, post)).resolves.toBe(false);
      }
    };

    it("G1: under automatic, an update a reviewer rejected stays waiting through its author's second edit, and no one but its author and a reviewer reads it", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, "Rejected, then edited twice");

        const reject = await act(
          reviewer,
          rejectSql(
            id.TA,
            post,
            readInteger(await versionOf(db, post)),
            "Names a village",
          ),
        );

        expect(reject.code, reject.message).toBeNull();
        await automatic();
        await submit(missionary, "First edit", { post });
        expect((await state(post)).review_state).toBe("submitted");
        await submit(missionary, "Second edit", { post });
        expect((await state(post)).review_state).toBe("submitted");
        await unread(post);
      }));

    it("G1: under automatic, an update a reviewer withdrew stays waiting through its author's second edit, and no one but its author and a reviewer reads it", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, "Withdrawn, then edited twice");
        await approve(post);

        const pull = await act(
          reviewer,
          withdrawSql(id.TA, post, "Names a partner"),
        );

        expect(pull.code, pull.message).toBeNull();
        await automatic();
        await submit(missionary, "First edit", { post });
        await submit(missionary, "Second edit", { post });
        expect((await state(post)).review_state).toBe("submitted");
        await unread(post);
      }));

    it("G1: an update submitted under review is still waiting after the policy turns automatic and its author edits it", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, "Waiting under review");
        expect((await state(post)).review_state).toBe("submitted");
        await automatic();
        await submit(missionary, "Edited under automatic", { post });
        expect((await state(post)).review_state).toBe("submitted");
        await unread(post);
      }));

    it("G1 guard: under automatic, an update a reviewer approved stays approved through its author's edit", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, "Approved by a reviewer");
        await approve(post);
        await automatic();
        await submit(missionary, "Edited under automatic", { post });
        await expect(state(post)).resolves.toMatchObject({
          review_state: "approved",
          review_reason: "automatic",
        });
        await expect(sees(follower, post)).resolves.toBe(true);
        await anonRefused(post);
      }));

    it("G1 guard: under automatic, a new update is approved", () =>
      inSavepoint(async () => {
        await automatic();
        const post = await submit(missionary, "New under automatic");
        await expect(state(post)).resolves.toMatchObject({
          review_state: "approved",
          review_reason: "automatic",
        });
        await expect(sees(follower, post)).resolves.toBe(true);
        await anonRefused(post);
      }));

    it.each(["assignment only", "login and assignment"])(
      "S6: moving an approved post to a restricted worker by %s preserves the writer and version and withholds the post (D-18, AL-2678 worker-keys expand: derivation ended, so moving a post moves ministry_assignment_id)",
      (move) =>
        inSavepoint(async () => {
          const post = await submit(missionary, "Moves to another worker");
          await approve(post);
          const version = readInteger(await versionOf(db, post));
          await expect(sees(follower, post)).resolves.toBe(true);
          await restrict(id.pM2, "restricted", "Cedar", null);

          await (move === "assignment only"
            ? db.query(
                "update public.posts set ministry_assignment_id = $1 where id = $2",
                [id.m2, post],
              )
            : db.query(
                "update public.posts set missionary_id = $1, ministry_assignment_id = $3 where id = $2",
                [id.UM2, post, id.m2],
              ));

          await expect(state(post)).resolves.toMatchObject({
            author_user_id: id.UM,
            ministry_assignment_id: id.m2,
            review_state: "approved",
            worker_withheld: true,
          });
          await expect(versionOf(db, post)).resolves.toBe(version);
          await expect(sees(follower, post)).resolves.toBe(false);
          await anonRefused(post);
        }),
    );

    const commentAuthors = async (caller: Who, post: string) =>
      await asCommentAuthors(
        db,
        await read(caller, commentsForReaderSql(post)),
      );

    it("S7: the member comment read (post_comments_for_reader since AL-2671) answers nothing for a waiting update or a withheld one", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, "Commented");
        await approve(post);
        const waiting = await submit(missionary, "Commented while waiting");

        for (const target of [post, waiting]) {
          await db.query(
            "select public.atomic_add_post_comment($1, $2, $3, 'Praying')",
            [target, id.UDA, id.TA],
          );
        }

        expect((await commentAuthors(nonFollower, post)).rows).toHaveLength(1);
        const forWaiting = await commentAuthors(nonFollower, waiting);
        expect(forWaiting.code, forWaiting.message).toBeNull();
        expect(forWaiting.rows).toEqual([]);
        await restrict(id.pMA, "restricted", "Cedar", null);
        const forWithheld = await commentAuthors(nonFollower, post);
        expect(forWithheld.code, forWithheld.message).toBeNull();
        expect(forWithheld.rows).toEqual([]);
      }));

    it("S7: the member comment read (post_comments_for_reader since AL-2671) names a do-not-publish commenter by no name and no photo", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, "Commented by a worker");
        await approve(post);
        await db.query(
          "update public.profiles set avatar_url = 'https://example.test/w.png' where id = $1",
          [id.UM2],
        );
        await db.query(
          "select public.atomic_add_post_comment($1, $2, $3, 'From the field')",
          [post, id.UM2, id.TA],
        );
        await restrict(id.pM2, "standard", null, true);
        const r = await commentAuthors(nonFollower, post);
        expect(r.code, r.message).toBeNull();
        expect(r.rows).toEqual([
          { user_id: id.UM2, display_name: null, avatar_url: null },
        ]);
      }));

    it("S7: the member comment read (post_comments_for_reader since AL-2671) answers nothing to a caller of another organization", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, "Commented in A");
        await approve(post);
        await db.query(
          "select public.atomic_add_post_comment($1, $2, $3, 'Praying')",
          [post, id.UDA, id.TA],
        );
        const r = await commentAuthors(staffB, post);
        expect(r.code, r.message).toBeNull();
        expect(r.rows).toEqual([]);
      }));

    it("C2: the author cannot withdraw an update a reviewer rejected or withdrew, or one already withdrawn (22023): the decision and its reason stand and no withdrawal is written", () =>
      inSavepoint(async () => {
        const rejected = await submit(missionary, "Rejected");

        const reject = await act(
          reviewer,
          rejectSql(
            id.TA,
            rejected,
            readInteger(await versionOf(db, rejected)),
            "Names a village",
          ),
        );

        expect(reject.code, reject.message).toBeNull();
        const pulled = await submit(missionary, "Pulled");
        await approve(pulled);

        const pull = await act(
          reviewer,
          withdrawSql(id.TA, pulled, "Names a partner"),
        );

        expect(pull.code, pull.message).toBeNull();
        const own = await submit(missionary, "Own");
        expect(
          (await act(missionary, withdrawOwnSql(id.TA, own))).code,
        ).toBeNull();

        for (const [post, by, reason] of [
          [rejected, id.UST, "Names a village"],
          [pulled, id.UST, "Names a partner"],
          [own, id.UM, null],
        ] as const) {
          const r = await act(missionary, withdrawOwnSql(id.TA, post));
          expect(r.code, post).toBe("22023");
          expect(r.message).toBe(OWN_WITHDRAW);
          await expect(state(post)).resolves.toMatchObject({
            reviewed_by: by,
            review_reason: reason,
          });
        }

        const withdrawals = await db.query(
          "select count(*)::int n from public.audit_logs where tenant_id = $1 and action = 'ministry_update.withdraw_own'",
          [id.TA],
        );

        expect(readInteger(readColumn(withdrawals.rows[0], "n"))).toBe(1);
      }));

    it("C4: a donor's follow reads only a partners-only update, never another visibility; a reviewer reads a hidden or flagged update and nobody else does", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, "Becomes staff only");
        await approve(post);
        await db.query(
          "update public.posts set visibility = 'staff_only' where id = $1",
          [post],
        );
        await approve(post);
        await expect(sees(follower, post)).resolves.toBe(false);
        await expect(sees(nonFollower, post)).resolves.toBe(false);
        await expect(sees(reviewer, post)).resolves.toBe(true);

        for (const status of ["hidden", "flagged"]) {
          const moderated = await submit(missionary, `Becomes ${status}`);
          await approve(moderated);
          await db.query("update public.posts set status = $1 where id = $2", [
            status,
            moderated,
          ]);
          await expect(sees(reviewer, moderated), status).resolves.toBe(true);
          await anonRefused(moderated);

          for (const caller of [follower, nonFollower]) {
            await expect(sees(caller, moderated), status).resolves.toBe(false);
          }
        }
      }));

    it("T5 reads.9: a high-risk worker's approved update leaves every feed but the author's and a reviewer's", () =>
      inSavepoint(async () => {
        const post = await submit(secondMissionary, "High risk field");
        await approve(post);
        await restrict(id.pM2, "high_risk", "Oak", null);
        await anonRefused(post);

        for (const caller of [follower, nonFollower, missionary]) {
          await expect(sees(caller, post)).resolves.toBe(false);
        }

        await expect(sees(secondMissionary, post)).resolves.toBe(true);
        await expect(sees(reviewer, post)).resolves.toBe(true);
      }));

    it("T5 partners.4: a follower of M does not read M2's partners-only update", () =>
      inSavepoint(async () => {
        const post = await submit(secondMissionary, "For M2's partners", {
          visibility: "partners_only",
        });

        await approve(post);
        await expect(sees(follower, post)).resolves.toBe(false);
        await expect(sees(nonFollower, post)).resolves.toBe(false);
        await expect(sees(reviewer, post)).resolves.toBe(true);
      }));

    it("T5 reads.21: the author's withdrawal and a reviewer's rejection each write exactly their audit rows, with person, assignment and reason", () =>
      inSavepoint(async () => {
        const own = await submit(missionary, "Withdrawn");
        await approve(own);
        expect(
          (await act(missionary, withdrawOwnSql(id.TA, own))).code,
        ).toBeNull();
        await expect(audits(own)).resolves.toEqual([
          {
            action: "ministry_update.approved",
            user_id: id.UST,
            assignment: id.mST,
            reason: null,
          },
          {
            action: "ministry_update.submit",
            user_id: id.UM,
            assignment: id.mM,
            reason: null,
          },
          {
            action: "ministry_update.withdraw_own",
            user_id: id.UM,
            assignment: id.mM,
            reason: null,
          },
        ]);
        const rejected = await submit(missionary, "Rejected");

        const r = await act(
          reviewer,
          rejectSql(
            id.TA,
            rejected,
            readInteger(await versionOf(db, rejected)),
            "Too long",
          ),
        );

        expect(r.code, r.message).toBeNull();
        await expect(audits(rejected)).resolves.toEqual([
          {
            action: "ministry_update.rejected",
            user_id: id.UST,
            assignment: id.mST,
            reason: "Too long",
          },
          {
            action: "ministry_update.submit",
            user_id: id.UM,
            assignment: id.mM,
            reason: null,
          },
        ]);
      }));

    it("T5 lane.21: a live missionary whose sign-in is linked to no worker cannot submit, edit or withdraw (42501) and nothing is written", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, "Someone else's");
        const before = await counts(db, id.TA);

        for (const sql of [
          submitSql(id.TA, null, "No worker"),
          submitSql(id.TA, post, "No worker"),
          withdrawOwnSql(id.TA, post),
        ]) {
          const r = await act(noWorker, sql);
          expect(r.code, sql).toBe("42501");
          expect(r.message).toBe(NO_MINISTRY);
        }

        await expect(counts(db, id.TA)).resolves.toEqual(before);
      }));

    it("T5 reads.31: every staff sub-role holds updates.review and a staff assignment needs a sub-role, so no staff caller reaches the policy's staff branch without the reviewer's", async () => {
      const roles = await db.query(
        "select unnest(enum_range(null::authz.staff_role))::text as role order by 1",
      );

      expect(roles.rows.map((r) => readColumn(r, "role"))).toEqual(
        [...STAFF_ROLES].sort(),
      );

      for (const role of STAFF_ROLES) {
        const held = await db.query(
          "select 'updates.review' = any(authz.assignment_capabilities($1)) as holds",
          [id[`m_${role}`]],
        );

        expect(readColumn(held.rows[0], "holds"), role).toBe(true);
      }

      await db.query("savepoint no_role");

      const bare = await db
        .query(
          "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active) values ($1, $2, $3, 'staff', null, true)",
          [randomUUID(), id.UD2, id.TA],
        )
        .then(() => "inserted")
        .catch((error: unknown) => pgError(error).code);

      await db.query("rollback to savepoint no_role");
      expect(bare).toBe("23514");
    });
  },
);
