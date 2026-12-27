import { readFileSync } from "node:fs";
import { Client } from "pg";
import { receiptFileTemplate } from "../../../../packages/api/src/receipt-files/template";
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
  pgError,
  ADMIN_URL,
  IN_MIGRATE_JOB,
  STAFF_ROLES,
  asRole,
  fixtureIds,
  fixtureSql,
  keepAs,
  lit,
  reviewedAsStandardSql,
  who,
} from "./harness";
import type { Who } from "./harness";
import {
  readColumn,
  readRequiredRow,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import {
  asCommentAuthors,
  commentsForReaderSql,
} from "../shared/comments-for-reader";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("ministry profile revisions", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const id = fixtureIds();
  const author = who(id, "UM", "mM", "TA");
  const other = who(id, "UM2", "mM2", "TA");
  const donor = who(id, "UD2", "mD2", "TA");
  const follower = who(id, "UDA", "mDA", "TA");
  const reviewer = who(id, "UST", "mST", "TA");
  const admin = who(id, "US", "mS", "TA");
  const outsider = who(id, "UBS", "mBS", "TB");
  const revokedDonor = who(id, "UMR", "mMRD", "TA");

  const callers = [
    ["author", author],
    ["other", other],
    ["follower", follower],
    ["donor", donor],
    ["reviewer", reviewer],
    ["outsider", outsider],
    ["revokedDonor", revokedDonor],
  ] as const;

  type CallerName = (typeof callers)[number][0];

  const read = asRole(db, id);
  const write = keepAs(db, id);

  const act = async (caller: Who, sql: string) => {
    const answer = await write("authenticated", caller, sql);
    expect(answer.code, answer.message).toBeNull();

    return answer.rows;
  };

  const submitSql = (story: string, photo: string | null = null) =>
    `select public.submit_profile_revision(${lit(id.TA)}, ${lit(story)}, 'Serving locally', 'Field name', ${lit(photo)}) as id`;

  const submit = async (story: string, photo: string | null = null) =>
    String(readColumn((await act(author, submitSql(story, photo)))[0], "id"));

  const decision = (
    revision: string,
    outcome: string,
    reason: string | null = null,
  ) =>
    `select public.review_profile_revision(${lit(id.TA)},${lit(revision)},${lit(outcome)},${lit(reason)})`;

  const rows = async (caller: Who, revision: string) => {
    const answer = await read(
      "authenticated",
      caller,
      `select story,review_state from public.ministry_profile_revisions where id=${lit(revision)}`,
    );

    expect(answer.code, answer.message).toBeNull();

    return answer.rows;
  };

  const ready = async (caller: Who) => {
    const upload = await act(
      caller,
      `select public.start_own_media_upload(${lit(id.TA)},1000,'image/png') as upload`,
    );

    const asset = readText(readColumn(upload[0], "upload", "asset_id"));
    await db.query(
      "update public.media_assets set status='ready', mime_type='image/png', content_hash=encode(sha256(id::text::bytea),'hex'), master_key='test/'||id::text, byte_size=1000,width=10,height=10 where id=$1",
      [asset],
    );

    return asset;
  };

  const media = async (caller: Who, asset: string) => {
    const answer = await read(
      "authenticated",
      caller,
      `select public.resolve_signed_in_media_access(${lit(asset)}) as allowed`,
    );

    expect(answer.code, answer.message).toBeNull();

    return readColumn(answer.rows[0], "allowed");
  };

  const expectAnonDenied = async (revision: string | null, asset: string) => {
    if (revision) {
      expect(
        (
          await read(
            "anon",
            {},
            `select story,review_state from public.ministry_profile_revisions where id=${lit(revision)}`,
          )
        ).code,
      ).toBe("42501");
    }

    expect(
      (
        await read(
          "anon",
          {},
          `select public.resolve_signed_in_media_access(${lit(asset)})`,
        )
      ).code,
    ).toBe("42501");
  };

  const expectMatrix = async (
    revision: string,
    asset: string,
    expected: {
      story: string;
      state: string;
      recordFor: readonly CallerName[];
      photoFor: readonly CallerName[];
    },
  ) => {
    await expectAnonDenied(revision, asset);

    for (const [name, caller] of callers) {
      await expect(
        rows(caller, revision),
        `${expected.state} record ${name}`,
      ).resolves.toEqual(
        expected.recordFor.includes(name)
          ? [{ story: expected.story, review_state: expected.state }]
          : [],
      );
      await expect(
        media(caller, asset),
        `${expected.state} photo ${name}`,
      ).resolves.toBe(expected.photoFor.includes(name));
    }
  };

  const commentPhotoOf = async (caller: Who, post: string, userId: string) => {
    const answer = await asCommentAuthors(
      db,
      await read("authenticated", caller, commentsForReaderSql(post)),
      ["user_id", "avatar_url"],
    );

    expect(answer.code, answer.message).toBeNull();

    return (
      answer.rows.find((row) => row.user_id === userId)?.avatar_url ?? null
    );
  };

  const uses = async (revision: string) =>
    (
      await db.query<{ asset_id: string }>(
        "select asset_id from public.media_uses where profile_revision_id=$1 order by asset_id",
        [revision],
      )
    ).rows;

  beforeAll(() => db.connect());

  beforeEach(async () => {
    await db.query("begin");
    await db.query(fixtureSql(id));
  });
  afterEach(() => db.query("rollback"));

  afterAll(() => db.end());

  it("projects only an approved name, story and custody address on the worker", async () => {
    const asset = await ready(author);
    const revision = await submit("Public story", asset);

    const project = async () =>
      readRows(
        (
          await db.query(
            "select public.worker_public_name(m) as name, public.worker_public_profile(m) as profile from public.missionaries m where m.id=$1",
            [id.mA],
          )
        ).rows,
      )[0];

    await expect(project()).resolves.toEqual({
      name: "Missionary A",
      profile: null,
    });
    await act(reviewer, decision(revision, "approve"));
    await expect(project()).resolves.toEqual({
      name: "Field name",
      profile: {
        story: "Public story",
        tagline: "Serving locally",
        photo_url: `/api/media/${asset}`,
      },
    });
    await act(
      reviewer,
      decision(revision, "withdraw", "Public ministry paused"),
    );
    await expect(project()).resolves.toEqual({
      name: "Missionary A",
      profile: null,
    });
    await expectMatrix(revision, asset, {
      story: "Public story",
      state: "withdrawn",
      recordFor: ["author", "reviewer"],
      photoFor: ["reviewer"],
    });
  });

  it("keeps the waiting story and photo with author and reviewer, then exposes only the approved revision and its live photo across every caller", async () => {
    const firstPhoto = await ready(author);
    await expectAnonDenied(null, firstPhoto);

    for (const [name, caller] of callers) {
      await expect(
        media(caller, firstPhoto),
        `unsubmitted photo ${name}`,
      ).resolves.toBe(name === "author");
    }

    const first = await submit("First story", firstPhoto);
    await expect(uses(first)).resolves.toEqual([]);
    await expectMatrix(first, firstPhoto, {
      story: "First story",
      state: "submitted",
      recordFor: ["author", "reviewer"],
      photoFor: ["author", "reviewer"],
    });

    const ownReview = await write(
      "authenticated",
      who(id, "UM", "mMS", "TA"),
      decision(first, "approve"),
    );

    expect(ownReview.code).toBe("42501");
    expect(
      (await write("authenticated", outsider, decision(first, "approve"))).code,
    ).toBe("42501");
    await act(reviewer, decision(first, "approve"));
    await expect(uses(first)).resolves.toEqual([{ asset_id: firstPhoto }]);
    await expectMatrix(first, firstPhoto, {
      story: "First story",
      state: "approved",
      recordFor: ["author", "reviewer"],
      photoFor: [
        "author",
        "other",
        "follower",
        "donor",
        "reviewer",
        "revokedDonor",
      ],
    });

    const postRow = await db.query<{ id: string }>(
      "insert into public.posts(tenant_id, ministry_assignment_id, author_user_id, title, content, status, visibility, worker_withheld) values ($1, $2, $3, 'Update', '<p>Hi</p>', 'published', 'public', false) returning id",
      [id.TA, id.mA, id.UM],
    );

    const postId = readRequiredRow(postRow.rows[0]).id;
    await db.query(
      "update public.posts set review_state = 'approved' where id = $1",
      [postId],
    );
    await db.query(
      "insert into public.post_comments(tenant_id, post_id, user_id, content) values ($1, $2, $3, 'Thanks for praying')",
      [id.TA, postId, id.UM],
    );
    await expect(commentPhotoOf(donor, postId, id.UM)).resolves.toBe(
      `/api/media/${firstPhoto}`,
    );
    const nextPhoto = await ready(author);
    const second = await submit("Replacement", nextPhoto);
    await expectMatrix(first, firstPhoto, {
      story: "First story",
      state: "approved",
      recordFor: ["author", "reviewer"],
      photoFor: [
        "author",
        "other",
        "follower",
        "donor",
        "reviewer",
        "revokedDonor",
      ],
    });
    await expectMatrix(second, nextPhoto, {
      story: "Replacement",
      state: "submitted",
      recordFor: ["author", "reviewer"],
      photoFor: ["author", "reviewer"],
    });
    await act(reviewer, decision(second, "approve"));
    await expectMatrix(first, firstPhoto, {
      story: "First story",
      state: "withdrawn",
      recordFor: ["author", "reviewer"],
      photoFor: ["reviewer"],
    });
    await expectMatrix(second, nextPhoto, {
      story: "Replacement",
      state: "approved",
      recordFor: ["author", "reviewer"],
      photoFor: [
        "author",
        "other",
        "follower",
        "donor",
        "reviewer",
        "revokedDonor",
      ],
    });
    await expect(uses(first)).resolves.toEqual([{ asset_id: firstPhoto }]);
    await act(
      author,
      `select public.withdraw_own_profile_revision(${lit(id.TA)},${lit(second)})`,
    );
    await expectMatrix(second, nextPhoto, {
      story: "Replacement",
      state: "withdrawn",
      recordFor: ["author", "reviewer"],
      photoFor: ["reviewer"],
    });
    await expect(uses(second)).resolves.toEqual([{ asset_id: nextPhoto }]);
    await expect(commentPhotoOf(donor, postId, id.UM)).resolves.toBeNull();
  });

  it("gates own commands by live placement, checks the upload owner, and keeps rejected and withdrawn revisions private across every caller", async () => {
    const sql = submitSql("Candidate");

    for (const caller of [
      donor,
      outsider,
      who(id, "UMR", "mMR", "TA"),
      revokedDonor,
      ...STAFF_ROLES.map((r) => who(id, `U_${r}`, `m_${r}`, "TA")),
    ]) {
      expect((await write("authenticated", caller, sql)).code).toBe("42501");
    }

    for (const role of ["anon", "service_role"]) {
      expect((await read(role, {}, sql)).code).toBe("42501");
    }

    const foreign = await ready(other);
    expect(
      (await write("authenticated", author, submitSql("Candidate", foreign)))
        .code,
    ).toBe("22023");
    const rejectedAsset = await ready(author);
    const first = await submit("Rejected story", rejectedAsset);
    expect(
      (await write("authenticated", reviewer, decision(first, "reject", " ")))
        .code,
    ).toBe("22023");
    await act(reviewer, decision(first, "reject", "Names a partner"));
    await expectMatrix(first, rejectedAsset, {
      story: "Rejected story",
      state: "rejected",
      recordFor: ["author", "reviewer"],
      photoFor: ["author", "reviewer"],
    });
    await expect(uses(first)).resolves.toEqual([]);
    const withdrawnAsset = await ready(author);
    const second = await submit("Withdrawn story", withdrawnAsset);
    const withdraw = `select public.withdraw_own_profile_revision(${lit(id.TA)},${lit(second)})`;
    expect((await write("authenticated", other, withdraw)).code).toBe("42501");
    expect((await write("authenticated", revokedDonor, withdraw)).code).toBe(
      "42501",
    );
    await act(author, withdraw);
    await expectMatrix(second, withdrawnAsset, {
      story: "Withdrawn story",
      state: "withdrawn",
      recordFor: ["author", "reviewer"],
      photoFor: ["reviewer"],
    });
    await expect(uses(second)).resolves.toEqual([]);
    expect(
      (await write("authenticated", reviewer, decision(second, "approve")))
        .code,
    ).toBe("22023");
  });

  it.each(["restricted", "high_risk", "do_not_publish"])(
    "withdraws approval for %s across every caller, refusing publication while restricted and keeping it hidden after lift until fresh approval",
    async (level) => {
      await act(admin, reviewedAsStandardSql(id.TA, id.pMA));
      await act(
        admin,
        `select public.set_publication_policy(${lit(id.TA)},${lit(id.mA)},'profile','automatic','Trusted worker')`,
      );
      const asset = await ready(author);
      const revision = await submit("Approved automatically", asset);
      await expect(media(donor, asset)).resolves.toBe(true);
      await expect(rows(donor, revision)).resolves.toEqual([]);
      await expect(uses(revision)).resolves.toEqual([{ asset_id: asset }]);

      const restrict = (safety: string, hide: boolean) =>
        `select public.restrict_worker_publication(${lit(id.TA)},${lit(id.pMA)},${lit(safety)},'Cedar',${hide ? "true" : "null"},'Safety review')`;

      await act(admin, restrict("standard", false));
      await act(admin, restrict("sensitive", false));
      await expect(media(donor, asset)).resolves.toBe(true);
      await act(
        admin,
        restrict(
          level === "do_not_publish" ? "sensitive" : level,
          level === "do_not_publish",
        ),
      );
      await expectMatrix(revision, asset, {
        story: "Approved automatically",
        state: "withdrawn",
        recordFor: ["author", "reviewer"],
        photoFor: ["reviewer"],
      });
      expect(
        (await write("authenticated", author, submitSql("While restricted")))
          .code,
      ).toBe("42501");
      await act(
        admin,
        `select public.lift_worker_restriction(${lit(id.TA)},${lit(id.pMA)},'standard',${level === "do_not_publish" ? "true" : "false"},'Returned home')`,
      );
      await expectMatrix(revision, asset, {
        story: "Approved automatically",
        state: "withdrawn",
        recordFor: ["author", "reviewer"],
        photoFor: ["reviewer"],
      });
      await expect(uses(revision)).resolves.toEqual([{ asset_id: asset }]);
      const freshAsset = await ready(author);
      const fresh = await submit("Fresh after lift", freshAsset);
      await expectMatrix(fresh, freshAsset, {
        story: "Fresh after lift",
        state: "submitted",
        recordFor: ["author", "reviewer"],
        photoFor: ["author", "reviewer"],
      });
      await act(reviewer, decision(fresh, "reject", "Needs a fresh look"));
      const retryAsset = await ready(author);
      const retry = await submit("Retry after rejection", retryAsset);
      await expectMatrix(retry, retryAsset, {
        story: "Retry after rejection",
        state: "submitted",
        recordFor: ["author", "reviewer"],
        photoFor: ["author", "reviewer"],
      });
      await act(reviewer, decision(retry, "approve"));
      await expectMatrix(retry, retryAsset, {
        story: "Retry after rejection",
        state: "approved",
        recordFor: ["author", "reviewer"],
        photoFor: [
          "author",
          "other",
          "follower",
          "donor",
          "reviewer",
          "revokedDonor",
        ],
      });
      const autoAgainAsset = await ready(author);
      const autoAgain = await submit("Automatic resumes", autoAgainAsset);
      await expectMatrix(autoAgain, autoAgainAsset, {
        story: "Automatic resumes",
        state: "approved",
        recordFor: ["author", "reviewer"],
        photoFor: [
          "author",
          "other",
          "follower",
          "donor",
          "reviewer",
          "revokedDonor",
        ],
      });
      await act(
        admin,
        restrict(
          level === "do_not_publish" ? "sensitive" : level,
          level === "do_not_publish",
        ),
      );
      await act(
        admin,
        `select public.lift_worker_restriction(${lit(id.TA)},${lit(id.pMA)},'standard',${level === "do_not_publish" ? "true" : "false"},'Returned home again')`,
      );
      const afterSecondLiftAsset = await ready(author);

      const afterSecondLift = await submit(
        "Waits again after second lift",
        afterSecondLiftAsset,
      );

      await expectMatrix(afterSecondLift, afterSecondLiftAsset, {
        story: "Waits again after second lift",
        state: "submitted",
        recordFor: ["author", "reviewer"],
        photoFor: ["author", "reviewer"],
      });
    },
  );

  it.each(["restricted", "high_risk", "do_not_publish"])(
    "A1: requires human approval after a %s lift even when the worker had no revision when restricted and policy is automatic",
    async (level) => {
      await act(
        admin,
        `select public.set_publication_policy(${lit(id.TA)},${lit(id.mA)},'profile','automatic','Trusted worker')`,
      );

      const restrict = () =>
        `select public.restrict_worker_publication(${lit(id.TA)},${lit(id.pMA)},${lit(level === "do_not_publish" ? "sensitive" : level)},'Cedar',${level === "do_not_publish" ? "true" : "null"},'Safety review')`;

      const lift = (reason: string) =>
        `select public.lift_worker_restriction(${lit(id.TA)},${lit(id.pMA)},'standard',${level === "do_not_publish" ? "true" : "false"},${lit(reason)})`;

      await act(admin, restrict());
      await act(admin, lift("Returned home"));

      const firstAsset = await ready(author);
      const first = await submit("First profile after lift", firstAsset);
      await expectMatrix(first, firstAsset, {
        story: "First profile after lift",
        state: "submitted",
        recordFor: ["author", "reviewer"],
        photoFor: ["author", "reviewer"],
      });

      await act(reviewer, decision(first, "reject", "Needs edits"));
      const secondAsset = await ready(author);
      const second = await submit("Second try after lift", secondAsset);
      expect(second).not.toBe(first);
      await expectMatrix(second, secondAsset, {
        story: "Second try after lift",
        state: "submitted",
        recordFor: ["author", "reviewer"],
        photoFor: ["author", "reviewer"],
      });

      await act(reviewer, decision(second, "approve"));
      const autoAsset = await ready(author);

      const auto = await submit(
        "Automatic resumes after human approval",
        autoAsset,
      );

      await expectMatrix(auto, autoAsset, {
        story: "Automatic resumes after human approval",
        state: "approved",
        recordFor: ["author", "reviewer"],
        photoFor: [
          "author",
          "other",
          "follower",
          "donor",
          "reviewer",
          "revokedDonor",
        ],
      });

      await act(admin, restrict());
      await act(admin, lift("Returned home again"));
      const afterSecondLiftAsset = await ready(author);

      const afterSecondLift = await submit(
        "Needs human approval again",
        afterSecondLiftAsset,
      );

      await expectMatrix(afterSecondLift, afterSecondLiftAsset, {
        story: "Needs human approval again",
        state: "submitted",
        recordFor: ["author", "reviewer"],
        photoFor: ["author", "reviewer"],
      });
    },
  );

  it("R4: no signed-in member besides author and reviewer reads an approved display_name directly from ministry_profile_revisions even when a sensitive worker has an alias", async () => {
    await act(
      admin,
      `select public.restrict_worker_publication(${lit(id.TA)},${lit(id.pMA)},'sensitive','Cedar',null,'Sensitive field work')`,
    );
    const asset = await ready(author);

    const revision = String(
      readColumn(
        (
          await act(
            author,
            `select public.submit_profile_revision(${lit(id.TA)}, 'Field story', 'Serving', 'Legal Name', ${lit(asset)}) as id`,
          )
        )[0],
        "id",
      ),
    );

    await act(reviewer, decision(revision, "approve"));

    const projected = await db.query(
      "select public.worker_public_name(m) as name, public.worker_public_profile(m) as profile from public.missionaries m where m.id=$1",
      [id.mA],
    );

    expect(projected.rows[0]).toEqual({
      name: "Cedar",
      profile: {
        story: "Field story",
        tagline: "Serving",
        photo_url: `/api/media/${asset}`,
      },
    });

    for (const [label, caller] of [
      ["donor", donor],
      ["follower", follower],
      ["other missionary", other],
      ["revoked donor", revokedDonor],
      ["outsider", outsider],
    ] as const) {
      const direct = await read(
        "authenticated",
        caller,
        `select display_name, ministry_assignment_id from public.ministry_profile_revisions where review_state='approved' and id=${lit(revision)}`,
      );

      expect(direct.code, label).toBeNull();
      expect(direct.rows, label).toEqual([]);
      await expect(media(caller, asset), `photo for ${label}`).resolves.toBe(
        label !== "outsider",
      );
    }

    for (const [label, caller] of [
      ["author", author],
      ["reviewer", reviewer],
    ] as const) {
      const direct = await read(
        "authenticated",
        caller,
        `select display_name, ministry_assignment_id from public.ministry_profile_revisions where id=${lit(revision)}`,
      );

      expect(direct.code, label).toBeNull();
      expect(direct.rows, label).toEqual([
        { display_name: "Legal Name", ministry_assignment_id: id.mA },
      ]);
    }
  });

  it("R7: profile commands match workspace placement and one login never withdraws another login's waiting revision (D-18, AL-2678 WP5-Expand: a worker answers for a login through its account link only while that login is its Party's sole link, so the login with no worker is linked to a Party with no worker row, the ambiguous login is the author once a second login shares its Party, and the new login replaces the old by the old login's link leaving)", async () => {
    const waiting = await submit("First login waiting");
    const secondLogin = who(id, "UML", "mML", "TA");
    const noProfileLogin = who(id, "UMN", "mMN", "TA");
    await db.query(
      "insert into public.account_links(tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
      [id.TA, id.UML, id.pMA],
    );

    const secondSubmit = await write(
      "authenticated",
      secondLogin,
      submitSql("Hijacked story"),
    );

    expect(secondSubmit.code).toBe("42501");
    expect(secondSubmit.message).toContain("no ministry");

    const secondWithdraw = await write(
      "authenticated",
      secondLogin,
      `select public.withdraw_own_profile_revision(${lit(id.TA)},${lit(waiting)})`,
    );

    expect(secondWithdraw.code).toBe("42501");
    expect(secondWithdraw.message).toContain("no ministry");

    await db.query(
      "delete from public.account_links where tenant_id = $1 and user_id = $2",
      [id.TA, id.UMN],
    );
    await db.query(
      "with p as (insert into public.parties (tenant_id, display_name) values ($1, 'Login with no worker') returning id) insert into public.account_links(tenant_id, user_id, party_id, linked_via) select $1, $2, p.id, 'account_claim' from p",
      [id.TA, id.UMN],
    );

    const nullProfileSubmit = await write(
      "authenticated",
      noProfileLogin,
      submitSql("Unlinked profile"),
    );

    expect(nullProfileSubmit.code).toBe("42501");
    expect(nullProfileSubmit.message).toContain("no ministry");

    const twoWorkersSubmit = await write(
      "authenticated",
      author,
      submitSql("Ambiguous login"),
    );

    expect(twoWorkersSubmit.code).toBe("42501");
    expect(twoWorkersSubmit.message).toContain("no ministry");

    await db.query(
      "delete from public.account_links where tenant_id = $1 and user_id = $2",
      [id.TA, id.UM],
    );

    const relinkedSubmit = await write(
      "authenticated",
      secondLogin,
      submitSql("New login replaces old waiting"),
    );

    expect(relinkedSubmit.code).toBe("42501");
    await db.query("savepoint a4_hint");
    let relinkedHint: string | undefined;

    try {
      await db.query("set local role authenticated");
      await db.query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', $2, true)",
        [
          JSON.stringify({ sub: id.UML, role: "authenticated" }),
          JSON.stringify(secondLogin.headers),
        ],
      );
      await db.query(submitSql("New login checks hint"));
    } catch (error) {
      relinkedHint = pgError(error).hint;
    } finally {
      await db.query("rollback to savepoint a4_hint");
    }

    expect(relinkedHint).toBe("profile_revision_pending_other_author");
    await expect(rows(reviewer, waiting)).resolves.toEqual([
      { story: "First login waiting", review_state: "submitted" },
    ]);
  });

  it("R13: pins do_not_publish receipt worker labels (alias or em-dash, never legal/approved name) and updated function comments", async () => {
    const rev = String(
      readColumn(
        (
          await act(
            author,
            `select public.submit_profile_revision(${lit(id.TA)}, 'Public story', 'Serving locally', 'Approved Display Name', null) as id`,
          )
        )[0],
        "id",
      ),
    );

    await act(reviewer, decision(rev, "approve"));
    await db.query(
      "update public.parties set display_name = 'Staff Display Name', public_alias = 'Cedar', security_level = 'standard', do_not_publish = true where id = $1",
      [id.pMA],
    );

    const withAlias = await db.query<{ name: string | null }>(
      "select public.worker_public_name(m) as name from public.missionaries m where m.id = $1",
      [id.mA],
    );

    expect(withAlias.rows[0]?.name).toBe("Cedar");

    const buildHtml = (missionaryName: string | null) => {
      const template = receiptFileTemplate(1);

      if (template === null) {
        throw new TypeError("Missing receipt template version 1");
      }

      return template({
        facts: {
          receipt_number: 1001,
          facts_version: 2,
          fact_reason: "correction",
          donor_legal_name: "Jordan Donor",
          donor_address: null,
          issuer_legal_name: "Test Mission",
          issuer_country_code: "US",
          issuer_tax_id: "12-3456789",
          currency: "usd",
          gift_date: "2026-11-30",
          total_amount_cents: 5000,
          tax_deductible_amount_cents: 5000,
          issued_at: "2026-11-30T12:00:00.000Z",
        },
        lines: [
          {
            line_number: 1,
            amount_cents: 5000,
            kind: "worker",
            name: missionaryName,
            restriction_class: null,
          },
        ],
      }).html;
    };

    const aliasHtml = buildHtml(withAlias.rows[0]?.name ?? null);
    expect(aliasHtml).toContain("<td>Cedar</td>");
    expect(aliasHtml).not.toContain("Approved Display Name");
    expect(aliasHtml).not.toContain("Staff Display Name");

    await db.query(
      "update public.parties set public_alias = null where id = $1",
      [id.pMA],
    );

    const withoutAlias = await db.query<{ name: string | null }>(
      "select public.worker_public_name(m) as name from public.missionaries m where m.id = $1",
      [id.mA],
    );

    expect(withoutAlias.rows[0]?.name).toBeNull();
    const blankHtml = buildHtml(withoutAlias.rows[0]?.name ?? null);
    expect(blankHtml).toContain("<td>Project</td>");
    expect(blankHtml).not.toContain("Approved Display Name");
    expect(blankHtml).not.toContain("Staff Display Name");

    const comments = await db.query<{ fn: string; comment: string | null }>(
      `select p.proname as fn, pg_catalog.obj_description(p.oid, 'pg_proc') as comment
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('worker_public_name', 'post_author_public_name')
        order by p.proname`,
    );

    expect(comments.rows).toHaveLength(2);

    for (const row of comments.rows) {
      expect(row.comment ?? "", row.fn).not.toContain(
        "ignores parties.do_not_publish",
      );
      expect(row.comment ?? "", row.fn).toMatch(/do[-_ ]not[-_ ]publish/i);
    }
  });

  it("A5: executing 20261130010000 Down restores authz.ministry_update_asset_ids with identical grants and catalog entry", async () => {
    const header = readFileSync(
      "supabase/migrations/20261130010000_wp7_profile_update_image_nodes.sql",
      "utf-8",
    );

    const downBlock = /-- Down begins([\s\S]*?)-- Down ends/.exec(header)?.[1];
    expect(downBlock).toBeTruthy();

    const ref = /lines (\d+)-(\d+) of (20261129070000_wp7_2a_images\.sql)/.exec(
      downBlock ?? "",
    );

    expect(ref).toBeTruthy();

    if (!ref) {
      throw new Error("Missing image migration line range");
    }

    const startLine = Number(ref[1]);
    const endLine = Number(ref[2]);

    const sourceLines = readFileSync(`supabase/migrations/${ref[3]}`, "utf-8")
      .split(/\r?\n/)
      .slice(startLine - 1, endLine);

    const downSql = sourceLines
      .join("\n")
      .replace(/^CREATE FUNCTION\b/m, "CREATE OR REPLACE FUNCTION");

    const catalogSql = `select p.proowner::regrole::text as owner,
        (select array_agg(entry::text order by entry::text) from unnest(p.proacl) as entry) as acl,
        p.prosecdef as secdef,
        p.proconfig::text as config,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
        has_function_privilege('tenant_guard', p.oid, 'EXECUTE') as guard_exec,
        has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
        has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec,
        pg_catalog.pg_get_functiondef(p.oid) as def
      from pg_catalog.pg_proc p
     where p.oid = 'authz.ministry_update_asset_ids(text,jsonb)'::pg_catalog.regprocedure`;

    const before = readRow((await db.query(catalogSql)).rows[0]);
    expect(before.auth_exec).toBe(true);
    expect(before.guard_exec).toBe(true);
    expect(before.def).toContain("WITH RECURSIVE nodes");

    await db.query(downSql);

    const after = readRow((await db.query(catalogSql)).rows[0]);
    expect(after.def).toContain("jsonb_path_query");
    expect(after.def).not.toContain("WITH RECURSIVE nodes");
    expect(after.owner).toBe(before.owner);
    expect(after.acl).toEqual(before.acl);
    expect(after.secdef).toBe(before.secdef);
    expect(after.config).toBe(before.config);
    expect(after.auth_exec).toBe(true);
    expect(after.guard_exec).toBe(true);
    expect(after.anon_exec).toBe(false);
    expect(after.service_exec).toBe(false);
  });
});
