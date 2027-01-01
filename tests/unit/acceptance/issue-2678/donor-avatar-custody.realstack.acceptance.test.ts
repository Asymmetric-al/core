import type { Outcome } from "./harness";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";
import {
  asCommentAuthors,
  commentsForReaderSql,
} from "../shared/comments-for-reader";
import { fixtureSessionId } from "../shared/provider-session";
import {
  readColumn,
  readOptionalColumn,
  readText,
  readStrings,
} from "../../../fixtures/pg-results";
import { readMembershipIds } from "../issue-2676/membership-ids";
import { confirmPicture } from "../issue-2680/picture-fixture";
import { readPgFailure } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const lit = (v: string) => `'${v.replaceAll("'", "''")}'`;

describe.skipIf(!ADMIN_URL)(
  "AL-2678 Media Purge PR 2a: donor avatar custody (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = readMembershipIds(fixtureIds());
    const as = asRole(db, id);

    async function asKeep(
      caller: { sub: string; headers: Record<string, string> },
      sql: string,
    ) {
      await db.query("savepoint mp2a_keep");

      try {
        const sessionId = await fixtureSessionId(
          db,
          "authenticated",
          id[caller.sub],
        );

        await db.query("set local role authenticated");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              session_id: sessionId,
              sub: id[caller.sub],
              role: "authenticated",
            }),
            JSON.stringify(caller.headers),
          ],
        );
        const r = await db.query<Outcome["rows"][number]>(sql);
        await db.query("reset role");
        await db.query("release savepoint mp2a_keep");

        return {
          rows: r.rows,
          code: null,
          message: "",
        };
      } catch (error) {
        const err = readPgFailure(error);
        await db.query("rollback to savepoint mp2a_keep");

        return {
          rows: [],
          code: err.code ?? "?",
          message: err.message ?? String(error),
        };
      }
    }

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function setupDonorFixture() {
      const donorBUser = randomUUID();
      const donorBMembership = randomUUID();
      const donorAStaffMembership = randomUUID();
      const revokedDonorUser = randomUUID();
      const revokedDonorMembership = randomUUID();
      id.DONORB = donorBUser;
      id.REVDONOR = revokedDonorUser;
      const partyA = randomUUID();
      const partyB = randomUUID();
      const donorAId = randomUUID();
      const donorBId = randomUUID();
      const postId = randomUUID();

      await db.query(fixtureSql(id));

      await db.query(
        `insert into auth.users (id, email, raw_user_meta_data, aud, role)
         values ($1, 'donorb@acc2678.test', jsonb_build_object('display_name', 'Donor B', 'avatar_url', 'https://evil.example/injected.png'), 'authenticated', 'authenticated'),
                ($2, 'revdonor@acc2678.test', jsonb_build_object('display_name', 'Revoked Donor'), 'authenticated', 'authenticated')`,
        [donorBUser, revokedDonorUser],
      );
      await db.query(
        `delete from authz.memberships where user_id in ($1, $2)`,
        [donorBUser, revokedDonorUser],
      );
      await db.query(
        `insert into authz.memberships (id, tenant_id, user_id, role, staff_role, is_tenant_admin, is_active, revoked_at)
         values ($1, $2, $3, 'donor', null, false, true, null),
                ($4, $2, $5, 'staff', 'development', false, true, null),
                ($6, $2, $7, 'donor', null, false, false, now())`,
        [
          donorBMembership,
          id.TA,
          donorBUser,
          donorAStaffMembership,
          id.UDON,
          revokedDonorMembership,
          revokedDonorUser,
        ],
      );
      await db.query(
        `insert into public.parties (id, tenant_id, display_name)
         values ($1, $2, 'Drew Donor'), ($3, $2, 'Donor B')`,
        [partyA, id.TA, partyB],
      );
      await db.query(
        `insert into public.account_links (tenant_id, user_id, party_id, linked_via)
         values ($1, $2, $3, 'invitation'), ($1, $4, $5, 'invitation')`,
        [id.TA, id.UDON, partyA, donorBUser, partyB],
      );
      await db.query(
        `insert into public.donors (id, tenant_id, party_id, profile_id, name, email)
         values ($1, $2, $3, $4, 'Drew Donor', 'udon@acc2675.test'),
                ($5, $2, $6, $7, 'Donor B', 'donorb@acc2678.test')`,
        [donorAId, id.TA, partyA, id.UDON, donorBId, partyB, donorBUser],
      );
      await db.query(
        `insert into public.posts (id, tenant_id, content, status, visibility)
         values ($1, $2, 'comment test post', 'published', 'public')`,
        [postId, id.TA],
      );
      await db.query(
        `update public.posts set review_state = 'approved' where id = $1`,
        [postId],
      );

      return {
        donorBUser,
        donorBMembership,
        donorAStaffMembership,
        revokedDonorUser,
        revokedDonorMembership,
        partyA,
        partyB,
        donorAId,
        donorBId,
        postId,
      };
    }

    async function markAssetReady(
      tenantId: string,
      assetId: string,
      hashHex: string,
    ) {
      const gen = randomUUID();
      const masterKey = `${tenantId}/${hashHex}/${gen}`;

      const variants = {
        w320: {
          key: `${masterKey}-w320`,
          width: 320,
          height: 320,
          byte_size: 4096,
          mime_type: "image/webp",
        },
      };

      await db.query(`set local role service_role`);
      await db.query(
        `select public.declare_media_finalize($1::uuid, $2::uuid, $3::text, $4::text, $5::jsonb, 'image/webp', 8192, 512, 512, now())`,
        [tenantId, assetId, hashHex, masterKey, JSON.stringify(variants)],
      );
      await db.query(
        `select public.publish_media_finalize($1::uuid, $2::uuid, $3::text, now(), $4::text)`,
        [tenantId, assetId, hashHex, masterKey],
      );
      await db.query(`reset role`);

      return masterKey;
    }

    async function tx(
      fn: (fx: Awaited<ReturnType<typeof setupDonorFixture>>) => Promise<void>,
    ) {
      await db.query("begin");

      try {
        const fx = await setupDonorFixture();
        await fn(fx);
      } finally {
        await db.query("rollback");
      }
    }

    it("ignores signup raw_user_meta_data.avatar_url and stores NULL on profiles", () =>
      tx(async (fx) => {
        const { rows } = await db.query(
          `select avatar_url from public.profiles where user_id = $1`,
          [fx.donorBUser],
        );

        expect(readOptionalColumn(rows[0], "avatar_url")).toBeNull();
      }));

    it("enforces owner-only read admission, CMS exclusions, comment-author non-leak, and replace/clear PR 1 orphan purge", () =>
      tx(async (fx) => {
        const scopeA = {
          sub: "UDON",
          headers: {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": id.mDonA,
          },
        };

        const scopeB = {
          sub: "DONORB",
          headers: {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": fx.donorBMembership,
          },
        };

        const scopeStaffA = {
          sub: "UADM",
          headers: {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": id.mAdm,
          },
        };

        const scopeOwnerAsStaff = {
          sub: "UDON",
          headers: {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": fx.donorAStaffMembership,
          },
        };

        const scopeTenantB = {
          sub: "UB",
          headers: {
            "x-asym-tenant": id.TB,
            "x-asym-assignment": id.mB,
          },
        };

        const scopeRevoked = {
          sub: "REVDONOR",
          headers: {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": fx.revokedDonorMembership,
          },
        };

        const started1 = await asKeep(
          scopeA,
          `select public.start_donor_avatar_upload(${lit(id.TA)}::uuid, 4096, 'image/webp') as r`,
        );

        expect(started1.code, started1.message).toBeNull();

        const asset1 = readText(readColumn(started1.rows[0], "r", "asset_id"));

        const admitSelf = await as(
          "authenticated",
          scopeA,
          `select public.admit_donor_avatar_finalize(${lit(id.TA)}::uuid, ${lit(asset1)}::uuid)`,
        );

        expect(admitSelf.code, admitSelf.message).toBeNull();

        const admitOther = await as(
          "authenticated",
          scopeB,
          `select public.admit_donor_avatar_finalize(${lit(id.TA)}::uuid, ${lit(asset1)}::uuid)`,
        );

        expect(admitOther.code).toBe("42501");

        const masterKey1 = await markAssetReady(id.TA, asset1, "a".repeat(64));

        const attached1 = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA)}::uuid, ${lit(asset1)}::uuid) as r`,
        );

        expect(attached1.code, attached1.message).toBeNull();
        expect(readColumn(attached1.rows[0], "r", "avatar_url")).toBe(
          `/api/media/${asset1}`,
        );

        const donorBHijack = await as(
          "authenticated",
          scopeB,
          `select public.set_donor_avatar(${lit(id.TA)}::uuid, ${lit(asset1)}::uuid) as r`,
        );

        expect(donorBHijack.code).toBe("42501");

        const ownerRead = await as(
          "authenticated",
          scopeA,
          `select public.resolve_signed_in_media_access(${lit(asset1)}::uuid) as ok`,
        );

        expect(ownerRead.code, ownerRead.message).toBeNull();
        expect(ownerRead.rows[0]).toEqual({ ok: true });

        await db.query("savepoint revoke_owner_t25");
        await db.query(
          `update authz.memberships set is_active = false, revoked_at = now() where id = $1::uuid`,
          [id.mDonA],
        );

        const ownerAfterRevoke = await as(
          "authenticated",
          scopeA,
          `select public.resolve_signed_in_media_access(${lit(asset1)}::uuid) as ok`,
        );

        expect(ownerAfterRevoke.code, ownerAfterRevoke.message).toBeNull();
        expect(ownerAfterRevoke.rows[0]).toEqual({ ok: false });
        await db.query("rollback to savepoint revoke_owner_t25");
        await db.query("release savepoint revoke_owner_t25");

        for (const [label, scope] of [
          ["same-tenant donor B", scopeB],
          ["unrelated staff", scopeStaffA],
          ["owning user acting as staff", scopeOwnerAsStaff],
          ["other tenant", scopeTenantB],
          ["revoked donor", scopeRevoked],
        ] as const) {
          const denied = await as(
            "authenticated",
            scope,
            `select public.resolve_signed_in_media_access(${lit(asset1)}::uuid) as ok`,
          );

          expect(denied.code, label).toBeNull();
          expect(denied.rows[0], label).toEqual({ ok: false });
        }

        const staffMediaAccess = await as(
          "authenticated",
          scopeStaffA,
          `select * from public.resolve_staff_media_access(${lit(asset1)}::uuid)`,
        );

        expect(staffMediaAccess.code, staffMediaAccess.message).toBeNull();
        expect(staffMediaAccess.rows).toEqual([]);

        const cmsDelete = await as(
          "authenticated",
          scopeStaffA,
          `select public.delete_media_asset(${lit(id.TA)}::uuid, ${lit(asset1)}::uuid)`,
        );

        expect(cmsDelete.code).toBe("P0002");

        const cmsContain = await as(
          "authenticated",
          scopeStaffA,
          `select public.contain_media_asset(${lit(id.TA)}::uuid, ${lit(asset1)}::uuid, 'test')`,
        );

        expect(cmsContain.code).toBe("P0002");

        await db.query(
          `insert into public.post_comments (post_id, user_id, content) values ($1, $2, 'hello')`,
          [fx.postId, id.UDON],
        );

        const selfComments = await asCommentAuthors(
          db,
          await as("authenticated", scopeA, commentsForReaderSql(fx.postId)),
          ["user_id", "avatar_url"],
        );

        expect(selfComments.code, selfComments.message).toBeNull();
        expect(selfComments.rows).toEqual([
          { user_id: id.UDON, avatar_url: `/api/media/${asset1}` },
        ]);

        const otherComments = await asCommentAuthors(
          db,
          await as("authenticated", scopeB, commentsForReaderSql(fx.postId)),
          ["user_id", "avatar_url"],
        );

        expect(otherComments.code, otherComments.message).toBeNull();
        expect(otherComments.rows).toEqual([
          { user_id: id.UDON, avatar_url: null },
        ]);

        const liveCheck = await db.query(
          `select private.media_asset_has_live_use($1::uuid, $2::uuid) as live,
                  private.media_asset_has_live_or_unknown_use($1::uuid, $2::uuid) as guarded`,
          [id.TA, asset1],
        );

        expect(liveCheck.rows[0]).toEqual({ live: true, guarded: true });

        const started2 = await asKeep(
          scopeA,
          `select public.start_donor_avatar_upload(${lit(id.TA)}::uuid, 4096, 'image/webp') as r`,
        );

        expect(started2.code, started2.message).toBeNull();

        const asset2 = readText(readColumn(started2.rows[0], "r", "asset_id"));

        await markAssetReady(id.TA, asset2, "b".repeat(64));

        const replaced = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA)}::uuid, ${lit(asset2)}::uuid) as r`,
        );

        expect(replaced.code, replaced.message).toBeNull();
        expect(readColumn(replaced.rows[0], "r", "avatar_url")).toBe(
          `/api/media/${asset2}`,
        );

        const oldAfterReplace = await db.query(
          `select status, deleted_at is not null as has_deleted,
                  private.media_asset_has_live_use($1::uuid, $2::uuid) as live,
                  private.media_asset_has_live_or_unknown_use($1::uuid, $2::uuid) as guarded
             from public.media_assets where id = $2::uuid`,
          [id.TA, asset1],
        );

        expect(oldAfterReplace.rows[0]).toEqual({
          status: "deleted",
          has_deleted: true,
          live: false,
          guarded: false,
        });

        await db.query(
          `update public.media_assets
              set deleted_at = now() - interval '2 hours',
                  purge_after = now() - interval '1 hour'
            where id = $1::uuid`,
          [asset1],
        );
        await db.query(`set local role service_role`);

        const runRes = await db.query(
          `select public.open_media_purge_run(300) as r`,
        );

        const token = readText(
          readColumn(runRes.rows[0], "r", "fencing_token"),
        );

        const claimRes = await db.query(
          `select public.claim_media_generation_purges($1::uuid, 50, null) as r`,
          [token],
        );

        await db.query(`reset role`);

        const claims = readColumn(claimRes.rows[0], "r", "claims");

        if (!Array.isArray(claims)) {
          throw new TypeError("Expected purge claims");
        }

        expect(
          claims.some((c) =>
            readStrings(readColumn(c, "storage_keys")).includes(masterKey1),
          ),
        ).toBe(true);

        const cleared = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA)}::uuid, null) as r`,
        );

        expect(cleared.code, cleared.message).toBeNull();
        expect(readColumn(cleared.rows[0], "r", "avatar_url")).toBeNull();

        const afterClear = await db.query(
          `select a.status, d.avatar_url as donor_avatar, p.avatar_url as profile_avatar
             from public.media_assets a
             join public.donors d on d.id = $2::uuid
             join public.profiles p on p.user_id = $3::uuid
            where a.id = $1::uuid`,
          [asset2, fx.donorAId, id.UDON],
        );

        expect(afterClear.rows[0]).toEqual({
          status: "deleted",
          donor_avatar: null,
          profile_avatar: null,
        });

        await db.query(
          `delete from public.donor_avatar_clears where tenant_id = $1 and donor_id = $2`,
          [id.TA, fx.donorAId],
        );
        const legacyUrl = `https://proj.supabase.co/storage/v1/object/public/profiles/avatars/${id.TA}/${id.UDON}/legacy.webp`;
        await db.query(
          `update public.profiles set avatar_url = $1 where user_id = $2`,
          [legacyUrl, id.UDON],
        );
        await db.query(
          `update public.donors set avatar_url = $1 where id = $2`,
          [legacyUrl, fx.donorAId],
        );

        const authBackfillDenied = await as(
          "authenticated",
          scopeA,
          `select public.start_backfill_donor_avatar(${lit(id.TA)}::uuid, ${lit(fx.donorAId)}::uuid, ${lit(id.UDON)}::uuid, 4096, 'image/webp')`,
        );

        expect(authBackfillDenied.code).toBe("42501");

        await db.query(`set local role service_role`);

        const bfStart = await db.query(
          `select public.start_backfill_donor_avatar($1::uuid, $2::uuid, $3::uuid, 4096, 'image/webp') as r`,
          [id.TA, fx.donorAId, id.UDON],
        );

        await db.query(`reset role`);

        const bfAsset = readText(readColumn(bfStart.rows[0], "r", "asset_id"));

        await markAssetReady(id.TA, bfAsset, "c".repeat(64));

        await db.query(`set local role service_role`);

        const bfAttach1 = await db.query(
          `select public.attach_backfilled_donor_avatar($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text) as r`,
          [id.TA, fx.donorAId, id.UDON, bfAsset, legacyUrl],
        );

        const bfAttach2 = await db.query(
          `select public.attach_backfilled_donor_avatar($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text) as r`,
          [id.TA, fx.donorAId, id.UDON, bfAsset, legacyUrl],
        );

        await db.query(`reset role`);
        expect(readColumn(bfAttach1.rows[0], "r")).toEqual({
          outcome: "migrated",
          asset_id: bfAsset,
          avatar_url: `/api/media/${bfAsset}`,
        });
        expect(readColumn(bfAttach2.rows[0], "r", "outcome")).toBe(
          "skipped_changed",
        );
      }));

    it("enforces Fix Round 1 notes 1, 4, 5, 6, 9, and 10 on the stacked WP4b + PR 2a schema", () =>
      tx(async (fx) => {
        const scopeA = {
          sub: "UDON",
          headers: {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": id.mDonA,
          },
        };

        const scopeStaffA = {
          sub: "UADM",
          headers: {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": id.mAdm,
          },
        };

        const scopeCareA = {
          sub: "UFC",
          headers: {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": id.mCare,
          },
        };

        const privs = await db.query(
          `select has_table_privilege('tenant_guard', 'public.donor_avatar_uploads', 'SELECT') as can_select,
                  has_table_privilege('tenant_guard', 'public.donor_avatar_uploads', 'INSERT') as can_insert,
                  has_table_privilege('tenant_guard', 'public.donor_avatar_uploads', 'UPDATE') as can_update`,
        );

        expect(privs.rows[0]).toEqual({
          can_select: true,
          can_insert: false,
          can_update: false,
        });

        const careStart = await asKeep(
          scopeCareA,
          `select public.start_care_media_upload(${lit(id.TA)}::uuid, 'care-thread', 128, 'image/png') as asset`,
        );

        expect(careStart.code, careStart.message).toBeNull();
        const careAsset = String(readColumn(careStart.rows[0], "asset"));
        await markAssetReady(id.TA, careAsset, "d".repeat(64));

        const careParty = randomUUID();
        const careMissionary = randomUUID();
        const careLegal = randomUUID();
        await db.query(
          `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
           values ($1, $2, 'Care Entity', 'US', 'usd', 'Care Entity')`,
          [careLegal, id.TA],
        );
        await db.query(
          `insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Care Worker')`,
          [careParty, id.TA],
        );
        await db.query(
          `insert into public.missionaries (id, tenant_id, legal_entity_id, party_id) values ($1, $2, $3, $4)`,
          [careMissionary, id.TA, careLegal, careParty],
        );
        const careActivity = randomUUID();
        await db.query(
          `insert into public.member_care_activities (id, tenant_id, missionary_id, author_user_id, author_name_snapshot, type, title, description)
           values ($1, $2, $3, $4, 'Care Staff', 'check_in', 'Check-in', $5)`,
          [
            careActivity,
            id.TA,
            careMissionary,
            id.UFC,
            JSON.stringify({
              type: "doc",
              content: [
                { type: "image", attrs: { src: `/api/media/${careAsset}` } },
              ],
            }),
          ],
        );

        const careLive = await db.query(
          `select private.media_asset_has_live_use($1::uuid, $2::uuid) as live,
                  private.media_asset_has_live_or_unknown_use($1::uuid, $2::uuid) as guarded`,
          [id.TA, careAsset],
        );

        expect(careLive.rows[0]).toEqual({ live: true, guarded: true });
        expect(
          (
            await as(
              "authenticated",
              scopeStaffA,
              `select * from public.resolve_staff_media_access(${lit(careAsset)}::uuid)`,
            )
          ).rows,
        ).toEqual([]);
        expect(
          (
            await asKeep(
              scopeCareA,
              `select public.resolve_signed_in_media_access(${lit(careAsset)}::uuid) as ok`,
            )
          ).rows[0]?.ok,
        ).toBe(true);
        expect(
          (
            await asKeep(
              scopeStaffA,
              `select public.resolve_signed_in_media_access(${lit(careAsset)}::uuid) as ok`,
            )
          ).rows[0]?.ok,
        ).toBe(false);
        expect(
          (
            await asKeep(
              scopeA,
              `select public.resolve_signed_in_media_access(${lit(careAsset)}::uuid) as ok`,
            )
          ).rows[0]?.ok,
        ).toBe(false);

        const startedA = await asKeep(
          scopeA,
          `select public.start_donor_avatar_upload(${lit(id.TA)}::uuid, 4096, 'image/webp') as r`,
        );

        expect(startedA.code, startedA.message).toBeNull();

        const assetA = readText(readColumn(startedA.rows[0], "r", "asset_id"));

        await markAssetReady(id.TA, assetA, "e".repeat(64));

        const attachedA = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA)}::uuid, ${lit(assetA)}::uuid) as r`,
        );

        expect(attachedA.code, attachedA.message).toBeNull();

        const profAfterA = await db.query(
          `select p.avatar_url as profile_avatar, d.avatar_url as donor_avatar
             from public.profiles p
             join public.donors d on d.id = $2::uuid
            where p.user_id = $1::uuid`,
          [id.UDON, fx.donorAId],
        );

        expect(profAfterA.rows[0]).toEqual({
          profile_avatar: null,
          donor_avatar: `/api/media/${assetA}`,
        });

        await db.query(
          `insert into public.post_comments (post_id, user_id, content) values ($1, $2, 'self comment')`,
          [fx.postId, id.UDON],
        );

        const selfComment = await asCommentAuthors(
          db,
          await as("authenticated", scopeA, commentsForReaderSql(fx.postId)),
          ["user_id", "avatar_url"],
        );

        expect(selfComment.rows).toEqual([
          { user_id: id.UDON, avatar_url: `/api/media/${assetA}` },
        ]);

        const partyBTenantB = randomUUID();
        const donorBTenantB = randomUUID();
        await db.query(
          `insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Drew in B')`,
          [partyBTenantB, id.TB],
        );
        await db.query(
          `insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')`,
          [id.TB, id.UDON, partyBTenantB],
        );
        await db.query(
          `insert into public.donors (id, tenant_id, party_id, profile_id, name, email) values ($1, $2, $3, $4, 'Drew in B', 'udon@acc2675.test')`,
          [donorBTenantB, id.TB, partyBTenantB, id.UDON],
        );

        const scopeUdonB = {
          sub: "UDON",
          headers: {
            "x-asym-tenant": id.TB,
            "x-asym-assignment": id.mDonB,
          },
        };

        const startedInB = await asKeep(
          scopeUdonB,
          `select public.start_donor_avatar_upload(${lit(id.TB)}::uuid, 4096, 'image/webp') as r`,
        );

        expect(startedInB.code, startedInB.message).toBeNull();

        const assetInB = readText(
          readColumn(startedInB.rows[0], "r", "asset_id"),
        );

        await markAssetReady(id.TB, assetInB, "f".repeat(64));

        const attachedInB = await asKeep(
          scopeUdonB,
          `select public.set_donor_avatar(${lit(id.TB)}::uuid, ${lit(assetInB)}::uuid) as r`,
        );

        expect(attachedInB.code, attachedInB.message).toBeNull();
        expect(
          readOptionalColumn(
            (
              await db.query(
                `select avatar_url from public.profiles where user_id = $1::uuid`,
                [id.UDON],
              )
            ).rows[0],
            "avatar_url",
          ),
        ).toBeNull();
        expect(
          (
            await as(
              "authenticated",
              scopeA,
              `select public.resolve_signed_in_media_access(${lit(assetA)}::uuid) as ok`,
            )
          ).rows[0],
        ).toEqual({ ok: true });
        expect(
          (
            await as(
              "authenticated",
              scopeUdonB,
              `select public.resolve_signed_in_media_access(${lit(assetInB)}::uuid) as ok`,
            )
          ).rows[0],
        ).toEqual({ ok: true });

        const login2User = randomUUID();
        const login2Membership = randomUUID();
        id.LOGIN2 = login2User;
        await db.query(
          `insert into auth.users (id, email, raw_user_meta_data, aud, role)
           values ($1, 'login2@acc2678.test', '{}'::jsonb, 'authenticated', 'authenticated')`,
          [login2User],
        );
        await db.query(`delete from authz.memberships where user_id = $1`, [
          login2User,
        ]);
        await db.query(
          `insert into authz.memberships (id, tenant_id, user_id, role, staff_role, is_tenant_admin, is_active, revoked_at)
           values ($1, $2, $3, 'donor', null, false, true, null)`,
          [login2Membership, id.TA, login2User],
        );
        await db.query(
          `insert into public.account_links (tenant_id, user_id, party_id, linked_via)
           values ($1, $2, $3, 'invitation')`,
          [id.TA, login2User, fx.partyA],
        );

        const scopeLogin2 = {
          sub: "LOGIN2",
          headers: {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": login2Membership,
          },
        };

        const startedLogin2 = await asKeep(
          scopeLogin2,
          `select public.start_donor_avatar_upload(${lit(id.TA)}::uuid, 4096, 'image/webp') as r`,
        );

        expect(startedLogin2.code, startedLogin2.message).toBeNull();

        const assetLogin2 = readText(
          readColumn(startedLogin2.rows[0], "r", "asset_id"),
        );

        await markAssetReady(id.TA, assetLogin2, "1".repeat(64));

        const attachedLogin2 = await asKeep(
          scopeLogin2,
          `select public.set_donor_avatar(${lit(id.TA)}::uuid, ${lit(assetLogin2)}::uuid) as r`,
        );

        expect(attachedLogin2.code, attachedLogin2.message).toBeNull();

        const clearedA = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA)}::uuid, null) as r`,
        );

        expect(clearedA.code, clearedA.message).toBeNull();

        const login2State = await db.query(
          `select a.status, da.is_current
             from public.media_assets a
             join public.donor_avatar_uploads da on da.tenant_id = a.tenant_id and da.asset_id = a.id
            where a.id = $1::uuid`,
          [assetLogin2],
        );

        expect(login2State.rows[0]).toEqual({
          status: "ready",
          is_current: true,
        });
        expect(
          (
            await as(
              "authenticated",
              scopeLogin2,
              `select public.resolve_signed_in_media_access(${lit(assetLogin2)}::uuid) as ok`,
            )
          ).rows[0],
        ).toEqual({ ok: true });
        expect(
          (
            await as(
              "authenticated",
              scopeA,
              `select public.resolve_signed_in_media_access(${lit(assetLogin2)}::uuid) as ok`,
            )
          ).rows[0],
        ).toEqual({ ok: false });

        await db.query(`set local role service_role`);

        const bfStartOrphan = await db.query(
          `select public.start_backfill_donor_avatar($1::uuid, $2::uuid, $3::uuid, 4096, 'image/webp') as r`,
          [id.TA, fx.donorAId, id.UDON],
        );

        const bfStartDiscard = await db.query(
          `select public.start_backfill_donor_avatar($1::uuid, $2::uuid, $3::uuid, 4096, 'image/webp') as r`,
          [id.TA, fx.donorAId, id.UDON],
        );

        await db.query(`reset role`);

        const orphanAsset = readText(
          readColumn(bfStartOrphan.rows[0], "r", "asset_id"),
        );

        const discardAsset = readText(
          readColumn(bfStartDiscard.rows[0], "r", "asset_id"),
        );

        await markAssetReady(id.TA, orphanAsset, "2".repeat(64));
        await markAssetReady(id.TA, discardAsset, "3".repeat(64));

        await db.query(`set local role service_role`);

        const skippedRes = await db.query(
          `select public.attach_backfilled_donor_avatar($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text) as r`,
          [
            id.TA,
            fx.donorAId,
            id.UDON,
            orphanAsset,
            "https://proj.supabase.co/storage/v1/object/public/profiles/avatars/stale.webp",
          ],
        );

        const discardRes = await db.query(
          `select public.discard_backfilled_donor_avatar($1::uuid, $2::uuid, $3::uuid, $4::uuid) as r`,
          [id.TA, fx.donorAId, id.UDON, discardAsset],
        );

        await db.query(`reset role`);
        expect(readColumn(skippedRes.rows[0], "r", "outcome")).toBe(
          "skipped_changed",
        );
        expect(readColumn(discardRes.rows[0], "r", "outcome")).toBe(
          "discarded",
        );

        const cleanedRows = await db.query<{
          id: string;
          status: string;
          delayed: boolean | null;
        }>(
          `select id, status, purge_after >= deleted_at + interval '35 days' as delayed
             from public.media_assets
            where id = any($1::uuid[])
            order by id`,
          [[orphanAsset, discardAsset]],
        );

        expect(cleanedRows.rows).toHaveLength(2);

        for (const row of cleanedRows.rows) {
          expect(row.status).toBe("deleted");
          expect(row.delayed).toBe(true);
        }

        const siteId = randomUUID();
        const pageDocId = randomUUID();
        const pageVerId = randomUUID();
        await db.query(
          `insert into public.sites (id, tenant_id, name, is_default, status)
           values ($1, $2, 'Publish Site', false, 'active')`,
          [siteId, id.TA],
        );

        const intentRes = await asKeep(
          scopeStaffA,
          `select public.request_site_publish(
            ${lit(id.TA)}::uuid,
            ${lit(siteId)}::uuid,
            ${lit(pageDocId)}::uuid,
            ${lit(pageVerId)}::uuid,
            'donor-avatar-check',
            'standard',
            null::uuid,
            null::uuid,
            '{}'::uuid[],
            '{}'::uuid[],
            null::uuid,
            null::timestamptz,
            'listed',
            'en'
          ) as r`,
        );

        expect(intentRes.code, intentRes.message).toBeNull();

        const intentId = readText(
          readColumn(intentRes.rows[0], "r", "intent_id"),
        );

        async function asServiceDetail(sql: string) {
          await db.query("savepoint mp2a_svc_detail");

          try {
            await db.query("set local role service_role");
            await db.query(
              `select set_config('request.jwt.claims', '{"role":"service_role"}', true),
                      set_config('request.jwt.claim.sub', '', true),
                      set_config('request.headers', '{}', true)`,
            );
            const res = await db.query(sql);
            await db.query("rollback to savepoint mp2a_svc_detail");
            await db.query("release savepoint mp2a_svc_detail");

            return {
              rows: res.rows,
              code: null,
              hint: null,
              message: "",
            };
          } catch (error) {
            await db.query("rollback to savepoint mp2a_svc_detail");
            await db.query("release savepoint mp2a_svc_detail");

            const err = readPgFailure(error);

            return {
              rows: [],
              code: err.code ?? "ERR",
              hint: err.hint ?? null,
              message: err.message ?? "",
            };
          }
        }

        const publishDonorRes = await asServiceDetail(
          `select public.fulfil_site_publish(
            ${lit(intentId)}::uuid,
            ${lit(pageDocId)}::uuid,
            ${lit(pageVerId)}::uuid,
            'donor-avatar-check',
            '{"title":"Donor Avatar","blocks":[]}'::jsonb,
            array[${lit(assetLogin2)}::uuid],
            '{}'::uuid[],
            '{}'::uuid[],
            null::uuid,
            null::timestamptz,
            null::jsonb,
            ${lit("4".repeat(64))}
          ) as r`,
        );

        expect(publishDonorRes.code).toBe("42501");
        expect(publishDonorRes.hint).toBe("media_asset_unavailable");

        const publishCareRes = await asServiceDetail(
          `select public.fulfil_site_publish(
            ${lit(intentId)}::uuid,
            ${lit(pageDocId)}::uuid,
            ${lit(pageVerId)}::uuid,
            'donor-avatar-check',
            '{"title":"Care Media","blocks":[]}'::jsonb,
            array[${lit(careAsset)}::uuid],
            '{}'::uuid[],
            '{}'::uuid[],
            null::uuid,
            null::timestamptz,
            null::jsonb,
            ${lit("5".repeat(64))}
          ) as r`,
        );

        expect(publishCareRes.code).toBe("42501");
        expect(publishCareRes.hint).toBe("media_asset_unavailable");

        const ordinaryAsset = randomUUID();
        await db.query(
          `insert into public.media_assets (
             id, tenant_id, status, declared_byte_size, declared_mime_type,
             mime_type, content_hash, master_key, byte_size, width, height, created_by
           ) values (
             $1, $2, 'ready', 1024, 'image/webp', 'image/webp', $3, 'k-ord', 1024, 640, 480, $4
           )`,
          [ordinaryAsset, id.TA, "6".repeat(64), id.UADM],
        );

        const publishOrdinaryRes = await asKeep(
          scopeStaffA,
          `select public.request_site_publish(
            ${lit(id.TA)}::uuid,
            ${lit(siteId)}::uuid,
            ${lit(pageDocId)}::uuid,
            ${lit(pageVerId)}::uuid,
            'ordinary-media-check',
            'standard',
            null::uuid,
            null::uuid,
            '{}'::uuid[],
            '{}'::uuid[],
            null::uuid,
            null::timestamptz,
            'listed',
            'en'
          ) as r`,
        );

        expect(publishOrdinaryRes.code, publishOrdinaryRes.message).toBeNull();

        const ordIntentId = readText(
          readColumn(publishOrdinaryRes.rows[0], "r", "intent_id"),
        );

        const confirmed = await asKeep(
          scopeStaffA,
          confirmPicture(id.TA, siteId, ordinaryAsset),
        );

        expect(confirmed.code, confirmed.message).toBeNull();

        await db.query("savepoint mp2a_pub_ord");
        await db.query("set local role service_role");

        const fulfilOrdinary = await db.query(
          `select public.fulfil_site_publish(
            ${lit(ordIntentId)}::uuid,
            ${lit(pageDocId)}::uuid,
            ${lit(pageVerId)}::uuid,
            'ordinary-media-check',
            '{"title":"Ordinary","blocks":[]}'::jsonb,
            array[${lit(ordinaryAsset)}::uuid],
            '{}'::uuid[],
            '{}'::uuid[],
            null::uuid,
            null::timestamptz,
            null::jsonb,
            ${lit("7".repeat(64))}
          ) as r`,
        );

        expect(fulfilOrdinary.rows).toHaveLength(1);
        await db.query("reset role");
        expect(
          (
            await db.query(
              `select id from public.media_uses where asset_id = $1::uuid and release_id is not null`,
              [ordinaryAsset],
            )
          ).rowCount,
        ).toBe(1);
        await db.query("rollback to savepoint mp2a_pub_ord");
        await db.query("release savepoint mp2a_pub_ord");

        expect(
          (
            await db.query(
              `select id from public.media_uses where asset_id = any($1::uuid[]) and release_id is not null`,
              [[assetLogin2, careAsset]],
            )
          ).rowCount,
        ).toBe(0);
      }));

    it("enforces Round 2 fixes T1/T8, T2, T21, and T22 (backfill precedence, per-tenant clear, orphan sweep, and tab-safe replace)", () =>
      tx(async (fx) => {
        const scopeA = {
          sub: "UDON",
          headers: {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": id.mDonA,
          },
        };

        await db.query(
          `delete from public.donor_avatar_clears where tenant_id = $1 and donor_id = $2`,
          [id.TA, fx.donorAId],
        );
        const legacyUrl = `https://proj.supabase.co/storage/v1/object/public/profiles/avatars/${id.TA}/${id.UDON}/legacy.webp`;
        const partyB = randomUUID();
        const donorB = randomUUID();
        await db.query(
          `insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Drew Donor B')`,
          [partyB, id.TB],
        );
        await db.query(
          `insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')`,
          [id.TB, id.UDON, partyB],
        );
        await db.query(
          `insert into public.donors (id, tenant_id, party_id, email, avatar_url) values ($1, $2, $3, 'drew-b@example.test', $4)`,
          [donorB, id.TB, partyB, legacyUrl],
        );
        await db.query(
          `update public.profiles set avatar_url = $1 where user_id = $2`,
          [legacyUrl, id.UDON],
        );
        await db.query(
          `update public.donors set avatar_url = $1 where tenant_id = $2 and id = $3`,
          [legacyUrl, id.TA, fx.donorAId],
        );

        const tab1Start = await asKeep(
          scopeA,
          `select public.start_donor_avatar_upload(${lit(id.TA)}::uuid, 4096, 'image/webp') as r`,
        );

        expect(tab1Start.code, tab1Start.message).toBeNull();

        const tab1Asset = readText(
          readColumn(tab1Start.rows[0], "r", "asset_id"),
        );

        await markAssetReady(id.TA, tab1Asset, "a".repeat(64));

        const tab1Set = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA)}::uuid, ${lit(tab1Asset)}::uuid) as r`,
        );

        expect(tab1Set.code, tab1Set.message).toBeNull();

        await db.query("set local role service_role");

        const backfillStart = await db.query(
          `select public.start_backfill_donor_avatar($1::uuid, $2::uuid, $3::uuid, 4096, 'image/webp') as r`,
          [id.TA, fx.donorAId, id.UDON],
        );

        await db.query("reset role");

        const backfillAsset = readText(
          readColumn(backfillStart.rows[0], "r", "asset_id"),
        );

        await markAssetReady(id.TA, backfillAsset, "b".repeat(64));

        await db.query("savepoint mp2a_t1_backfill");
        await db.query("set local role service_role");

        const staleAttach = await db.query(
          `select public.attach_backfilled_donor_avatar($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text) as r`,
          [id.TA, fx.donorAId, id.UDON, backfillAsset, legacyUrl],
        );

        await db.query("reset role");
        expect(readColumn(staleAttach.rows[0], "r", "outcome")).toBe(
          "skipped_changed",
        );
        expect(
          (
            await db.query(
              `select is_current from public.donor_avatar_uploads where asset_id = $1::uuid`,
              [tab1Asset],
            )
          ).rows[0],
        ).toEqual({ is_current: true });
        expect(
          (
            await db.query(
              `select status from public.media_assets where id = $1::uuid`,
              [backfillAsset],
            )
          ).rows[0],
        ).toEqual({ status: "deleted" });
        await db.query("release savepoint mp2a_t1_backfill");

        const tab2Start = await asKeep(
          scopeA,
          `select public.start_donor_avatar_upload(${lit(id.TA)}::uuid, 4096, 'image/webp') as r`,
        );

        const tab2Asset = readText(
          readColumn(tab2Start.rows[0], "r", "asset_id"),
        );

        await markAssetReady(id.TA, tab2Asset, "c".repeat(64));

        const tab3Start = await asKeep(
          scopeA,
          `select public.start_donor_avatar_upload(${lit(id.TA)}::uuid, 4096, 'image/webp') as r`,
        );

        const tab3Asset = readText(
          readColumn(tab3Start.rows[0], "r", "asset_id"),
        );

        await markAssetReady(id.TA, tab3Asset, "d".repeat(64));

        const tab3Set = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA)}::uuid, ${lit(tab3Asset)}::uuid) as r`,
        );

        expect(tab3Set.code, tab3Set.message).toBeNull();
        expect(
          (
            await db.query(
              `select id, status from public.media_assets where id = any($1::uuid[]) order by id`,
              [[tab1Asset, tab2Asset, tab3Asset]],
            )
          ).rows,
        ).toEqual(
          [
            { id: tab1Asset, status: "deleted" },
            { id: tab2Asset, status: "ready" },
            { id: tab3Asset, status: "ready" },
          ].sort((a, b) => a.id.localeCompare(b.id)),
        );

        await db.query(
          `update public.media_assets set updated_at = now() - interval '25 hours' where id = $1::uuid`,
          [tab2Asset],
        );
        await db.query("savepoint mp2a_t21_sweep");
        await db.query("set local role service_role");

        const runRow = await db.query(
          `select public.open_media_purge_run(60) as r`,
        );

        const fencingToken = readText(
          readColumn(runRow.rows[0], "r", "fencing_token"),
        );

        await db.query(
          `select public.fail_abandoned_media_uploads($1::uuid, 100)`,
          [fencingToken],
        );
        await db.query("reset role");
        expect(
          (
            await db.query(
              `select status from public.media_assets where id = $1::uuid`,
              [tab2Asset],
            )
          ).rows[0],
        ).toEqual({ status: "deleted" });
        expect(
          (
            await db.query(
              `select status from public.media_assets where id = $1::uuid`,
              [tab3Asset],
            )
          ).rows[0],
        ).toEqual({ status: "ready" });
        await db.query("release savepoint mp2a_t21_sweep");

        await db.query("savepoint mp2a_t28_null_donor_fallback");
        await db.query(
          `update public.donors set avatar_url = null where tenant_id = $1::uuid and id = $2::uuid`,
          [id.TB, fx.donorBId],
        );

        const clearWithNullFallback = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA)}::uuid, null::uuid) as r`,
        );

        expect(
          clearWithNullFallback.code,
          clearWithNullFallback.message,
        ).toBeNull();
        expect(
          (
            await db.query(
              `select avatar_url from public.profiles where user_id = $1::uuid`,
              [id.UDON],
            )
          ).rows[0],
        ).toEqual({ avatar_url: legacyUrl });
        await db.query("rollback to savepoint mp2a_t28_null_donor_fallback");
        await db.query("release savepoint mp2a_t28_null_donor_fallback");

        const clearA = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA)}::uuid, null::uuid) as r`,
        );

        expect(clearA.code, clearA.message).toBeNull();
        expect(
          (
            await db.query(
              `select avatar_url from public.profiles where user_id = $1::uuid`,
              [id.UDON],
            )
          ).rows[0],
        ).toEqual({ avatar_url: legacyUrl });
        expect(
          (
            await db.query(
              `select tenant_id, donor_id, user_id from public.donor_avatar_clears where tenant_id = $1::uuid and donor_id = $2::uuid and user_id = $3::uuid`,
              [id.TA, fx.donorAId, id.UDON],
            )
          ).rowCount,
        ).toBe(1);

        await db.query(
          `insert into public.post_comments (post_id, user_id, content) values ($1, $2, 'cleared-comment')`,
          [fx.postId, id.UDON],
        );

        const selfClearedComment = await asCommentAuthors(
          db,
          await as("authenticated", scopeA, commentsForReaderSql(fx.postId)),
          ["user_id", "avatar_url"],
        );

        expect(selfClearedComment.code, selfClearedComment.message).toBeNull();
        expect(selfClearedComment.rows).toEqual([
          { user_id: id.UDON, avatar_url: null },
        ]);

        await db.query("set local role service_role");

        const backfillAfterClearStart = await db.query(
          `select public.start_backfill_donor_avatar($1::uuid, $2::uuid, $3::uuid, 4096, 'image/webp') as r`,
          [id.TA, fx.donorAId, id.UDON],
        );

        await db.query("reset role");

        const backfillAfterClearAsset = readText(
          readColumn(backfillAfterClearStart.rows[0], "r", "asset_id"),
        );

        await markAssetReady(id.TA, backfillAfterClearAsset, "e".repeat(64));
        await db.query("savepoint mp2a_t2_clear_backfill");
        await db.query("set local role service_role");

        const attachAfterClear = await db.query(
          `select public.attach_backfilled_donor_avatar($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text) as r`,
          [id.TA, fx.donorAId, id.UDON, backfillAfterClearAsset, legacyUrl],
        );

        await db.query("reset role");
        expect(readColumn(attachAfterClear.rows[0], "r", "outcome")).toBe(
          "skipped_changed",
        );
        expect(
          (
            await db.query(
              `select status from public.media_assets where id = $1::uuid`,
              [backfillAfterClearAsset],
            )
          ).rows[0],
        ).toEqual({ status: "deleted" });
        await db.query("release savepoint mp2a_t2_clear_backfill");
      }));

    it("serializes discard_backfilled_donor_avatar behind a concurrent attach_backfilled_donor_avatar commit (T23)", async () => {
      const tId = randomUUID();
      const uId = randomUUID();
      const pId = randomUUID();
      const dId = randomUUID();
      const legacyUrl = `https://proj.supabase.co/storage/v1/object/public/profiles/avatars/${tId}/${uId}/race.webp`;
      const db1 = new Client({ connectionString: ADMIN_URL });
      const db2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([db1.connect(), db2.connect()]);
      let assetId = "";

      try {
        await db.query(
          `insert into public.tenants (id, name, slug) values ($1, 'T23 Race', $2)`,
          [tId, `t23-${tId.slice(0, 8)}`],
        );
        await db.query(`insert into auth.users (id) values ($1)`, [uId]);
        await db.query(`delete from authz.memberships where user_id = $1`, [
          uId,
        ]);
        await db.query(
          `insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Race Donor')`,
          [pId, tId],
        );
        await db.query(
          `insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')`,
          [tId, uId, pId],
        );
        await db.query(
          `insert into public.donors (id, tenant_id, party_id, email, avatar_url) values ($1, $2, $3, 'race@example.test', $4)`,
          [dId, tId, pId, legacyUrl],
        );
        await db.query(
          `update public.profiles set avatar_url = $1 where user_id = $2`,
          [legacyUrl, uId],
        );

        await db.query("begin");
        await db.query("set local role service_role");

        const started = await db.query(
          `select public.start_backfill_donor_avatar($1::uuid, $2::uuid, $3::uuid, 4096, 'image/webp') as r`,
          [tId, dId, uId],
        );

        assetId = readText(readColumn(started.rows[0], "r", "asset_id"));
        await db.query("reset role");
        await markAssetReady(tId, assetId, "f".repeat(64));
        await db.query("commit");

        await db1.query("begin");
        await db1.query("set local role service_role");

        const attachRes = await db1.query(
          `select public.attach_backfilled_donor_avatar($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text) as r`,
          [tId, dId, uId, assetId, legacyUrl],
        );

        expect(readColumn(attachRes.rows[0], "r", "outcome")).toBe("migrated");

        await db2.query("begin");
        await db2.query("set local role service_role");

        const discardPromise = db2.query(
          `select public.discard_backfilled_donor_avatar($1::uuid, $2::uuid, $3::uuid, $4::uuid) as r`,
          [tId, dId, uId, assetId],
        );

        await new Promise((resolve) => {
          setTimeout(resolve, 150);
        });
        await db1.query("commit");

        const discardRes = await discardPromise;
        await db2.query("commit");
        expect(readColumn(discardRes.rows[0], "r", "outcome")).toBe(
          "unchanged",
        );
        expect(
          (
            await db.query(
              `select status from public.media_assets where id = $1::uuid`,
              [assetId],
            )
          ).rows[0],
        ).toEqual({ status: "ready" });
        expect(
          (
            await db.query(
              `select is_current from public.donor_avatar_uploads where asset_id = $1::uuid`,
              [assetId],
            )
          ).rows[0],
        ).toEqual({ is_current: true });
      } finally {
        await db1.query("rollback").catch(() => undefined);
        await db2.query("rollback").catch(() => undefined);
        await Promise.all([
          db1.end().catch(() => undefined),
          db2.end().catch(() => undefined),
        ]);
        await db.query(`delete from public.media_uses where tenant_id = $1`, [
          tId,
        ]);
        await db.query(
          `delete from public.donor_avatar_uploads where tenant_id = $1`,
          [tId],
        );
        await db
          .query(
            `delete from public.donor_avatar_clears where tenant_id = $1`,
            [tId],
          )
          .catch(() => undefined);
        await db.query(
          `delete from public.media_storage_generations where tenant_id = $1`,
          [tId],
        );
        await db.query(`delete from public.media_assets where tenant_id = $1`, [
          tId,
        ]);
        await db.query(`delete from public.donors where tenant_id = $1`, [tId]);
        await db.query(
          `delete from public.account_links where tenant_id = $1`,
          [tId],
        );
        await db.query(`delete from public.parties where tenant_id = $1`, [
          tId,
        ]);
        await db.query(
          `delete from public.profiles where user_id = $1 or id = $1`,
          [uId],
        );
        await db.query(`delete from auth.users where id = $1`, [uId]);
        await db.query(`delete from public.tenants where id = $1`, [tId]);
      }
    });

    it("scopes donor-avatar orphan retirement to p_disposable_tenant_id without retiring another tenant's stale donor avatar", () =>
      tx(async (fx) => {
        const partyB = randomUUID();
        const donorB = randomUUID();
        await db.query(
          `insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Scoped Donor B')`,
          [partyB, id.TB],
        );
        await db.query(
          `insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')`,
          [id.TB, id.UDON, partyB],
        );
        await db.query(
          `insert into public.donors (id, tenant_id, party_id, email) values ($1, $2, $3, 'scoped-b@example.test')`,
          [donorB, id.TB, partyB],
        );

        await db.query("set local role service_role");

        const startA = await db.query(
          `select public.start_backfill_donor_avatar($1::uuid, $2::uuid, $3::uuid, 4096, 'image/webp') as r`,
          [id.TA, fx.donorAId, id.UDON],
        );

        const startB = await db.query(
          `select public.start_backfill_donor_avatar($1::uuid, $2::uuid, $3::uuid, 4096, 'image/webp') as r`,
          [id.TB, donorB, id.UDON],
        );

        await db.query("reset role");

        const assetA = readText(readColumn(startA.rows[0], "r", "asset_id"));

        const assetB = readText(readColumn(startB.rows[0], "r", "asset_id"));

        await markAssetReady(id.TA, assetA, "e".repeat(64));
        await markAssetReady(id.TB, assetB, "f".repeat(64));
        await db.query(
          `update public.media_assets set updated_at = now() - interval '25 hours' where id = any($1::uuid[])`,
          [[assetA, assetB]],
        );

        await db.query("set local role service_role");

        const runRow = await db.query(
          `select public.open_media_purge_run(60) as r`,
        );

        const fencingToken = readText(
          readColumn(runRow.rows[0], "r", "fencing_token"),
        );

        await db.query(
          `select public.fail_abandoned_media_uploads($1::uuid, 100, $2::uuid)`,
          [fencingToken, id.TA],
        );
        await db.query("reset role");

        const assetStates = (
          await db.query<{ id: string; status: string }>(
            `select id, status from public.media_assets where id = any($1::uuid[])`,
            [[assetA, assetB]],
          )
        ).rows;

        expect(
          Object.fromEntries(assetStates.map((r) => [r.id, r.status])),
        ).toEqual({
          [assetA]: "deleted",
          [assetB]: "ready",
        });

        const detachedStates = (
          await db.query<{ asset_id: string; detached: boolean }>(
            `select asset_id, detached_at is not null as detached from public.donor_avatar_uploads where asset_id = any($1::uuid[])`,
            [[assetA, assetB]],
          )
        ).rows;

        expect(
          Object.fromEntries(
            detachedStates.map((r) => [r.asset_id, r.detached]),
          ),
        ).toEqual({
          [assetA]: true,
          [assetB]: false,
        });
      }));
  },
);
