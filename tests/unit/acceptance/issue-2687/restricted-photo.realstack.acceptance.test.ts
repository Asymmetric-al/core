import { randomUUID } from "node:crypto";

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

import { IDENTITY, clearanceIds, grantId, seedClearance } from "./harness";
import { photoCalls } from "./photo-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import {
  readColumn,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

import type { Caller } from "../issue-2678/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 WP14: a worker's real photo opens to clearance or a live grant and to nobody else",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = clearanceIds();
    const calls = photoCalls(db, id);
    const { people, ask, must, keep } = calls;

    const { admin, finance, care, hr, adminB, donor, missionary, operator } =
      people;

    const everybodyElse = {
      finance,
      care,
      hr,
      adminB,
      donor,
      missionary,
      operator,
    };

    const code = async (who: Caller, call: string) =>
      (await ask(who, call)).code;

    const assetRow = async (asset: string) =>
      readRow(
        (
          await db.query(
            `select status, restricted_identity_photo, purge_after - deleted_at = interval '35 days' as kept_35_days,
                    (select count(*)::int from public.media_uses u where u.asset_id = a.id) as uses
               from public.media_assets a where id = $1`,
            [asset],
          )
        ).rows[0],
      );

    const photoOf = async (party: string) =>
      readColumn(
        (
          await db.query(
            "select (select real_photo_ref from private.party_restricted where party_id = $1) as ref",
            [party],
          )
        ).rows[0],
        "ref",
      );

    const photoAudit = async () =>
      readRows(
        (
          await db.query(
            `select action, resource_type, resource_id, details from public.audit_logs
            where tenant_id = $1 and action like 'worker_real_photo_%' order by created_at, id`,
            [id.TA],
          )
        ).rows,
      );

    const makeAdministrator = (membership: string) =>
      db.query(
        "update authz.memberships set is_tenant_admin = true where id = $1",
        [membership],
      );

    const erase = async (party: string) => {
      await db.query(
        "GRANT EXECUTE ON FUNCTION public.erase_person(uuid,uuid,uuid,text), tenant_guard.erase_person(uuid,uuid,uuid,text) TO authenticated",
      );
      await expect(
        must(
          admin,
          `erase_person('${id.TA}', '${party}', '${randomUUID()}', 'Person asked')`,
        ),
      ).resolves.toMatchObject({ outcome: "erased" });
    };

    const closedTo = async (who: Caller, asset: string, name = "caller") => {
      const before = await calls.photoReads();
      await expect(calls.admit(who, asset), name).resolves.toBe(false);
      await expect(calls.viewerOf(who, asset), name).resolves.toEqual([]);
      await expect(calls.photoReads(), name).resolves.toEqual(before);
    };

    const grantTo = async (days: number | null = 7) => {
      const grant = grantId(await must(finance, calls.request(id.pK, days)));
      await must(admin, calls.decide(grant, true, days));

      return grant;
    };

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await seedClearance(db, id);
    });

    beforeEach(async () => {
      await db.query("savepoint each_test");
    });

    afterEach(async () => {
      await db.query("rollback to savepoint each_test");
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    it("starts an upload for a worker with a private identity, and only for staff who restrict publication", async () => {
      const asset = readText(await must(admin, calls.startCall(id.pK)));
      await expect(assetRow(asset)).resolves.toMatchObject({
        status: "uploading",
        restricted_identity_photo: true,
        uses: 0,
      });

      const owned = await db.query(
        "select tenant_id, party_id, created_by from private.restricted_photo_uploads where asset_id = $1",
        [asset],
      );

      expect(owned.rows).toEqual([
        { tenant_id: id.TA, party_id: id.pK, created_by: id.US },
      ]);

      for (const [name, who] of Object.entries(everybodyElse)) {
        await expect(code(who, calls.startCall(id.pK)), name).resolves.toBe(
          "42501",
        );
      }

      await expect(code(admin, calls.startCall(id.pMA))).resolves.toBe("P0002");
      await expect(code(admin, calls.startCall(id.pZ))).resolves.toBe("P0002");
    });

    it.each([
      [0, "image/jpeg"],
      [4_000_001, "image/jpeg"],
      [1200, "image/gif"],
      [1200, "image/svg+xml"],
    ])("refuses an upload of %i bytes as %s", async (size, type) => {
      await expect(
        code(admin, calls.startCall(id.pK, size, type)),
      ).resolves.toBe("22023");
    });

    it("lets only the person who started an upload finish it, and no other lane", async () => {
      const asset = readText(await must(admin, calls.startCall(id.pK)));
      const finish = `admit_restricted_photo_finalize('${asset}')`;
      await expect(must(admin, finish)).resolves.toBe(true);

      await makeAdministrator(id.mF);

      for (const [name, who] of Object.entries(everybodyElse)) {
        await expect(must(who, finish), name).resolves.toBe(false);
      }

      await expect(
        must(admin, `admit_care_media_finalize('${asset}')`),
      ).resolves.toBe(false);
      await expect(
        must(
          admin,
          `admit_restricted_photo_finalize('${await calls.plainAsset()}')`,
        ),
      ).resolves.toBe(false);

      await calls.publish(asset);
      await expect(must(admin, finish)).resolves.toBe(true);
      await db.query(
        "update public.media_assets set status = 'failed' where id = $1",
        [asset],
      );
      await expect(must(admin, finish)).resolves.toBe(false);
    });

    it("sets, replaces and removes the photo with one record each and no image or identity in it", async () => {
      const first = await calls.attached(admin, id.pK);
      await expect(photoOf(id.pK)).resolves.toBe(first);

      const second = await calls.attached(admin, id.pK);
      await expect(photoOf(id.pK)).resolves.toBe(second);
      await expect(
        must(admin, calls.setCall(id.pK, second)),
      ).resolves.toMatchObject({ changed: false });

      await expect(
        must(admin, calls.setCall(id.pK, null, "No longer needed")),
      ).resolves.toEqual({
        tenant_id: id.TA,
        party_id: id.pK,
        has_real_photo: false,
        changed: true,
      });
      await expect(photoOf(id.pK)).resolves.toBeNull();
      await expect(
        must(admin, calls.setCall(id.pK, null)),
      ).resolves.toMatchObject({ changed: false });

      const audit = await photoAudit();
      const set = { resource_type: "party", resource_id: id.pK };
      expect(audit).toHaveLength(3);
      expect(audit).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ...set,
            action: "worker_real_photo_set",
            details: {
              reason: "New passport photo",
              assignment_id: id.mS,
              replaced: true,
            },
          }),
          expect.objectContaining({
            ...set,
            action: "worker_real_photo_cleared",
            details: {
              reason: "No longer needed",
              assignment_id: id.mS,
              replaced: true,
            },
          }),
        ]),
      );

      const written = JSON.stringify(audit);

      for (const hidden of [first, second, "Kestrel", "media-assets"]) {
        expect(written).not.toContain(hidden);
      }
    });

    it("never attaches another worker's, another person's, an unfinished or an ordinary image", async () => {
      const own = await calls.uploaded(admin, id.pK);
      await expect(code(admin, calls.setCall(id.pV, own))).resolves.toBe(
        "P0002",
      );

      await makeAdministrator(id.mF);
      await expect(code(finance, calls.setCall(id.pK, own))).resolves.toBe(
        "P0002",
      );

      const waiting = readText(await must(admin, calls.startCall(id.pK)));
      const ordinary = await calls.plainAsset();

      for (const asset of [waiting, ordinary, randomUUID()]) {
        await expect(code(admin, calls.setCall(id.pK, asset))).resolves.toBe(
          "P0002",
        );
      }

      for (const reason of ["", " \u200B "]) {
        await expect(
          code(admin, calls.setCall(id.pK, own, reason)),
        ).resolves.toBe("22023");
      }

      for (const who of [care, hr, adminB, donor, missionary, operator]) {
        await expect(code(who, calls.setCall(id.pK, own))).resolves.toBe(
          "42501",
        );
        await expect(code(who, calls.setCall(id.pK, null))).resolves.toBe(
          "42501",
        );
      }

      await expect(photoOf(id.pK)).resolves.toBeNull();
      await expect(photoAudit()).resolves.toEqual([]);
    });

    it("answers clearance with one read record for each opening", async () => {
      const asset = await calls.attached(admin, id.pK);
      await expect(calls.viewerOf(admin, asset)).resolves.toEqual([
        { tenant_id: id.TA, reviewer_assignment_id: id.mS },
      ]);
      await expect(calls.photoReads()).resolves.toEqual([]);

      await expect(calls.admit(admin, asset)).resolves.toBe(true);
      await expect(calls.photoReads()).resolves.toEqual([
        {
          sensitivity_category: "security",
          actor_user_id: id.US,
          membership_id: id.mS,
          record_ref: id.pK,
          action: "view",
          access_basis: "clearance",
          grant_id: null,
          origin: "media_real_photo",
        },
      ]);
      await expect(calls.admit(admin, asset)).resolves.toBe(true);
      await expect(calls.photoReads()).resolves.toHaveLength(2);
    });

    it.each(["requested", "break_glass"] as const)(
      "answers a live %s grant for that worker, and not once it ends",
      async (basis) => {
        const asset = await calls.attached(admin, id.pK);
        const other = await calls.attached(admin, id.pV);

        const grant =
          basis === "requested"
            ? await grantTo()
            : grantId(await must(finance, calls.emergency(id.pK)));

        await expect(calls.viewerOf(finance, asset)).resolves.toEqual([
          { tenant_id: id.TA, reviewer_assignment_id: id.mF },
        ]);
        await expect(calls.admit(finance, asset)).resolves.toBe(true);

        const reads = await calls.photoReads();
        expect(reads).toHaveLength(1);
        expect(reads[0]).toMatchObject({
          access_basis: basis,
          grant_id: grant,
          membership_id: id.mF,
          record_ref: id.pK,
        });
        await closedTo(finance, other);

        await must(finance, calls.end(grant));
        await closedTo(finance, asset);
      },
    );

    it("answers a grant without an end date, and refuses one that ran out", async () => {
      const asset = await calls.attached(admin, id.pK);
      const open = await grantTo(null);
      await expect(calls.admit(finance, asset)).resolves.toBe(true);
      await must(finance, calls.end(open));

      const grant = await grantTo();
      await db.query(
        `update authz.identity_access_grants
            set requested_at = requested_at - interval '10 days', decided_at = decided_at - interval '10 days',
                granted_at = granted_at - interval '10 days', expires_at = expires_at - interval '10 days'
          where id = $1`,
        [grant],
      );
      await closedTo(finance, asset);
    });

    it("refuses everybody else, lost clearance and a suspended organization, and records none of it", async () => {
      const asset = await calls.attached(admin, id.pK);

      for (const [name, who] of Object.entries(everybodyElse)) {
        await expect(closedTo(who, asset, name)).resolves.toBeUndefined();
      }

      await db.query("savepoint lost");
      await must(admin, calls.setRole("tenant_admin", false));
      await closedTo(admin, asset);
      await db.query("rollback to savepoint lost");

      await db.query(
        "update public.tenants set status = 'suspended' where id = $1",
        [id.TA],
      );
      await closedTo(admin, asset);
    });

    it("opens nothing that is not the worker's current photo", async () => {
      const replaced = await calls.attached(admin, id.pK);
      await calls.attached(admin, id.pK);
      await closedTo(admin, replaced);
      await closedTo(admin, await calls.uploaded(admin, id.pK));
      await expect(calls.admit(admin, randomUUID())).resolves.toBe(false);
      await expect(calls.admit(admin, await calls.plainAsset())).resolves.toBe(
        false,
      );

      const cleared = await calls.attached(admin, id.pV);
      await must(admin, calls.setCall(id.pV, null));
      await closedTo(admin, cleared);
      await expect(calls.photoReads()).resolves.toEqual([]);
    });

    it("keeps the photo out of every other way to an image", async () => {
      const asset = await calls.attached(admin, id.pK);
      const plain = await calls.plainAsset();
      const both = `select count(*)::int as n from public.media_assets where id in ('${asset}', '${plain}')`;
      await expect(keep("authenticated", admin, both)).resolves.toMatchObject({
        rows: [{ n: 1 }],
      });

      await db.query("savepoint guard");
      await db.query("grant tenant_guard to current_user");
      await db.query("select tenant_guard.enter($1)", [id.TA]);
      await db.query("set local role tenant_guard");
      const guarded = await db.query(both);
      await db.query("reset role");
      await db.query("rollback to savepoint guard");
      expect(guarded.rows).toEqual([{ n: 1 }]);

      const staff = `select * from public.resolve_staff_media_access('${asset}')`;
      await expect(keep("authenticated", admin, staff)).resolves.toMatchObject({
        code: null,
        rows: [],
      });

      for (const who of [admin, care, missionary, donor]) {
        await expect(
          must(who, `resolve_signed_in_media_access('${asset}')`),
        ).resolves.toBe(false);
      }

      await expect(
        code(admin, `delete_media_asset('${id.TA}', '${asset}')`),
      ).resolves.toBe("P0002");
      await expect(
        code(
          admin,
          `contain_media_asset('${id.TA}', '${asset}', 'Should not work')`,
        ),
      ).resolves.toBe("P0002");
      await expect(assetRow(asset)).resolves.toMatchObject({ status: "ready" });

      await expect(
        db.query(
          "select public.check_cms_media_source($1, $2, $3, $4, null, null, null)",
          [id.TA, asset, id.US, id.mS],
        ),
      ).rejects.toMatchObject({ code: "P0002" });
    });

    it.each([
      [
        "media_uses",
        "insert into public.media_uses (tenant_id, asset_id, donor_avatar_donor_id, created_by) values ($1, $2, $3, $4)",
        "dA",
      ],
      [
        "ministry_media_uploads",
        "insert into public.ministry_media_uploads (tenant_id, asset_id, ministry_assignment_id, created_by) values ($1, $2, $3, $4)",
        "mA",
      ],
      [
        "donor_avatar_uploads",
        "insert into public.donor_avatar_uploads (tenant_id, asset_id, donor_id, user_id) values ($1, $2, $3, $4)",
        "dA",
      ],
    ] as const)("refuses a row of %s for the photo", async (_, sql, owner) => {
      const asset = await calls.uploaded(admin, id.pK);
      const plain = await calls.plainAsset();
      await db.query(sql, [id.TA, plain, id[owner], id.US]);
      await expect(
        db.query(sql, [id.TA, asset, id[owner], id.US]),
      ).rejects.toMatchObject({
        code: "23514",
        message: "restricted_identity_photo_has_no_uses",
      });
    });

    it("never turns an image into a private photo or back, and never makes one a care image", async () => {
      const asset = await calls.uploaded(admin, id.pK);

      for (const [target, marked] of [
        [asset, false],
        [await calls.plainAsset(), true],
      ] as const) {
        await db.query("savepoint flip");
        await expect(
          db.query(
            "update public.media_assets set restricted_identity_photo = $2 where id = $1",
            [target, marked],
          ),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("rollback to savepoint flip");
      }

      await expect(
        db.query(
          "update public.media_assets set care_purpose = 'care-note' where id = $1",
          [asset],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("keeps the current photo and retires a replaced, removed, unused or erased one after a day", async () => {
      const replaced = await calls.attached(admin, id.pK);
      const erased = await calls.attached(admin, id.pK);
      const removed = await calls.attached(admin, id.pV);
      await must(admin, calls.setCall(id.pV, null));
      const unused = await calls.uploaded(admin, id.pV);
      const current = await calls.attached(admin, id.pV);
      const fresh = await calls.uploaded(admin, id.pV);
      await erase(id.pK);
      await closedTo(admin, erased);

      await db.query(
        "update public.media_assets set updated_at = now() - interval '25 hours' where id = any($1::uuid[])",
        [[replaced, erased, removed, unused, current]],
      );

      const run = await db.query(
        "select public.open_media_purge_run(300) as res",
      );

      await db.query("select public.fail_abandoned_media_uploads($1)", [
        readColumn(run.rows[0], "res", "fencing_token"),
      ]);

      for (const asset of [replaced, erased, removed, unused]) {
        await expect(assetRow(asset)).resolves.toMatchObject({
          status: "deleted",
          kept_35_days: true,
        });
      }

      for (const asset of [current, fresh]) {
        await expect(assetRow(asset)).resolves.toMatchObject({
          status: "ready",
        });
      }

      await expect(
        db.query(
          "select private.media_asset_has_live_or_unknown_use($1, $2) as live, private.media_asset_has_live_or_unknown_use($1, $3) as gone",
          [id.TA, current, removed],
        ),
      ).resolves.toMatchObject({ rows: [{ live: true, gone: false }] });
    });

    it("forgets who an erased worker's uploads were of, so none can be finished or attached", async () => {
      const asset = await calls.uploaded(admin, id.pK);
      await erase(id.pK);

      const left = await db.query(
        "select 1 from private.restricted_photo_uploads where party_id = $1",
        [id.pK],
      );

      expect(left.rowCount).toBe(0);
      await expect(
        must(admin, `admit_restricted_photo_finalize('${asset}')`),
      ).resolves.toBe(false);
      await expect(code(admin, calls.startCall(id.pK))).resolves.toBe("P0002");
      await expect(code(admin, calls.setCall(id.pK, asset))).resolves.toBe(
        "P0002",
      );
    });

    const revealRecords = async () =>
      readRow(
        (
          await db.query(
            `select (select count(*)::int from private.sensitive_read_audit where tenant_id = $1) as reads,
                    (select count(*)::int from public.audit_logs
                      where tenant_id = $1 and action = 'worker_identity_revealed') as reveals`,
            [id.TA],
          )
        ).rows[0],
      );

    it("keeps the identity reveal the running release parses at exactly four keys, with or without a photo", async () => {
      const expected = { party_id: id.pK, ...IDENTITY };

      const opened = async () =>
        readColumn((await calls.reveal(admin, id.pK)).rows[0], "r");

      await expect(opened()).resolves.toEqual(expected);
      await calls.attached(admin, id.pK);
      const answer = await opened();
      expect(answer).toEqual(expected);
      expect(answer).not.toHaveProperty("real_photo_asset_id");
    });

    it("gives the photo's image id through its own reveal, with one check, one read record and one audit row", async () => {
      const opened = async () =>
        readColumn((await calls.revealWithPhoto(admin, id.pK)).rows[0], "r");

      await expect(opened()).resolves.toEqual({
        party_id: id.pK,
        ...IDENTITY,
        real_photo_asset_id: null,
      });
      await expect(revealRecords()).resolves.toEqual({ reads: 1, reveals: 1 });
      const asset = await calls.attached(admin, id.pK);
      await expect(opened()).resolves.toEqual({
        party_id: id.pK,
        ...IDENTITY,
        real_photo_asset_id: asset,
      });
      await expect(revealRecords()).resolves.toEqual({ reads: 2, reveals: 2 });

      await grantTo();
      await expect(
        calls.revealWithPhoto(finance, id.pK),
      ).resolves.toMatchObject({
        code: null,
        rows: [{ r: { real_photo_asset_id: asset } }],
      });
      await expect(revealRecords()).resolves.toEqual({ reads: 3, reveals: 3 });
    });

    it("refuses the reveal with the photo exactly where the identity reveal refuses, and records nothing", async () => {
      await calls.attached(admin, id.pK);

      for (const [name, who] of Object.entries(everybodyElse)) {
        await expect(
          calls.revealWithPhoto(who, id.pK),
          name,
        ).resolves.toMatchObject({ code: "42501" });
      }

      await expect(
        calls.revealWithPhoto(admin, id.pK, "Visa paperwork", id.TB),
      ).resolves.toMatchObject({ code: "42501" });
      await expect(
        calls.revealWithPhoto(admin, id.pK, " "),
      ).resolves.toMatchObject({ code: "22023" });
      await expect(calls.revealWithPhoto(admin, id.pMA)).resolves.toMatchObject(
        { code: "P0002" },
      );
      await expect(revealRecords()).resolves.toEqual({ reads: 0, reveals: 0 });
    });

    it("records an opening only of a size the photo has, and tells nobody else which sizes exist", async () => {
      const asset = await calls.attached(admin, id.pK);
      await expect(calls.admit(admin, asset, "w1600")).resolves.toBe(false);
      await expect(calls.admit(finance, asset, "w1600")).resolves.toBe(false);
      await expect(calls.admit(finance, asset, "w320")).resolves.toBe(false);
      await expect(calls.photoReads()).resolves.toEqual([]);
      await expect(calls.admit(admin, asset, "w320")).resolves.toBe(true);
      await expect(calls.photoReads()).resolves.toHaveLength(1);
      await db.query(
        "update public.media_assets set variants = '{}' where id = $1",
        [asset],
      );
      await expect(calls.admit(admin, asset)).resolves.toBe(false);
      await expect(calls.photoReads()).resolves.toHaveLength(1);
    });

    it("keeps the photo out of the website picture answers", async () => {
      const site = randomUUID();
      await db.query(
        "insert into public.sites (id, tenant_id, name, status) values ($1, $2, 'Photo site', 'active')",
        [site, id.TA],
      );
      const asset = await calls.attached(admin, id.pK);
      const plain = await calls.plainAsset();

      const read = (target: string) =>
        must(
          admin,
          `read_cms_picture_uses('${id.TA}', '${site}', array['${target}']::uuid[])`,
        );

      const record = (target: string) =>
        ask(
          admin,
          `record_cms_picture_use('${id.TA}', '${site}', '${target}', 0, 'own', null, 'no', 'confirm', null)`,
        );

      await expect(read(plain)).resolves.toMatchObject([{ assetId: plain }]);
      await expect(record(plain)).resolves.toMatchObject({ code: null });
      await expect(read(asset)).resolves.toEqual([]);
      await expect(record(asset)).resolves.toMatchObject({
        code: "42501",
        message: "Picture unavailable",
      });
      await expect(
        must(
          admin,
          `read_cms_picture_uses('${id.TA}', null, array['${asset}']::uuid[])`,
        ),
      ).resolves.toEqual([]);

      const stored = await db.query(
        "select asset_id from private.cms_media_site_uses where site_id = $1",
        [site],
      );

      expect(stored.rows).toEqual([{ asset_id: plain }]);
    });

    it.each([
      [
        "cms_media_site_uses",
        `insert into private.cms_media_site_uses
           (tenant_id, site_id, locale, asset_id, revision, continuous_from_revision, source, safety, action, actor_id, assignment_id)
         values ($1, $5, 'en', $2, 1, 0, 'own', 'no', 'confirm', $3, $4)`,
      ],
      [
        "cms_media_intakes",
        `with site as (select $5::uuid)
         insert into private.cms_media_intakes
           (tenant_id, asset_id, actor_id, assignment_id, operation_id, expected_source_sha256, details, started_at, resume_until)
         select $1, $2, $3, $4, gen_random_uuid(), repeat('a', 64), '{"alt": "Tree", "credit": null, "folder": null}', now(), now() + interval '24 hours' from site`,
      ],
    ] as const)("refuses a row of private.%s for the photo", async (_, sql) => {
      const site = randomUUID();
      await db.query(
        "insert into public.sites (id, tenant_id, name, status) values ($1, $2, 'Photo site', 'active')",
        [site, id.TA],
      );
      const asset = await calls.uploaded(admin, id.pK);
      const plain = await calls.plainAsset();
      await db.query(sql, [id.TA, plain, id.US, id.mS, site]);
      await expect(
        db.query(sql, [id.TA, asset, id.US, id.mS, site]),
      ).rejects.toMatchObject({
        code: "23514",
        message: "restricted_identity_photo_has_no_uses",
      });
    });

    it("gives no request role the upload record, and only signed-in callers the functions", async () => {
      for (const role of ["anon", "authenticated", "service_role"]) {
        const held = await db.query(
          `select has_table_privilege($1, 'private.restricted_photo_uploads', 'SELECT, INSERT, UPDATE, DELETE') as any_right`,
          [role],
        );

        expect(held.rows, role).toEqual([{ any_right: false }]);
      }

      const forced = await db.query(
        "select relrowsecurity and relforcerowsecurity as forced from pg_class where oid = 'private.restricted_photo_uploads'::regclass",
      );

      expect(forced.rows).toEqual([{ forced: true }]);

      for (const signature of [
        "start_worker_real_photo_upload(uuid,uuid,bigint,text)",
        "admit_restricted_photo_finalize(uuid)",
        "set_worker_real_photo(uuid,uuid,uuid,text)",
        "admit_worker_restricted_photo(uuid,text)",
        "reveal_worker_identity_with_photo(uuid,uuid,text)",
      ]) {
        const held = await db.query(
          `select has_function_privilege('authenticated', $1, 'EXECUTE') as signed_in,
                  has_function_privilege('anon', $1, 'EXECUTE') as anon,
                  has_function_privilege('service_role', $1, 'EXECUTE') as server`,
          [`public.${signature}`],
        );

        expect(held.rows, signature).toEqual([
          { signed_in: true, anon: false, server: false },
        ]);
      }
    });
  },
);
