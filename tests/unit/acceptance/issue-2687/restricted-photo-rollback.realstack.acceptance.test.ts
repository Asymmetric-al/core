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

import { IDENTITY, clearanceIds, migrationSql, seedClearance } from "./harness";
import { PHOTO_MIGRATION_SUFFIX, photoCalls } from "./photo-harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { readColumn } from "../../../fixtures/pg-results";

const down = () => migrationSql(PHOTO_MIGRATION_SUFFIX, true);
const up = () => migrationSql(PHOTO_MIGRATION_SUFFIX, false);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 WP14: the real-photo migration goes back",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = clearanceIds();
    const calls = photoCalls(db, id);
    const { admin } = calls.people;

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      await db.query("begin");
    });

    afterEach(async () => {
      await db.query("rollback");
    });

    afterAll(async () => {
      await db.end();
    });

    it("and forward again to the same functions, tables and grants; in between the reveal answers without a photo", async () => {
      const before = await catalogOf(db);
      await db.query(down());

      const replaced = await db.query(
        `select p.oid::regprocedure::text as signature, md5(p.prosrc) as body
         from pg_proc p where p.oid = any(array[
           'public.resolve_staff_media_access(uuid)', 'authz.media_asset_candidates(uuid)',
           'authz.approved_profile_photo_uses(uuid)', 'public.admit_public_media(text,uuid)',
           'public.check_cms_media_source(uuid,uuid,uuid,uuid,bigint,text,text)',
           'public.resolve_signed_in_media_tenant(uuid)',
           'private.media_asset_has_live_or_unknown_use(uuid,uuid)',
           'public.fail_abandoned_media_uploads(uuid,integer,uuid)',
           'tenant_guard.reveal_worker_identity(uuid,uuid,text)']::regprocedure[])`,
      );

      expect(
        replaced.rows
          .map((row) => String(readColumn(row, "body")))
          .toSorted((left, right) => left.localeCompare(right, "en")),
      ).toEqual([
        "194ab116e11354220e3ca727d43e8ad7",
        "48420837d17c43e54ef9bb8644ff5be3",
        "54e52e88c1d89889bea27e67007acd84",
        "608ae15418675c508d87238a65516ec3",
        "652d4e3c5e838898113ec13253eea0dc",
        "91cc46431cd340e4f8ae8444a49b8463",
        "b30de7780d1bd7bfbc57629aae37e3fb",
        "d4a31721943c7b1e9984bc180e16073e",
        "e02bab92788685f46146cea9adc07ae0",
      ]);

      await db.query("savepoint old_reveal");
      await seedClearance(db, id);
      const opened = await calls.reveal(admin, id.pK);
      expect(readColumn(opened.rows[0], "r")).toEqual({
        party_id: id.pK,
        ...IDENTITY,
      });
      await db.query("rollback to savepoint old_reveal");

      await db.query(up());
      await expect(catalogOf(db)).resolves.toEqual(before);
    });

    it("but not while a photo or an upload of one is on record", async () => {
      await seedClearance(db, id);
      const asset = await calls.attached(admin, id.pK);
      await db.query("savepoint with_photo");
      await expect(db.query(down())).rejects.toMatchObject({ code: "55000" });
      await db.query("rollback to savepoint with_photo");

      await calls.must(admin, calls.setCall(id.pK, null));
      await expect(db.query(down())).rejects.toMatchObject({ code: "55000" });
      expect(asset).toBeTruthy();
    });
  },
);
