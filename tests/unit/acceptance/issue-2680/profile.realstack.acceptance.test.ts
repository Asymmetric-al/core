import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  STAFF_ROLES,
  asRole,
  fixtureIds,
  fixtureSql,
  keepAs,
  lit,
  who,
  type Who,
} from "./harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("ministry profile revisions", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const id = fixtureIds();
  const author = who(id, "UM", "mM", "TA");
  const other = who(id, "UM2", "mM2", "TA");
  const donor = who(id, "UD2", "mD2", "TA");
  const follower = who(id, "UDA", "mDA", "TA");
  const reviewer = who(id, "UST", "mST", "TA");
  const admin = who(id, "US", "mS", "TA");
  const outsider = who(id, "UBS", "mBS", "TB");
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
    String((await act(author, submitSql(story, photo)))[0]!.id);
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
    const asset = (upload[0]!.upload as { asset_id: string }).asset_id;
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
    return answer.rows[0]!.allowed;
  };
  const uses = async (revision: string) =>
    (
      await db.query(
        "select asset_id from public.media_uses where profile_revision_id=$1 order by asset_id",
        [revision],
      )
    ).rows;
  beforeAll(() => db.connect());
  afterAll(() => db.end());
  beforeEach(async () => {
    await db.query("begin");
    await db.query(fixtureSql(id));
  });
  afterEach(() => db.query("rollback"));

  it("projects only an approved name, story and custody address on the worker", async () => {
    const asset = await ready(author);
    const revision = await submit("Public story", asset);
    const project = async () =>
      (
        await db.query(
          "select public.worker_public_name(m) as name, public.worker_public_profile(m) as profile from public.missionaries m where m.id=$1",
          [id.mA],
        )
      ).rows[0];
    expect(await project()).toEqual({ name: "Missionary A", profile: null });
    await act(reviewer, decision(revision, "approve"));
    expect(await project()).toEqual({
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
    expect(await project()).toEqual({ name: "Missionary A", profile: null });
  });

  it("keeps the waiting story and photo with author and reviewer, then exposes only the approved revision and its live photo", async () => {
    const firstPhoto = await ready(author);
    const first = await submit("First story", firstPhoto);
    expect(await uses(first)).toEqual([]);
    for (const caller of [author, reviewer, other, follower, donor, outsider]) {
      const visible = caller === author || caller === reviewer;
      expect(await rows(caller, first)).toEqual(
        visible ? [{ story: "First story", review_state: "submitted" }] : [],
      );
      expect(await media(caller, firstPhoto)).toBe(visible);
    }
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
    expect(await uses(first)).toEqual([{ asset_id: firstPhoto }]);
    for (const caller of [author, reviewer, other, follower, donor, outsider]) {
      const visible = caller !== outsider;
      expect(await rows(caller, first)).toEqual(
        visible ? [{ story: "First story", review_state: "approved" }] : [],
      );
      expect(await media(caller, firstPhoto)).toBe(visible);
    }
    const nextPhoto = await ready(author);
    const second = await submit("Replacement", nextPhoto);
    expect(await rows(donor, first)).toHaveLength(1);
    expect(await rows(donor, second)).toEqual([]);
    await act(reviewer, decision(second, "approve"));
    expect(await media(donor, firstPhoto)).toBe(false);
    expect(await media(donor, nextPhoto)).toBe(true);
    expect(await rows(donor, first)).toEqual([]);
    expect(await uses(first)).toEqual([{ asset_id: firstPhoto }]);
  });

  it("gates own commands by live placement, checks the upload owner, and keeps rejected and withdrawn revisions private", async () => {
    const sql = submitSql("Candidate");
    for (const caller of [
      donor,
      outsider,
      who(id, "UMR", "mMR", "TA"),
      ...STAFF_ROLES.map((r) => who(id, `U_${r}`, `m_${r}`, "TA")),
    ]) {
      expect((await write("authenticated", caller, sql)).code).toBe("42501");
    }
    for (const role of ["anon", "service_role"])
      expect((await read(role, {}, sql)).code).toBe("42501");
    const foreign = await ready(other);
    expect(
      (await write("authenticated", author, submitSql("Candidate", foreign)))
        .code,
    ).toBe("22023");
    const asset = await ready(author);
    const first = await submit("Rejected story", asset);
    expect(
      (await write("authenticated", reviewer, decision(first, "reject", " ")))
        .code,
    ).toBe("22023");
    await act(reviewer, decision(first, "reject", "Names a partner"));
    expect(await rows(donor, first)).toEqual([]);
    expect(await media(donor, asset)).toBe(false);
    expect(await uses(first)).toEqual([]);
    const second = await submit("Withdrawn story", asset);
    const withdraw = `select public.withdraw_own_profile_revision(${lit(id.TA)},${lit(second)})`;
    expect((await write("authenticated", other, withdraw)).code).toBe("42501");
    await act(author, withdraw);
    expect(await rows(donor, second)).toEqual([]);
    expect(await uses(second)).toEqual([]);
    expect(
      (await write("authenticated", reviewer, decision(second, "approve")))
        .code,
    ).toBe("22023");
  });

  it.each(["restricted", "high_risk", "do_not_publish"])(
    "withdraws approval for %s, retaining the use across restriction and lift until a fresh approval",
    async (level) => {
      await act(
        admin,
        `select public.set_publication_policy(${lit(id.TA)},${lit(id.mA)},'profile','automatic','Trusted worker')`,
      );
      const asset = await ready(author);
      const revision = await submit("Approved automatically", asset);
      expect(await rows(donor, revision)).toHaveLength(1);
      expect(await uses(revision)).toEqual([{ asset_id: asset }]);
      const restrict = (safety: string, hide: boolean) =>
        `select public.restrict_worker_publication(${lit(id.TA)},${lit(id.pMA)},${lit(safety)},'Cedar',${hide ? "true" : "null"},'Safety review')`;
      await act(admin, restrict("standard", false));
      await act(admin, restrict("sensitive", false));
      expect(await rows(donor, revision)).toHaveLength(1);
      await act(
        admin,
        restrict(
          level === "do_not_publish" ? "sensitive" : level,
          level === "do_not_publish",
        ),
      );
      expect(await rows(reviewer, revision)).toEqual([
        { story: "Approved automatically", review_state: "withdrawn" },
      ]);
      for (const caller of [author, other, donor, follower, outsider]) {
        expect(await rows(caller, revision)).toEqual([]);
        expect(await media(caller, asset)).toBe(false);
      }
      await act(
        admin,
        `select public.lift_worker_restriction(${lit(id.TA)},${lit(id.pMA)},'standard',false,'Returned home')`,
      );
      expect(await rows(donor, revision)).toEqual([]);
      expect(await media(donor, asset)).toBe(false);
      expect(await uses(revision)).toEqual([{ asset_id: asset }]);
    },
  );
});
