import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";
import { fixtureSessionId } from "../shared/provider-session";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const lit = (v: string) => `'${v.replaceAll("'", "''")}'`;

describe.skipIf(!ADMIN_URL)(
  "AL-2678 Media Purge PR 2a: donor avatar custody (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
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
          id[caller.sub]!,
        );
        await db.query("set local role authenticated");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              session_id: sessionId,
              sub: id[caller.sub]!,
              role: "authenticated",
            }),
            JSON.stringify(caller.headers),
          ],
        );
        const r = await db.query(sql);
        await db.query("reset role");
        await db.query("release savepoint mp2a_keep");
        return {
          rows: r.rows as Record<string, unknown>[],
          code: null,
          message: "",
        };
      } catch (e) {
        const err = e as { code?: string; message?: string };
        await db.query("rollback to savepoint mp2a_keep");
        return {
          rows: [],
          code: err.code ?? "?",
          message: err.message ?? String(e),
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
        expect(rows[0]?.avatar_url).toBeNull();
      }));

    it("enforces owner-only read admission, CMS exclusions, comment-author non-leak, and replace/clear PR 1 orphan purge", () =>
      tx(async (fx) => {
        const scopeA = {
          sub: "UDON",
          headers: {
            "x-asym-tenant": id.TA!,
            "x-asym-assignment": id.mDonA!,
          },
        };
        const scopeB = {
          sub: "DONORB",
          headers: {
            "x-asym-tenant": id.TA!,
            "x-asym-assignment": fx.donorBMembership,
          },
        };
        const scopeStaffA = {
          sub: "UADM",
          headers: {
            "x-asym-tenant": id.TA!,
            "x-asym-assignment": id.mAdm!,
          },
        };
        const scopeOwnerAsStaff = {
          sub: "UDON",
          headers: {
            "x-asym-tenant": id.TA!,
            "x-asym-assignment": fx.donorAStaffMembership,
          },
        };
        const scopeTenantB = {
          sub: "UB",
          headers: {
            "x-asym-tenant": id.TB!,
            "x-asym-assignment": id.mB!,
          },
        };
        const scopeRevoked = {
          sub: "REVDONOR",
          headers: {
            "x-asym-tenant": id.TA!,
            "x-asym-assignment": fx.revokedDonorMembership,
          },
        };

        const started1 = await asKeep(
          scopeA,
          `select public.start_donor_avatar_upload(${lit(id.TA!)}::uuid, 4096, 'image/webp') as r`,
        );
        expect(started1.code, started1.message).toBeNull();
        const asset1 = (started1.rows[0] as { r: { asset_id: string } }).r
          .asset_id;

        const admitSelf = await as(
          "authenticated",
          scopeA,
          `select public.admit_donor_avatar_finalize(${lit(id.TA!)}::uuid, ${lit(asset1)}::uuid)`,
        );
        expect(admitSelf.code, admitSelf.message).toBeNull();

        const admitOther = await as(
          "authenticated",
          scopeB,
          `select public.admit_donor_avatar_finalize(${lit(id.TA!)}::uuid, ${lit(asset1)}::uuid)`,
        );
        expect(admitOther.code).toBe("42501");

        const masterKey1 = await markAssetReady(id.TA!, asset1, "a".repeat(64));

        const attached1 = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA!)}::uuid, ${lit(asset1)}::uuid) as r`,
        );
        expect(attached1.code, attached1.message).toBeNull();
        expect(
          (attached1.rows[0] as { r: { avatar_url: string } }).r.avatar_url,
        ).toBe(`/api/media/${asset1}`);

        const donorBHijack = await as(
          "authenticated",
          scopeB,
          `select public.set_donor_avatar(${lit(id.TA!)}::uuid, ${lit(asset1)}::uuid) as r`,
        );
        expect(donorBHijack.code).toBe("42501");

        const ownerRead = await as(
          "authenticated",
          scopeA,
          `select public.resolve_signed_in_media_access(${lit(asset1)}::uuid) as ok`,
        );
        expect(ownerRead.code, ownerRead.message).toBeNull();
        expect(ownerRead.rows[0]).toEqual({ ok: true });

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
          `select public.delete_media_asset(${lit(id.TA!)}::uuid, ${lit(asset1)}::uuid)`,
        );
        expect(cmsDelete.code).toBe("P0002");

        const cmsContain = await as(
          "authenticated",
          scopeStaffA,
          `select public.contain_media_asset(${lit(id.TA!)}::uuid, ${lit(asset1)}::uuid, 'test')`,
        );
        expect(cmsContain.code).toBe("P0002");

        await db.query(
          `insert into public.post_comments (post_id, user_id, content) values ($1, $2, 'hello')`,
          [fx.postId, id.UDON],
        );
        const selfComments = await as(
          "authenticated",
          scopeA,
          `select user_id, avatar_url from public.post_comment_authors(${lit(fx.postId)}::uuid)`,
        );
        expect(selfComments.code, selfComments.message).toBeNull();
        expect(selfComments.rows).toEqual([
          { user_id: id.UDON, avatar_url: `/api/media/${asset1}` },
        ]);

        const otherComments = await as(
          "authenticated",
          scopeB,
          `select user_id, avatar_url from public.post_comment_authors(${lit(fx.postId)}::uuid)`,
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
          `select public.start_donor_avatar_upload(${lit(id.TA!)}::uuid, 4096, 'image/webp') as r`,
        );
        expect(started2.code, started2.message).toBeNull();
        const asset2 = (started2.rows[0] as { r: { asset_id: string } }).r
          .asset_id;
        await markAssetReady(id.TA!, asset2, "b".repeat(64));

        const replaced = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA!)}::uuid, ${lit(asset2)}::uuid) as r`,
        );
        expect(replaced.code, replaced.message).toBeNull();
        expect(
          (replaced.rows[0] as { r: { avatar_url: string } }).r.avatar_url,
        ).toBe(`/api/media/${asset2}`);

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
        const token = (runRes.rows[0] as { r: { fencing_token: string } }).r
          .fencing_token;
        const claimRes = await db.query(
          `select public.claim_media_generation_purges($1::uuid, 50, null) as r`,
          [token],
        );
        await db.query(`reset role`);
        const claims = (
          claimRes.rows[0] as {
            r: { claims: Array<{ storage_keys: string[] }> };
          }
        ).r.claims;
        expect(claims.some((c) => c.storage_keys.includes(masterKey1))).toBe(
          true,
        );

        const cleared = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA!)}::uuid, null) as r`,
        );
        expect(cleared.code, cleared.message).toBeNull();
        expect(
          (cleared.rows[0] as { r: { avatar_url: string | null } }).r
            .avatar_url,
        ).toBeNull();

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
          `select public.start_backfill_donor_avatar(${lit(id.TA!)}::uuid, ${lit(fx.donorAId)}::uuid, ${lit(id.UDON!)}::uuid, 4096, 'image/webp')`,
        );
        expect(authBackfillDenied.code).toBe("42501");

        await db.query(`set local role service_role`);
        const bfStart = await db.query(
          `select public.start_backfill_donor_avatar($1::uuid, $2::uuid, $3::uuid, 4096, 'image/webp') as r`,
          [id.TA, fx.donorAId, id.UDON],
        );
        await db.query(`reset role`);
        const bfAsset = (bfStart.rows[0] as { r: { asset_id: string } }).r
          .asset_id;
        await markAssetReady(id.TA!, bfAsset, "c".repeat(64));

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
        expect(
          (bfAttach1.rows[0] as { r: { outcome: string; avatar_url: string } })
            .r,
        ).toEqual({
          outcome: "migrated",
          asset_id: bfAsset,
          avatar_url: `/api/media/${bfAsset}`,
        });
        expect(
          (bfAttach2.rows[0] as { r: { outcome: string } }).r.outcome,
        ).toBe("skipped_changed");
      }));

    it("enforces Fix Round 1 notes 1, 4, 5, 6, 9, and 10 on the stacked WP4b + PR 2a schema", () =>
      tx(async (fx) => {
        const scopeA = {
          sub: "UDON",
          headers: {
            "x-asym-tenant": id.TA!,
            "x-asym-assignment": id.mDonA!,
          },
        };
        const scopeStaffA = {
          sub: "UADM",
          headers: {
            "x-asym-tenant": id.TA!,
            "x-asym-assignment": id.mAdm!,
          },
        };
        const scopeCareA = {
          sub: "UFC",
          headers: {
            "x-asym-tenant": id.TA!,
            "x-asym-assignment": id.mCare!,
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
          `select public.start_care_media_upload(${lit(id.TA!)}::uuid, 'care-thread', 128, 'image/png') as asset`,
        );
        expect(careStart.code, careStart.message).toBeNull();
        const careAsset = String(careStart.rows[0]!.asset);
        await markAssetReady(id.TA!, careAsset, "d".repeat(64));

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
          `select public.start_donor_avatar_upload(${lit(id.TA!)}::uuid, 4096, 'image/webp') as r`,
        );
        expect(startedA.code, startedA.message).toBeNull();
        const assetA = (startedA.rows[0] as { r: { asset_id: string } }).r
          .asset_id;
        await markAssetReady(id.TA!, assetA, "e".repeat(64));
        const attachedA = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA!)}::uuid, ${lit(assetA)}::uuid) as r`,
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
        const selfComment = await as(
          "authenticated",
          scopeA,
          `select user_id, avatar_url from public.post_comment_authors(${lit(fx.postId)}::uuid)`,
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
            "x-asym-tenant": id.TB!,
            "x-asym-assignment": id.mDonB!,
          },
        };
        const startedInB = await asKeep(
          scopeUdonB,
          `select public.start_donor_avatar_upload(${lit(id.TB!)}::uuid, 4096, 'image/webp') as r`,
        );
        expect(startedInB.code, startedInB.message).toBeNull();
        const assetInB = (startedInB.rows[0] as { r: { asset_id: string } }).r
          .asset_id;
        await markAssetReady(id.TB!, assetInB, "f".repeat(64));
        const attachedInB = await asKeep(
          scopeUdonB,
          `select public.set_donor_avatar(${lit(id.TB!)}::uuid, ${lit(assetInB)}::uuid) as r`,
        );
        expect(attachedInB.code, attachedInB.message).toBeNull();
        expect(
          (
            await db.query(
              `select avatar_url from public.profiles where user_id = $1::uuid`,
              [id.UDON],
            )
          ).rows[0]?.avatar_url,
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
            "x-asym-tenant": id.TA!,
            "x-asym-assignment": login2Membership,
          },
        };
        const startedLogin2 = await asKeep(
          scopeLogin2,
          `select public.start_donor_avatar_upload(${lit(id.TA!)}::uuid, 4096, 'image/webp') as r`,
        );
        expect(startedLogin2.code, startedLogin2.message).toBeNull();
        const assetLogin2 = (
          startedLogin2.rows[0] as { r: { asset_id: string } }
        ).r.asset_id;
        await markAssetReady(id.TA!, assetLogin2, "1".repeat(64));
        const attachedLogin2 = await asKeep(
          scopeLogin2,
          `select public.set_donor_avatar(${lit(id.TA!)}::uuid, ${lit(assetLogin2)}::uuid) as r`,
        );
        expect(attachedLogin2.code, attachedLogin2.message).toBeNull();

        const clearedA = await asKeep(
          scopeA,
          `select public.set_donor_avatar(${lit(id.TA!)}::uuid, null) as r`,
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
        const orphanAsset = (
          bfStartOrphan.rows[0] as { r: { asset_id: string } }
        ).r.asset_id;
        const discardAsset = (
          bfStartDiscard.rows[0] as { r: { asset_id: string } }
        ).r.asset_id;
        await markAssetReady(id.TA!, orphanAsset, "2".repeat(64));
        await markAssetReady(id.TA!, discardAsset, "3".repeat(64));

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
        expect(
          (skippedRes.rows[0] as { r: { outcome: string } }).r.outcome,
        ).toBe("skipped_changed");
        expect(
          (discardRes.rows[0] as { r: { outcome: string } }).r.outcome,
        ).toBe("discarded");

        const cleanedRows = await db.query(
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
            ${lit(id.TA!)}::uuid,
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
        const intentId = (intentRes.rows[0] as { r: { intent_id: string } }).r
          .intent_id;

        const publishDonorRes = await as(
          "service_role",
          { sub: null },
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
        const publishCareRes = await as(
          "service_role",
          { sub: null },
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
        expect(
          (
            await db.query(
              `select id from public.media_uses where asset_id = any($1::uuid[]) and release_id is not null`,
              [[assetLogin2, careAsset]],
            )
          ).rowCount,
        ).toBe(0);
      }));
  },
);
