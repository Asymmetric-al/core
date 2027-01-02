import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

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

import { lowerProtectionSql } from "../shared/lower-protection";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  approveSql,
  asRole,
  fixtureIds,
  fixtureSql,
  keepAs,
  lit,
  migration,
  submitSql,
  versionOf,
  who,
} from "./harness";

import type { Who } from "./harness";
import { checkSql } from "../issue-2678/harness";
import {
  readBoolean,
  readColumn,
  readRequiredRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

type Safety = {
  level: string;
  source: string;
  doNotPublish: boolean;
};

const REVIEWED_STANDARD: Safety = {
  level: "standard",
  source: "manual",
  doNotPublish: false,
};

const NOT_YET_REVIEWED: Safety = {
  level: "standard",
  source: "unreviewed_default",
  doNotPublish: false,
};

const SENSITIVE: Safety = {
  level: "sensitive",
  source: "manual",
  doNotPublish: false,
};

const WAITS: [string, Safety][] = [
  ["a standard level nobody has reviewed", NOT_YET_REVIEWED],
  [
    "a standard level taken from the country",
    { level: "standard", source: "country_default", doNotPublish: false },
  ],
  ["sensitive", SENSITIVE],
  [
    "a sensitive level nobody has reviewed",
    { level: "sensitive", source: "unreviewed_default", doNotPublish: false },
  ],
];

const WITHHELD: [string, Safety][] = [
  [
    "restricted",
    { level: "restricted", source: "manual", doNotPublish: false },
  ],
  ["high risk", { level: "high_risk", source: "manual", doNotPublish: false }],
  [
    "do not publish",
    { level: "standard", source: "manual", doNotPublish: true },
  ],
];

const RULE = "private.worker_may_publish_without_review";

describe.skipIf(!ADMIN_URL)(
  "AL-2911: only a worker staff have reviewed as standard publishes without staff review",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
    const author = who(id, "UM", "mM", "TA");
    const reviewer = who(id, "UST", "mST", "TA");
    const admin = who(id, "US", "mS", "TA");
    const follower = who(id, "UDA", "mDA", "TA");
    const readAs = asRole(db, id);
    const writeAs = keepAs(db, id);

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
    });

    beforeEach(async () => {
      await db.query("savepoint each_case");
    });

    afterEach(async () => {
      await db.query("rollback to savepoint each_case");
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const act = async (caller: Who, sql: string) => {
      const answer = await writeAs("authenticated", caller, sql);
      expect(answer.code, answer.message).toBeNull();

      return answer.rows;
    };

    const hold = async (safety: Safety) => {
      await db.query(
        "update public.parties set security_level = $2, security_level_source = $3, do_not_publish = $4, public_alias = 'Cedar' where id = $1",
        [id.pMA, safety.level, safety.source, safety.doNotPublish],
      );
    };

    const automatic = async (path: "update" | "profile") => {
      await act(
        admin,
        `select public.set_publication_policy(${lit(id.TA)}, ${lit(id.mA)}, ${lit(path)}, 'automatic', 'Trusted writer')`,
      );
    };

    const restrict = (level: string, doNotPublish = false) =>
      act(
        admin,
        `select public.restrict_worker_publication(${lit(id.TA)}, ${lit(id.pMA)}, ${lit(level)}, 'Cedar', ${doNotPublish ? "true" : "null"}, 'Safety review')`,
      );

    const lift = (level: string | null, clearDoNotPublish = false) =>
      act(
        admin,
        level === null
          ? `select public.lift_worker_restriction(${lit(id.TA)}, ${lit(id.pMA)}, null, ${clearDoNotPublish ? "true" : "false"}, 'Returned home')`
          : lowerProtectionSql(id.pMA, level, clearDoNotPublish),
      );

    const approve = async (post: string) => {
      const version = (await versionOf(db, post)) ?? 1;
      await act(reviewer, approveSql(id.TA, post, version));
    };

    const submit = async (title: string, post: string | null = null) =>
      readRowId((await act(author, submitSql(id.TA, post, title)))[0]);

    const save = async (title: string, post: string | null = null) =>
      readText(
        readColumn(
          (
            await act(
              author,
              `select public.save_ministry_update(${lit(id.TA)}, ${post ? `${lit(post)}::uuid` : "null::uuid"}, ${lit(title)}, ${lit(`${title} body`)}, '[]'::jsonb, 'public', null, true, null, false) as saved`,
            )
          )[0],
          "saved",
          "id",
        ),
      );

    const update = async (post: string) =>
      readRequiredRow(
        (
          await db.query<{
            review_state: string;
            review_reason: string | null;
            worker_withheld: boolean;
          }>(
            "select review_state, review_reason, worker_withheld from public.posts where id = $1",
            [post],
          )
        ).rows[0],
      );

    const followerSees = async (post: string) => {
      const answer = await readAs(
        "authenticated",
        follower,
        `select title from public.posts where id = ${lit(post)}`,
      );

      expect(answer.code, answer.message).toBeNull();

      return answer.rows.map((row) => readText(readColumn(row, "title")));
    };

    const profileSql = (story: string) =>
      `select public.submit_profile_revision(${lit(id.TA)}, ${lit(story)}, 'Serving locally', 'Field name', null) as id`;

    const submitProfile = async (story: string) =>
      readRowId((await act(author, profileSql(story)))[0]);

    const profileState = async (revision: string) =>
      readText(
        readColumn(
          (
            await db.query(
              "select review_state from public.ministry_profile_revisions where id = $1",
              [revision],
            )
          ).rows[0],
          "review_state",
        ),
      );

    const publicStory = async () =>
      (
        await db.query(
          "select story from public.ministry_profile_revisions where ministry_assignment_id = $1 and review_state = 'approved'",
          [id.mA],
        )
      ).rows.map((row) => readText(readColumn(row, "story")));

    describe("ministry updates under an automatic policy", () => {
      it.each([
        ["submit_ministry_update", submit],
        ["save_ministry_update", save],
      ])(
        "%s publishes at once for a worker reviewed as standard",
        async (_command, write) => {
          await hold(REVIEWED_STANDARD);
          await automatic("update");
          const post = await write("Straight out");

          await expect(update(post)).resolves.toEqual({
            review_state: "approved",
            review_reason: "automatic",
            worker_withheld: false,
          });
          await expect(followerSees(post)).resolves.toEqual(["Straight out"]);
        },
      );

      it.each(WAITS)("wait for staff: %s", async (_name, safety) => {
        await hold(safety);
        await automatic("update");

        for (const write of [submit, save]) {
          const post = await write("Waits");

          await expect(update(post)).resolves.toEqual({
            review_state: "submitted",
            review_reason: null,
            worker_withheld: false,
          });
          await expect(followerSees(post)).resolves.toEqual([]);
          await approve(post);
          await expect(followerSees(post)).resolves.toEqual(["Waits"]);
        }
      });

      it.each(WITHHELD)(
        "wait for staff and stay withheld: %s",
        async (_name, safety) => {
          await hold(safety);
          await automatic("update");

          for (const write of [submit, save]) {
            const post = await write("Withheld");

            await expect(update(post)).resolves.toEqual({
              review_state: "submitted",
              review_reason: null,
              worker_withheld: true,
            });
            await expect(followerSees(post)).resolves.toEqual([]);
          }
        },
      );

      it.each(WAITS)(
        "leave a public update as it is when its worker becomes %s, and hold its next edit",
        async (_name, safety) => {
          await hold(REVIEWED_STANDARD);
          await automatic("update");
          const post = await submit("Already public");
          await hold(safety);

          await expect(update(post)).resolves.toMatchObject({
            review_state: "approved",
            review_reason: "automatic",
          });
          await expect(followerSees(post)).resolves.toEqual(["Already public"]);

          await submit("Edited later", post);
          await expect(update(post)).resolves.toMatchObject({
            review_state: "submitted",
            review_reason: null,
          });
          await expect(followerSees(post)).resolves.toEqual([]);
        },
      );
    });

    describe("updates of a worker whose restriction staff lift", () => {
      it.each([
        [
          "a restriction lifted to sensitive",
          () => restrict("restricted"),
          () => lift("sensitive"),
        ],
        [
          "do not publish cleared while the level is sensitive",
          () => restrict("sensitive", true),
          () => lift(null, true),
        ],
      ])(
        "wait for staff when nobody has read them: %s",
        async (_name, withhold, release) => {
          await hold(REVIEWED_STANDARD);
          await automatic("update");
          const post = await submit("Nobody has read this");
          const version = await versionOf(db, post);
          await withhold();

          await expect(update(post)).resolves.toEqual({
            review_state: "approved",
            review_reason: "automatic",
            worker_withheld: true,
          });
          await release();

          await expect(update(post)).resolves.toEqual({
            review_state: "submitted",
            review_reason: null,
            worker_withheld: false,
          });
          await expect(followerSees(post)).resolves.toEqual([]);

          await expect(versionOf(db, post)).resolves.toBe(version);
          await approve(post);
          await expect(followerSees(post)).resolves.toEqual([
            "Nobody has read this",
          ]);
        },
      );

      it("return when staff lift the worker to standard, whether staff or the policy approved them", async () => {
        await hold(REVIEWED_STANDARD);
        const read = await submit("Read by staff");
        await approve(read);
        await automatic("update");
        const unread = await submit("Published by the policy");
        await restrict("restricted");
        await expect(followerSees(read)).resolves.toEqual([]);
        await expect(followerSees(unread)).resolves.toEqual([]);
        await lift("standard");

        await expect(followerSees(read)).resolves.toEqual(["Read by staff"]);
        await expect(followerSees(unread)).resolves.toEqual([
          "Published by the policy",
        ]);
        await expect(update(unread)).resolves.toEqual({
          review_state: "approved",
          review_reason: "automatic",
          worker_withheld: false,
        });
      });

      it("return when staff lift the worker to sensitive if staff had approved them", async () => {
        await hold(REVIEWED_STANDARD);
        const read = await submit("Read by staff");
        await approve(read);
        await automatic("update");
        await restrict("restricted");
        await expect(followerSees(read)).resolves.toEqual([]);
        await lift("sensitive");

        await expect(update(read)).resolves.toEqual({
          review_state: "approved",
          review_reason: null,
          worker_withheld: false,
        });
        await expect(followerSees(read)).resolves.toEqual(["Read by staff"]);
      });
    });

    describe("profile revisions under an automatic policy", () => {
      it("publish at once for a worker reviewed as standard", async () => {
        await hold(REVIEWED_STANDARD);
        await automatic("profile");
        const revision = await submitProfile("Straight out");

        await expect(profileState(revision)).resolves.toBe("approved");
        await expect(publicStory()).resolves.toEqual(["Straight out"]);
      });

      it.each(WAITS)(
        "wait for staff and leave the public profile as it is: %s",
        async (_name, safety) => {
          await hold(REVIEWED_STANDARD);
          await automatic("profile");
          await submitProfile("Already public");
          await hold(safety);

          await expect(publicStory()).resolves.toEqual(["Already public"]);
          const revision = await submitProfile("Waits");
          await expect(profileState(revision)).resolves.toBe("submitted");
          await expect(publicStory()).resolves.toEqual(["Already public"]);

          await act(
            reviewer,
            `select public.review_profile_revision(${lit(id.TA)}, ${lit(revision)}, 'approve', null)`,
          );
          await expect(publicStory()).resolves.toEqual(["Waits"]);
        },
      );

      it.each(WITHHELD)("are refused: %s", async (_name, safety) => {
        await hold(safety);
        await automatic("profile");

        const answer = await writeAs(
          "authenticated",
          author,
          profileSql("Refused"),
        );

        expect(answer.code).toBe("42501");
        expect(answer.message).toBe("This public profile is restricted");
        await expect(publicStory()).resolves.toEqual([]);
      });

      it("record in the audit log that a held revision did not publish itself", async () => {
        await hold(SENSITIVE);
        await automatic("profile");
        const revision = await submitProfile("Waits");

        const audit = await db.query(
          "select details->'automatic' as automatic from public.audit_logs where tenant_id = $1 and action = 'profile.submit' and resource_id = $2",
          [id.TA, revision],
        );

        expect(
          readRows(audit.rows).map((row) =>
            readBoolean(readColumn(row, "automatic")),
          ),
        ).toEqual([false]);
      });
    });

    describe("a level that cannot be read", () => {
      it("sends an update to review and publishes no profile when the level is not one of the known four", async () => {
        await db.query(
          "alter table public.parties drop constraint parties_security_level_check",
        );
        await hold({ level: "unknown", source: "manual", doNotPublish: false });
        await automatic("update");
        await automatic("profile");
        const post = await submit("Unknown level");

        await expect(update(post)).resolves.toMatchObject({
          review_state: "submitted",
        });
        expect(
          (await writeAs("authenticated", author, profileSql("Unknown level")))
            .code,
        ).toBe("42501");
        await expect(publicStory()).resolves.toEqual([]);
      });

      it("sends an update to review when the worker's Party is missing", async () => {
        await hold(REVIEWED_STANDARD);
        await automatic("update");
        await db.query("set local session_replication_role = replica");
        await db.query(
          "update public.missionaries set party_id = $2 where id = $1",
          [id.mA, randomUUID()],
        );
        await db.query("set local session_replication_role = origin");

        const inserted = await db.query(
          `insert into public.posts (tenant_id, missionary_id, ministry_assignment_id, title, content, status, visibility)
             values ($1, $2, $3, 'No Party', 'Body', 'published', 'public') returning id`,
          [id.TA, id.UM, id.mA],
        );

        await expect(
          update(readRowId(inserted.rows[0])),
        ).resolves.toMatchObject({ review_state: "submitted" });
      });

      it("answers false for a worker who does not exist or belongs to another organization", async () => {
        await db.query(
          "update public.parties set security_level_source = 'manual' where id = $1",
          [id.pMB],
        );

        const answer = await db.query(
          `select ${RULE}($1, $2) as missing, ${RULE}($1, $3) as elsewhere, ${RULE}($4, $3) as own`,
          [id.TA, randomUUID(), id.mB, id.TB],
        );

        expect(readRows(answer.rows)).toEqual([
          { missing: false, elsewhere: false, own: true },
        ]);
      });
    });

    describe("setting the policy", () => {
      it.each([...WAITS, ...WITHHELD])(
        "keeps the choice of automatic for a worker who is %s, and the hold still applies",
        async (_name, safety) => {
          await hold(safety);
          await automatic("update");

          const stored = await db.query(
            "select mode from public.publication_policies where ministry_assignment_id = $1 and path = 'update'",
            [id.mA],
          );

          expect(readRows(stored.rows)).toEqual([{ mode: "automatic" }]);
          await expect(
            update(await submit("Still held")),
          ).resolves.toMatchObject({ review_state: "submitted" });
        },
      );

      it("applies the stored choice to the next submission once staff review the worker as standard, and releases nothing that was waiting", async () => {
        await automatic("update");
        await automatic("profile");
        const waitingUpdate = await submit("Written before the review");
        const waitingProfile = await submitProfile("Written before the review");

        await act(
          admin,
          `select public.confirm_worker_security_level(${lit(id.TA)}, ${lit(id.pMA)}, 'standard', 'unreviewed_default', 'Reviewed with the field director')`,
        );

        await expect(update(waitingUpdate)).resolves.toMatchObject({
          review_state: "submitted",
        });
        await expect(profileState(waitingProfile)).resolves.toBe("submitted");
        await expect(followerSees(waitingUpdate)).resolves.toEqual([]);

        await expect(
          update(await submit("Written after the review")),
        ).resolves.toMatchObject({ review_state: "approved" });
        await expect(
          profileState(await submitProfile("Written after the review")),
        ).resolves.toBe("approved");
      });
    });

    it("is one rule: the update path and the profile path both call it, no request role can, and nothing else does", async () => {
      const callers = await db.query(
        `select namespace.nspname || '.' || procedure.proname as name
           from pg_catalog.pg_proc as procedure
           join pg_catalog.pg_namespace as namespace on namespace.oid = procedure.pronamespace
          where pg_catalog.strpos(procedure.prosrc, $1) > 0
          order by 1`,
        [`${RULE}(`],
      );

      expect(
        readRows(callers.rows).map((row) => readText(readColumn(row, "name"))),
      ).toEqual([
        "private.posts_review_on_write",
        "tenant_guard.submit_profile_revision",
      ]);

      const grants = await db.query(
        `select role.name,
                pg_catalog.has_function_privilege(role.name, $1, 'execute') as allowed
           from pg_catalog.unnest(array['anon', 'authenticated', 'service_role', 'tenant_guard']) as role (name)
          order by 1`,
        [`${RULE}(uuid,uuid)`],
      );

      expect(readRows(grants.rows)).toEqual([
        { name: "anon", allowed: false },
        { name: "authenticated", allowed: false },
        { name: "service_role", allowed: false },
        { name: "tenant_guard", allowed: true },
      ]);
    });

    it("rolls back to the earlier text of both functions and applies again", async () => {
      const file = migration("_al2911_worker_safety_hold");

      const body = (path: string) =>
        readFileSync(path, "utf-8").replaceAll(/^(?:BEGIN|COMMIT);$/gm, "");

      const committed = async () =>
        readBoolean(
          readColumn((await db.query(checkSql(file))).rows[0], "committed"),
        );

      const replaced = async () =>
        readRows(
          (
            await db.query(
              `select pg_catalog.strpos(prosrc, $1) > 0 as asks, proowner::regrole::text as owner, proacl::text as grants
                 from pg_catalog.pg_proc
                where oid in ('private.posts_review_on_write()'::regprocedure, 'tenant_guard.submit_profile_revision(uuid,text,text,text,uuid)'::regprocedure)
                order by proname`,
              [`${RULE}(`],
            )
          ).rows,
        );

      const applied = await replaced();
      await expect(committed()).resolves.toBe(true);
      await hold(SENSITIVE);
      await automatic("update");

      await db.query(
        body(
          file.replace("supabase/migrations/", "supabase/migrations/rollback_"),
        ),
      );
      await expect(committed()).resolves.toBe(false);
      await expect(replaced()).resolves.toEqual(
        applied.map((row) => ({ ...row, asks: false })),
      );
      await expect(
        update(await submit("Under the earlier text")),
      ).resolves.toMatchObject({ review_state: "approved" });

      await db.query(body(file));
      await expect(committed()).resolves.toBe(true);
      await expect(replaced()).resolves.toEqual(applied);
      await expect(
        update(await submit("Under the rule again")),
      ).resolves.toMatchObject({ review_state: "submitted" });
    });
  },
);
