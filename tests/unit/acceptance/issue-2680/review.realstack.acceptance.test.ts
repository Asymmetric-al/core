import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { lowerProtectionSql } from "../shared/lower-protection";
import {
  pgError,
  ADMIN_URL,
  IN_MIGRATE_JOB,
  STAFF_ROLES,
  asRole,
  counts,
  fixtureIds,
  fixtureSql,
  keepAs,
  approveSql,
  lit,
  migration,
  preflight,
  rejectSql,
  reviewedAsStandardSql,
  submitSql,
  versionOf,
  who,
  withdrawSql,
} from "./harness";

import type { Ids, Who } from "./harness";
import {
  readColumn,
  readInteger,
  readRequiredRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const NOT_OWN = "tenant_guard: the update is not the caller's own";

const OWN_APPROVAL =
  "tenant_guard: an update is approved by a person other than its author";

const NO_AUTHORITY =
  "tenant_guard: the caller does not hold the authority this command requires";

const REASON = "A reason is required";

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 pull request 1: missionary updates under review (invariants 1-3, 5, 9 and 10)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Ids = fixtureIds();
    const queryAs = asRole(db, id);
    const writeAs = keepAs(db, id);

    const missionary = who(id, "UM", "mM", "TA");
    const missionaryAsReviewer = who(id, "UM", "mMS", "TA");
    const missionaryInB = who(id, "UM", "mMB", "TB");
    const secondMissionary = who(id, "UM2", "mM2", "TA");
    const reviewer = who(id, "UST", "mST", "TA");
    const admin = who(id, "US", "mS", "TA");
    const follower = who(id, "UDA", "mDA", "TA");
    const followerInB = who(id, "UDA", "mDAB", "TB");
    const nonFollower = who(id, "UD2", "mD2", "TA");
    const staffB = who(id, "UBS", "mBS", "TB");

    const staffBnamingA: Who = {
      sub: "UBS",
      headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mBS },
    };

    const missionaryOfB = who(id, "UMBO", "mMBO", "TB");

    const missionaryOfBnamingA: Who = {
      sub: "UMBO",
      headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mMBO },
    };

    const revokedAsMissionary = who(id, "UMR", "mMR", "TA");
    const revokedAsDonor = who(id, "UMR", "mMRD", "TA");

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
      tenant: string,
      title: string,
      options: { visibility?: string; publish?: boolean; post?: string } = {},
    ) => {
      const r = await act(
        caller,
        submitSql(tenant, options.post ?? null, title, options),
      );

      expect(r.code, r.message).toBeNull();

      return readRowId(r.rows[0]);
    };

    const decide = async (
      caller: Who,
      command: "approve" | "reject" | "withdraw",
      post: string,
      reason?: string | null,
      tenant = id.TA,
    ) => {
      const version = (await versionOf(db, post)) ?? 1;

      if (command === "approve") {
        return await act(caller, approveSql(tenant, post, version));
      }

      return await act(
        caller,
        command === "reject"
          ? rejectSql(tenant, post, version, reason ?? null)
          : withdrawSql(tenant, post, reason ?? null),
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
            reviewed_by_assignment_id: string | null;
          }>(
            "select review_state, reviewed_by, reviewed_by_assignment_id, review_reason, author_user_id from public.posts where id = $1",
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

    it("each own-ministry command refuses (42501) staff of every sub-role, the administrator, a donor, a missionary of B naming A, a revoked missionary, anon, service_role and a target outside the caller's own ministry, and writes nothing", () =>
      inSavepoint(async () => {
        const own = await submit(missionary, id.TA, "Own update");
        const before = await counts(db, id.TA);

        const commands = [
          submitSql(id.TA, null, "Intruder"),
          submitSql(id.TA, own, "Intruder"),
          `select public.withdraw_own_ministry_update(${lit(id.TA)}, ${lit(own)})`,
        ];

        const callers: [string, Who][] = [
          ...STAFF_ROLES.map(
            (r) =>
              [`staff ${r}`, who(id, `U_${r}`, `m_${r}`, "TA")] satisfies [
                string,
                Who,
              ],
          ),
          ["the administrator", admin],
          ["the missionary's own staff assignment", missionaryAsReviewer],
          ["a donor of A", follower],
          ["a missionary of B naming A", missionaryOfBnamingA],
          ["a missionary of B under B's header", missionaryOfB],
          ["the missionary under their B assignment", missionaryInB],
          ["a revoked missionary", revokedAsMissionary],
          ["a revoked missionary as a donor", revokedAsDonor],
        ];

        const openingPasses = new Set<Who>([
          ...callers.slice(0, STAFF_ROLES.length).map(([, caller]) => caller),
          admin,
          missionaryAsReviewer,
          follower,
          revokedAsDonor,
        ]);

        for (const [label, caller] of callers) {
          for (const sql of commands) {
            const r = await act(caller, sql);

            const expected = openingPasses.has(caller)
              ? { code: "42501", message: NO_AUTHORITY }
              : { code: "42501" };

            expect(r, `${label}: ${sql}: ${r.message}`).toMatchObject(expected);
          }
        }

        for (const role of ["anon", "service_role"]) {
          for (const sql of commands) {
            const r = await queryAs(role, {}, sql);
            expect(r.code, `${role}: ${sql}`).toBe("42501");
            expect(r.message).toMatch(/^permission denied for function /);
          }
        }

        for (const sql of commands.slice(1)) {
          const r = await act(secondMissionary, sql);
          expect(r.code, sql).toBe("42501");
          expect(r.message).toBe(NOT_OWN);
        }

        await expect(counts(db, id.TA)).resolves.toEqual(before);
      }));

    it("A's missionary submits: the update is absent from a follower's feed and to another missionary, present to its author and a reviewer; once A's reviewer approves it, present to them next request; anon is refused it before and after (42501, WP7 part 4b); each command writes one audit row naming the person and the assignment", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, id.TA, "First letter");
        await expect(state(post)).resolves.toMatchObject({
          review_state: "submitted",
          author_user_id: id.UM,
        });
        await anonRefused(post);

        for (const caller of [follower, nonFollower, secondMissionary]) {
          await expect(sees(caller, post)).resolves.toBe(false);
        }

        await expect(sees(missionary, post)).resolves.toBe(true);
        await expect(sees(reviewer, post)).resolves.toBe(true);
        await expect(sees(revokedAsDonor, post)).resolves.toBe(false);

        const approved = await decide(reviewer, "approve", post);
        expect(approved.code, approved.message).toBeNull();
        await expect(state(post)).resolves.toMatchObject({
          review_state: "approved",
          reviewed_by: id.UST,
          reviewed_by_assignment_id: id.mST,
        });
        await anonRefused(post);

        for (const caller of [follower, nonFollower, secondMissionary]) {
          await expect(sees(caller, post)).resolves.toBe(true);
        }

        await expect(audits(post)).resolves.toEqual([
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
        ]);
      }));

    it("the author approving their own update under their own staff assignment, and B's reviewer with or without B's header, are refused (42501) and write nothing", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, id.TA, "Self approval");
        const before = await counts(db, id.TA);
        const own = await decide(missionaryAsReviewer, "approve", post);
        expect(own.code).toBe("42501");
        expect(own.message).toBe(OWN_APPROVAL);

        for (const [caller, tenant] of [
          [staffB, id.TA],
          [staffBnamingA, id.TA],
          [staffB, id.TB],
        ] as const) {
          const r = await decide(caller, "approve", post, null, tenant);
          expect(r.code, r.message).toBe("42501");
        }

        await expect(counts(db, id.TA)).resolves.toEqual(before);
        expect((await state(post)).review_state).toBe("submitted");
      }));

    it("a signed-in donor of A reads none of B's approved public updates (served on the base) and B's donor none of A's; anon reads neither (42501, WP7 part 4b)", () =>
      inSavepoint(async () => {
        const inB = await submit(missionaryInB, id.TB, "Letter from B");
        expect(
          (await decide(staffB, "approve", inB, null, id.TB)).code,
        ).toBeNull();
        const inA = await submit(missionary, id.TA, "Letter from A");
        expect((await decide(reviewer, "approve", inA)).code).toBeNull();
        await expect(sees(follower, inB)).resolves.toBe(false);
        await expect(sees(follower, inA)).resolves.toBe(true);
        await expect(sees(followerInB, inB)).resolves.toBe(true);
        await expect(sees(followerInB, inA)).resolves.toBe(false);
        await anonRefused(inA);
        await anonRefused(inB);
        const all = await read(follower, "select tenant_id from public.posts");
        expect(new Set(all.rows.map((r) => r.tenant_id))).toEqual(
          new Set([id.TA]),
        );
      }));

    it("restricting a worker (alias set) or marking them do-not-publish takes their approved updates out of every feed but the author's and a reviewer's next request and leaves them approved, and a reviewer cannot approve their submitted update; lift returns them; confirming standard, raising to sensitive or changing only the alias withdraws nothing (fix round T1, T2: each signed-in reader in turn, the author a fourth; anon is refused at every step, 42501, WP7 part 4b)", () =>
      inSavepoint(async () => {
        const post = await submit(secondMissionary, id.TA, "Field news");
        expect((await decide(reviewer, "approve", post)).code).toBeNull();
        const feeds = [follower, nonFollower, missionary];

        const everyone = async () => {
          await anonRefused(post);
          const seen: boolean[] = [];

          for (const caller of feeds) {
            seen.push(await sees(caller, post));
          }

          return seen;
        };

        await expect(everyone()).resolves.toEqual([true, true, true]);

        const command = (sql: string) =>
          act(admin, sql).then((r) => expect(r.code, r.message).toBeNull());

        await command(
          `select public.restrict_worker_publication(${lit(id.TA)}, ${lit(id.pM2)}, 'restricted', 'Cedar', null, 'Threat reported') as r`,
        );
        await expect(everyone()).resolves.toEqual([false, false, false]);
        await expect(sees(secondMissionary, post)).resolves.toBe(true);
        expect((await state(post)).review_state).toBe("approved");

        const waiting = await submit(
          secondMissionary,
          id.TA,
          "Waits while restricted",
        );

        const refused = await decide(reviewer, "approve", waiting);
        expect(refused.code).toBe("22023");
        expect(refused.message).toBe(
          "The worker's updates are withheld while they are restricted",
        );
        expect((await state(waiting)).review_state).toBe("submitted");

        await command(
          lowerProtectionSql(id.pM2, "standard", false, "Threat over"),
        );
        await expect(everyone()).resolves.toEqual([true, true, true]);

        await command(
          `select public.restrict_worker_publication(${lit(id.TA)}, ${lit(id.pM2)}, 'standard', null, true, 'Asked not to be published') as r`,
        );
        await expect(everyone()).resolves.toEqual([false, false, false]);
        await command(
          `select public.lift_worker_restriction(${lit(id.TA)}, ${lit(id.pM2)}, 'standard', true, 'May be published again') as r`,
        );
        await expect(everyone()).resolves.toEqual([true, true, true]);

        for (const sql of [
          `select public.restrict_worker_publication(${lit(id.TA)}, ${lit(id.pM2)}, 'standard', null, null, 'Reviewed with the field director') as r`,
          `select public.restrict_worker_publication(${lit(id.TA)}, ${lit(id.pM2)}, 'sensitive', null, null, 'Sensitive field') as r`,
          `select public.restrict_worker_publication(${lit(id.TA)}, ${lit(id.pM2)}, 'sensitive', 'Oak', null, 'Alias only') as r`,
        ]) {
          await command(sql);
          await expect(everyone(), sql).resolves.toEqual([true, true, true]);
          expect((await state(post)).review_state).toBe("approved");
        }
      }));

    it("automatic is set per missionary path by A's administrator with a reason (refused without the capability, without a reason, or for B's worker); a submit under it by a worker reviewed as standard is approved in its own transaction and served to a follower at once, while anon is refused it (42501, WP7 part 4b); review again restores waiting", () =>
      inSavepoint(async () => {
        const policy = (caller: Who, worker: string, reason: string | null) =>
          act(
            caller,
            `select public.set_publication_policy(${lit(id.TA)}, ${lit(worker)}, 'update', 'automatic', ${lit(reason)})`,
          );

        const before = await counts(db, id.TA);
        const noCapability = await policy(reviewer, id.mA, "Trusted writer");
        expect(noCapability.code).toBe("42501");

        for (const blank of [null, "   ", "​"]) {
          const r = await policy(admin, id.mA, blank);
          expect(r.code, String(blank)).toBe("22023");
          expect(r.message).toBe(REASON);
        }

        const otherTenant = await policy(admin, id.mB, "Trusted writer");
        expect(otherTenant.code).toBe("42501");
        await expect(counts(db, id.TA)).resolves.toEqual(before);

        const set = await policy(admin, id.mA, "Trusted writer");
        expect(set.code, set.message).toBeNull();

        const audit = await db.query(
          "select user_id, details from public.audit_logs where tenant_id = $1 and action = 'publication_policy.set'",
          [id.TA],
        );

        expect(audit.rows).toEqual([
          {
            user_id: id.US,
            details: {
              assignment_id: id.mS,
              path: "update",
              mode: "automatic",
              reason: "Trusted writer",
            },
          },
        ]);

        for (const party of [id.pMA, id.pM2]) {
          const reviewed = await act(
            admin,
            reviewedAsStandardSql(id.TA, party),
          );

          expect(reviewed.code, reviewed.message).toBeNull();
        }

        const post = await submit(missionary, id.TA, "Straight out");
        await expect(state(post)).resolves.toMatchObject({
          review_state: "approved",
          review_reason: "automatic",
        });
        await anonRefused(post);
        await expect(sees(follower, post)).resolves.toBe(true);

        const other = await submit(secondMissionary, id.TA, "Still waits");
        expect((await state(other)).review_state).toBe("submitted");

        const back = await act(
          admin,
          `select public.set_publication_policy(${lit(id.TA)}, ${lit(id.mA)}, 'update', 'review', 'Back to review')`,
        );

        expect(back.code, back.message).toBeNull();
        const later = await submit(missionary, id.TA, "Waits again");
        expect((await state(later)).review_state).toBe("submitted");

        const policies = async (caller: Who) => {
          const r = await read(
            caller,
            "select mode from public.publication_policies order by mode",
          );

          expect(r.code, r.message).toBeNull();

          return r.rows;
        };

        await expect(policies(admin)).resolves.toEqual([{ mode: "review" }]);
        await expect(policies(reviewer)).resolves.toEqual([{ mode: "review" }]);

        for (const caller of [follower, missionary, staffBnamingA]) {
          await expect(policies(caller)).resolves.toEqual([]);
        }
      }));

    it("M's partners-only update is refused to a non-following donor, anon, another missionary and B, served to a follower and to staff; a pending or removed follow is refused next request", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, id.TA, "For partners", {
          visibility: "partners_only",
        });

        expect((await decide(reviewer, "approve", post)).code).toBeNull();
        await expect(sees(follower, post)).resolves.toBe(true);
        await expect(sees(reviewer, post)).resolves.toBe(true);
        await anonRefused(post);

        for (const caller of [
          nonFollower,
          secondMissionary,
          followerInB,
          revokedAsDonor,
        ]) {
          await expect(sees(caller, post)).resolves.toBe(false);
        }

        await db.query(
          "update public.follows set status = 'pending' where id = $1",
          [id.fA],
        );
        await expect(sees(follower, post)).resolves.toBe(false);
        await db.query(
          "update public.follows set status = 'approved' where id = $1",
          [id.fA],
        );
        await expect(sees(follower, post)).resolves.toBe(true);
        await db.query("delete from public.follows where id = $1", [id.fA]);
        await expect(sees(follower, post)).resolves.toBe(false);
      }));

    it.each(["submitted", "rejected"] as const)(
      "a stale staff withdrawal preserves the author's edited update and its %s review",
      (current) =>
        inSavepoint(async () => {
          const post = await submit(missionary, id.TA, "Original");
          expect((await decide(reviewer, "approve", post)).code).toBeNull();
          await submit(missionary, id.TA, "Revised", { post });

          if (current === "rejected") {
            await decide(admin, "reject", post, "Revise the title");
          }

          const before = await state(post);
          expect(before.review_state).toBe(current);
          const history = await audits(post);

          const result = await decide(
            reviewer,
            "withdraw",
            post,
            "Old location",
          );

          expect(result.code, result.message).toBe("22023");
          await expect(state(post)).resolves.toEqual(before);
          await expect(audits(post)).resolves.toEqual(history);
        }),
    );

    it("the author withdraws their own update without a reason; another missionary cannot; a reviewer withdraws or rejects with a reason only; nothing approves a withdrawn, rejected or draft update; an edit resubmits an approved one", () =>
      inSavepoint(async () => {
        const own = await submit(missionary, id.TA, "Mine to withdraw");
        expect((await decide(reviewer, "approve", own)).code).toBeNull();

        const withdrawn = await act(
          missionary,
          `select public.withdraw_own_ministry_update(${lit(id.TA)}, ${lit(own)})`,
        );

        expect(withdrawn.code, withdrawn.message).toBeNull();
        await expect(state(own)).resolves.toMatchObject({
          review_state: "withdrawn",
          reviewed_by: id.UM,
          reviewed_by_assignment_id: id.mM,
          review_reason: null,
        });
        await anonRefused(own);
        await expect(sees(follower, own)).resolves.toBe(false);
        await expect(sees(missionary, own)).resolves.toBe(true);
        expect((await decide(reviewer, "approve", own)).code).toBe("22023");

        const theirs = await submit(missionary, id.TA, "A reviewer withdraws");
        expect((await decide(reviewer, "approve", theirs)).code).toBeNull();

        const other = await act(
          secondMissionary,
          `select public.withdraw_own_ministry_update(${lit(id.TA)}, ${lit(theirs)})`,
        );

        expect(other.code).toBe("42501");

        for (const blank of [null, "", "  ​ "]) {
          const r = await decide(reviewer, "withdraw", theirs, blank);
          expect(r.code, String(blank)).toBe("22023");
          expect(r.message).toBe(REASON);
        }

        const byReviewer = await decide(
          reviewer,
          "withdraw",
          theirs,
          "Names a partner church",
        );

        expect(byReviewer.code, byReviewer.message).toBeNull();
        await expect(state(theirs)).resolves.toMatchObject({
          review_state: "withdrawn",
          reviewed_by: id.UST,
          review_reason: "Names a partner church",
        });
        await expect(sees(follower, theirs)).resolves.toBe(false);
        expect((await audits(theirs)).at(-1)).toEqual({
          action: "ministry_update.withdrawn",
          user_id: id.UST,
          assignment: id.mST,
          reason: "Names a partner church",
        });

        const rejected = await submit(missionary, id.TA, "To be rejected");
        expect((await decide(reviewer, "reject", rejected, " ")).code).toBe(
          "22023",
        );
        const reject = await decide(reviewer, "reject", rejected, "Too long");
        expect(reject.code, reject.message).toBeNull();
        await expect(state(rejected)).resolves.toMatchObject({
          review_state: "rejected",
          review_reason: "Too long",
        });
        await expect(sees(missionary, rejected)).resolves.toBe(true);
        await expect(sees(follower, rejected)).resolves.toBe(false);
        expect((await decide(reviewer, "approve", rejected)).code).toBe(
          "22023",
        );

        const draft = await submit(missionary, id.TA, "Draft", {
          publish: false,
        });

        const missing = await decide(
          reviewer,
          "withdraw",
          "00000000-0000-4000-8000-00000000dead",
          "Not ready",
        );

        for (const command of ["approve", "reject", "withdraw"] as const) {
          const r = await decide(reviewer, command, draft, "Not ready");
          expect(r.code, command).toBe("42501");
          expect(r.message, command).toBe(missing.message);
        }

        expect((await state(draft)).review_state).toBe("submitted");
        await anonRefused(draft);
        await expect(sees(reviewer, draft)).resolves.toBe(false);
        await expect(sees(missionary, draft)).resolves.toBe(true);

        const edited = await submit(missionary, id.TA, "Approved then edited");
        expect((await decide(reviewer, "approve", edited)).code).toBeNull();
        await anonRefused(edited);
        await expect(sees(follower, edited)).resolves.toBe(true);
        await submit(missionary, id.TA, "Edited text", { post: edited });
        expect((await state(edited)).review_state).toBe("submitted");
        await anonRefused(edited);
        await expect(sees(follower, edited)).resolves.toBe(false);
      }));

    it("no signed-in caller writes posts directly (42501), so the review state moves only through the commands", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, id.TA, "Direct write");

        for (const caller of [missionary, reviewer, admin]) {
          for (const sql of [
            `update public.posts set review_state = 'approved' where id = ${lit(post)}`,
            `insert into public.posts (tenant_id, title, content, review_state) values (${lit(id.TA)}, 'x', 'x', 'approved')`,
            `update public.publication_policies set mode = 'automatic'`,
          ]) {
            const r = await act(caller, sql);
            expect(r.code, sql).toBe("42501");
          }
        }

        expect((await state(post)).review_state).toBe("submitted");
      }));

    it("a post on no missionary path is served to a donor only once a person other than its author approves it; one whose author is unknown is never approved; anon is refused both (42501, WP7 part 4b)", () =>
      inSavepoint(async () => {
        const inserted = await db.query<{ id: string; review_state: string }>(
          `insert into public.posts (tenant_id, author_user_id, title, content, status, visibility)
           values ($1, $2, 'Organization news', 'Body', 'published', 'public'),
                  ($1, null, 'Unknown author', 'Body', 'published', 'public')
           returning id, review_state`,
          [id.TA, id.UST],
        );

        const organization = readRequiredRow(inserted.rows[0]);
        const unknown = readRequiredRow(inserted.rows[1]);

        expect(inserted.rows.map((r) => readColumn(r, "review_state"))).toEqual(
          ["submitted", "submitted"],
        );
        await anonRefused(organization.id);
        await expect(sees(follower, organization.id)).resolves.toBe(false);
        const own = await decide(reviewer, "approve", organization.id);
        expect(own.code).toBe("42501");
        expect(own.message).toBe(OWN_APPROVAL);
        await expect(sees(follower, organization.id)).resolves.toBe(false);
        const other = await decide(admin, "approve", organization.id);
        expect(other.code, other.message).toBeNull();
        await expect(sees(follower, organization.id)).resolves.toBe(true);
        await anonRefused(organization.id);
        const nobody = await decide(admin, "approve", unknown.id);
        expect(nobody.code).toBe("42501");
        await expect(sees(follower, unknown.id)).resolves.toBe(false);
        await anonRefused(unknown.id);
      }));

    it("each atomic_* reaction takes its post's tenant; a reaction keyed to another tenant's post fails; the four tables force row security and deny anon (42501, WP7 part 4b). Members read comments only through post_comments_for_reader where they can read the post (AL-2671)", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, id.TA, "Reactions");
        expect((await decide(reviewer, "approve", post)).code).toBeNull();
        const pending = await submit(missionary, id.TA, "Pending reactions");

        for (const target of [post, pending]) {
          for (const sql of [
            `select public.atomic_like_post(${lit(target)}, ${lit(id.UDA)}, ${lit(id.TA)})`,
            `select public.atomic_pray_for_post(${lit(target)}, ${lit(id.UDA)}, ${lit(id.TA)})`,
            `select public.atomic_fire_post(${lit(target)}, ${lit(id.UDA)}, ${lit(id.TA)})`,
            `select public.atomic_add_post_comment(${lit(target)}, ${lit(id.UDA)}, ${lit(id.TA)}, 'Praying')`,
          ]) {
            await db.query(sql);
          }
        }

        const tables = [
          "post_likes",
          "post_prayers",
          "post_fires",
          "post_comments",
        ];

        for (const table of tables) {
          const rows = await db.query(
            `select tenant_id from public.${table} where post_id = any($1::uuid[])`,
            [[post, pending]],
          );

          expect(rows.rows, table).toEqual([
            { tenant_id: id.TA },
            { tenant_id: id.TA },
          ]);
          await db.query("savepoint cross_tenant");

          const cross = await db
            .query(
              `insert into public.${table} (tenant_id, post_id, user_id${table === "post_comments" ? ", content" : ""}) values ($1, $2, $3${table === "post_comments" ? ", 'x'" : ""})`,
              [id.TB, post, id.UDC],
            )
            .then(() => "inserted")
            .catch((error: unknown) => pgError(error).code);

          await db.query("rollback to savepoint cross_tenant");
          expect(cross, table).toBe("23503");

          const forced = await db.query(
            "select relforcerowsecurity from pg_class where oid = $1::regclass",
            [`public.${table}`],
          );

          expect(readColumn(forced.rows[0], "relforcerowsecurity"), table).toBe(
            true,
          );
          const reactions = `select post_id from public.${table} where post_id = any(array[${lit(post)}, ${lit(pending)}]::uuid[])`;

          const seen = async (caller: Who, sql = reactions) => {
            const r = await read(caller, sql);
            expect(r.code, `${table}: ${r.message}`).toBeNull();

            return r.rows.map((row) => readText(row.post_id));
          };

          await refusedToAnon(reactions);
          const comments = table === "post_comments";

          const memberRead = comments
            ? `select post_id from public.post_comments_for_reader(${lit(post)})
                          union all select post_id from public.post_comments_for_reader(${lit(pending)})`
            : reactions;

          await expect(seen(follower), table).resolves.toEqual(
            comments ? [] : [post],
          );
          await expect(seen(followerInB), table).resolves.toEqual([]);
          expect((await seen(missionary)).sort(), table).toEqual(
            comments ? [] : [post, pending].sort(),
          );
          await expect(seen(follower, memberRead), table).resolves.toEqual([
            post,
          ]);
          await expect(seen(followerInB, memberRead), table).resolves.toEqual(
            [],
          );
          expect((await seen(missionary, memberRead)).sort(), table).toEqual(
            [post, pending].sort(),
          );
        }
      }));

    it("the post tables' migration stops before any change, with the count, when a reaction or comment belongs to a post with no organization (D-18, AL-2678 worker-keys expand: clearing tenant_id also clears ministry_assignment_id to satisfy posts_assignment_has_tenant)", () =>
      inSavepoint(async () => {
        const post = await submit(missionary, id.TA, "Loses its tenant");
        await db.query("set local session_replication_role = replica");
        await db.query(
          "insert into public.post_likes (tenant_id, post_id, user_id) values ($1, $2, $3)",
          [id.TA, post, id.UDA],
        );
        await db.query(
          "update public.posts set tenant_id = null, ministry_assignment_id = null where id = $1",
          [post],
        );
        await db.query("set local session_replication_role = origin");
        await db.query("savepoint preflight");

        const stopped = await db
          .query(
            preflight(
              migration("_wp7_1_post_children"),
              "post tables carry their post's tenant",
            ),
          )
          .then(() => "ran")
          .catch(
            (error: unknown) =>
              `${pgError(error).code} ${pgError(error).message}`,
          );

        await db.query("rollback to savepoint preflight");
        expect(stopped).toBe(
          "23502 wp7_1_post_children: 1 reactions or comments belong to a post with no organization or to no post; nothing was changed",
        );
      }));

    it("the demo seed's posts start approved, as every post that existed before review did (D-08)", async () => {
      const seeded = await db.query(
        "select count(*)::int n, count(*) filter (where review_state = 'approved')::int approved from public.posts where tenant_id = '00000000-0000-0000-0000-000000000001'",
      );

      expect(readInteger(readColumn(seeded.rows[0], "n"))).toBeGreaterThan(0);
      expect(readColumn(seeded.rows[0], "approved")).toBe(
        readInteger(readColumn(seeded.rows[0], "n")),
      );
    });
  },
);
