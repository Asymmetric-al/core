import { confirmPicture, removePictureEvidence } from "./picture-fixture";
import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { fixtureSessionId } from "../shared/provider-session";
import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { normalizeWebAddressSegment } from "../../../../apps/admin/src/cms/web-address";

import {
  serializeNavigationForPublish,
  serializePageForPublish,
} from "../../../../apps/admin/src/cms/publish-serializer";
import { MEDIA_STATUSES } from "../../../../packages/api/src/storage/media-constants";

import {
  pgError,
  ADMIN_URL,
  IN_MIGRATE_JOB,
  STAFF_ROLES,
  fixtureIds,
  fixtureSql,
  lit,
  who,
} from "./harness";
import type { Ids, Who, Outcome } from "./harness";
import {
  readColumn,
  readRequiredRow,
  readRow,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const uuidArray = (values: string[]) =>
  values.length === 0
    ? "'{}'::uuid[]"
    : `array[${values.map((v) => `'${v}'::uuid`).join(",")}]`;

const textArray = (values: string[]) =>
  values.length === 0
    ? "'{}'::text[]"
    : `array[${values.map((v) => lit(v)).join(",")}]::text[]`;

function requestPublishSql(params: {
  tenant: string;
  site: string;
  pageDoc?: string | null;
  pageVersion?: string | null;
  pageSlug?: string | null;
  subjectKind?: string | null;
  missionary?: string | null;
  fund?: string | null;
  refWorkers?: string[];
  refFunds?: string[];
  navDoc?: string | null;
  navUpdatedAt?: string | null;
  navRefWorkers?: string[];
  navRefFunds?: string[];
  reach?: string | null;
  locale?: string | null;
  pageRefPaths?: string[];
  navRefPaths?: string[];
  pageBody?: JsonBodyObject | null;
  navBody?: JsonBodyObject | null;
}) {
  const navRefSuffix =
    (params.navRefWorkers && params.navRefWorkers.length > 0) ||
    (params.navRefFunds && params.navRefFunds.length > 0)
      ? `,
    ${uuidArray(params.navRefWorkers ?? [])},
    ${uuidArray(params.navRefFunds ?? [])}`
      : "";

  const namedSuffix = [
    params.pageRefPaths
      ? `p_page_referenced_page_paths => ${textArray(params.pageRefPaths)}`
      : null,
    params.navRefPaths
      ? `p_navigation_referenced_page_paths => ${textArray(params.navRefPaths)}`
      : null,
    params.pageBody
      ? `p_page_body => ${lit(JSON.stringify(params.pageBody))}::jsonb`
      : null,
    params.navBody
      ? `p_navigation_body => ${lit(JSON.stringify(params.navBody))}::jsonb`
      : null,
  ]
    .flatMap((arg) => (arg === null ? [] : [`,\n    ${arg}`]))
    .join("");

  return `select public.request_site_publish(
    ${lit(params.tenant)}::uuid,
    ${lit(params.site)}::uuid,
    ${params.pageDoc ? `${lit(params.pageDoc)}::uuid` : "null::uuid"},
    ${params.pageVersion ? `${lit(params.pageVersion)}::uuid` : "null::uuid"},
    ${lit(params.pageSlug ?? null)},
    ${lit(params.subjectKind ?? null)},
    ${params.missionary ? `${lit(params.missionary)}::uuid` : "null::uuid"},
    ${params.fund ? `${lit(params.fund)}::uuid` : "null::uuid"},
    ${uuidArray(params.refWorkers ?? [])},
    ${uuidArray(params.refFunds ?? [])},
    ${params.navDoc ? `${lit(params.navDoc)}::uuid` : "null::uuid"},
    ${params.navUpdatedAt ? `${lit(params.navUpdatedAt)}::timestamptz` : "null::timestamptz"},
    ${lit(params.reach ?? null)},
    ${lit(params.locale ?? "en")}${navRefSuffix}${namedSuffix}
  ) as res`;
}

function fulfilPublishSql(params: {
  intentId: string;
  pageDoc?: string | null;
  pageVersion?: string | null;
  pageSlug?: string | null;
  pageBody?: JsonBodyObject | null;
  mediaIds?: string[];
  refWorkers?: string[];
  refFunds?: string[];
  navDoc?: string | null;
  navUpdatedAt?: string | null;
  navBody?: JsonBodyObject | null;
  navRefWorkers?: string[];
  navRefFunds?: string[];
  pageRefPaths?: string[];
  navRefPaths?: string[];
  digest: string;
}) {
  const navRefSuffix =
    (params.navRefWorkers && params.navRefWorkers.length > 0) ||
    (params.navRefFunds && params.navRefFunds.length > 0)
      ? `,
    ${uuidArray(params.navRefWorkers ?? [])},
    ${uuidArray(params.navRefFunds ?? [])}`
      : "";

  const namedSuffix = [
    params.pageRefPaths
      ? `p_page_referenced_page_paths => ${textArray(params.pageRefPaths)}`
      : null,
    params.navRefPaths
      ? `p_navigation_referenced_page_paths => ${textArray(params.navRefPaths)}`
      : null,
  ]
    .flatMap((arg) => (arg === null ? [] : [`,\n    ${arg}`]))
    .join("");

  return `select public.fulfil_site_publish(
    ${lit(params.intentId)}::uuid,
    ${params.pageDoc ? `${lit(params.pageDoc)}::uuid` : "null::uuid"},
    ${params.pageVersion ? `${lit(params.pageVersion)}::uuid` : "null::uuid"},
    ${lit(params.pageSlug ?? null)},
    ${params.pageBody ? `${lit(JSON.stringify(params.pageBody))}::jsonb` : "null::jsonb"},
    ${uuidArray(params.mediaIds ?? [])},
    ${uuidArray(params.refWorkers ?? [])},
    ${uuidArray(params.refFunds ?? [])},
    ${params.navDoc ? `${lit(params.navDoc)}::uuid` : "null::uuid"},
    ${params.navUpdatedAt ? `${lit(params.navUpdatedAt)}::timestamptz` : "null::timestamptz"},
    ${params.navBody ? `${lit(JSON.stringify(params.navBody))}::jsonb` : "null::jsonb"},
    ${lit(params.digest)}${navRefSuffix}${namedSuffix}
  ) as res`;
}

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 pull request 3: publish, reach defaults, safety withdrawal, live-use media delete, containment and starter projections (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Ids = fixtureIds();
    const siteA = randomUUID();
    const siteAInactive = randomUUID();
    const siteB = randomUUID();
    const fundStandard = randomUUID();
    const fundWorker = randomUUID();
    const fundDnpWorker = randomUUID();
    const fundRestrictedWorker = randomUUID();
    const fundSystem = randomUUID();
    const fundB = randomUUID();
    const partyUnreviewed = randomUUID();
    const workerUnreviewed = randomUUID();
    const partyDnp = randomUUID();
    const workerDnp = randomUUID();
    const partyRestricted = randomUUID();
    const workerRestricted = randomUUID();
    const assetA1 = randomUUID();
    const assetA2 = randomUUID();
    const assetContain = randomUUID();
    const assetB = randomUUID();
    const assetMinistry = randomUUID();
    const extraUsers: string[] = [];

    const admin = who(id, "US", "mS", "TA");
    const dev = who(id, "UST", "mST", "TA");
    const finance = who(id, "U_finance", "m_finance", "TA");
    const missionaryA = who(id, "UM", "mM", "TA");
    const donorA = who(id, "UDA", "mDA", "TA");

    type CallOutcome = {
      ok: boolean;
      code: string | null;
      hint: string | null;
      message: string;
      row: Outcome["rows"][number] | undefined;
      rows: Outcome["rows"];
    };

    const runAs = async (person: Who, sql: string): Promise<CallOutcome> => {
      await db.query("begin");

      const sessionId = await fixtureSessionId(
        db,
        "authenticated",
        id[person.sub],
      );

      await db.query("set local role authenticated;");

      try {
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              session_id: sessionId,
              sub: id[person.sub],
              role: "authenticated",
            }),
            JSON.stringify(person.headers),
          ],
        );
        const res = await db.query<Outcome["rows"][number]>(sql);
        await db.query("commit");

        return {
          ok: true,
          code: null,
          hint: null,
          message: "",
          row: res.rows[0],
          rows: res.rows,
        };
      } catch (error) {
        await db.query("rollback").catch(() => undefined);
        const err = pgError(error);

        return {
          ok: false,
          code: err.code ?? null,
          hint: err.hint ?? null,
          message: err.message ?? String(error),
          row: undefined,
          rows: [],
        };
      }
    };

    const runService = async (sql: string): Promise<CallOutcome> => {
      await db.query("begin; set local role service_role;");

      try {
        const res = await db.query<Outcome["rows"][number]>(sql);
        await db.query("commit");

        return {
          ok: true,
          code: null,
          hint: null,
          message: "",
          row: res.rows[0],
          rows: res.rows,
        };
      } catch (error) {
        await db.query("rollback").catch(() => undefined);
        const err = pgError(error);

        return {
          ok: false,
          code: err.code ?? null,
          hint: err.hint ?? null,
          message: err.message ?? String(error),
          row: undefined,
          rows: [],
        };
      }
    };

    const rows = async <T extends Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ) => (await db.query<T>(sql, params)).rows;

    const scalar = async <T extends object>(
      sql: string,
      params: unknown[] = [],
    ) => (await db.query<T>(sql, params)).rows[0];

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");

      try {
        await db.query(fixtureSql(id));
        await db.query(
          `update public.parties
            set security_level = 'standard',
                security_level_source = 'manual'
          where id in ($1, $2)`,
          [id.pMA, id.pM2],
        );
        await db.query(
          `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish) values
           ($1, $4, 'Unreviewed Worker', null, 'standard', 'unreviewed_default', false),
           ($2, $4, 'Do Not Publish Worker', 'Hidden Alias', 'standard', 'manual', true),
           ($3, $4, 'Restricted Legal Name', 'Cedar Hope', 'restricted', 'manual', false)`,
          [partyUnreviewed, partyDnp, partyRestricted, id.TA],
        );
        await db.query(
          `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id) values
           ($1, $4, $5, null, $4),
           ($2, $4, $6, null, $4),
           ($3, $4, $7, null, $4)`,
          [
            workerUnreviewed,
            workerDnp,
            workerRestricted,
            id.TA,
            partyUnreviewed,
            partyDnp,
            partyRestricted,
          ],
        );
        await db.query(
          `insert into public.sites (id, tenant_id, name, is_default, status) values
           ($1, $4, 'Primary Site', false, 'active'),
           ($2, $4, 'Inactive Site', false, 'inactive'),
           ($3, $5, 'Other Org Site', true, 'active')`,
          [siteA, siteAInactive, siteB, id.TA, id.TB],
        );
        await db.query(
          `insert into public.site_domains (
           host, tenant_id, surfaces, site_id, expected_project,
           control_proved_at, attached_at, routing_proved_at, https_proved_at,
           sign_in_ready_at, activation_proved_at
         ) values
           (
             'org-a.example', $1, array['website'], $3, 'donor',
             now() - interval '6 minutes', now() - interval '5 minutes',
             now() - interval '4 minutes', now() - interval '3 minutes',
             now() - interval '2 minutes', now() - interval '1 minute'
           ),
           (
             'claimed-a.example', $1, array['website'], $3, 'donor',
             now() - interval '1 minute', null, null, null, null, null
           ),
           (
             'org-b.example', $2, array['website'], $4, 'donor',
             now() - interval '6 minutes', now() - interval '5 minutes',
             now() - interval '4 minutes', now() - interval '3 minutes',
             now() - interval '2 minutes', now() - interval '1 minute'
           )`,
          [id.TA, id.TB, siteA, siteB],
        );
        await db.query(
          `insert into public.funds (id, tenant_id, legal_entity_id, name, description, is_active, missionary_id, system_purpose) values
           ($1, $7, $7, 'Clean Water', 'Clean water wells', true, null, null),
           ($2, $7, $7, 'Standard Worker Fund', 'Support standard worker', true, $9, null),
           ($3, $7, $7, 'DNP Worker Fund', 'Secret description', true, $10, null),
           ($4, $7, $7, 'Restricted Worker Legal Fund', 'Secret location details', true, $11, null),
           ($5, $7, $7, 'Fee Cover', 'Internal', true, null, 'fee_cover'),
           ($6, $8, $8, 'Foreign Fund', 'Foreign', true, null, null)`,
          [
            fundStandard,
            fundWorker,
            fundDnpWorker,
            fundRestrictedWorker,
            fundSystem,
            fundB,
            id.TA,
            id.TB,
            id.mA,
            workerDnp,
            workerRestricted,
          ],
        );
        await db.query(
          `insert into public.media_assets (
           id, tenant_id, status, declared_byte_size, declared_mime_type,
           mime_type, content_hash, master_key, byte_size, width, height, created_by
         ) values
           ($1, $6, 'ready', 1024, 'image/webp', 'image/webp', $10, 'k1', 1024, 800, 600, $8),
           ($2, $6, 'ready', 1024, 'image/webp', 'image/webp', $11, 'k2', 1024, 800, 600, $8),
           ($3, $6, 'ready', 1024, 'image/webp', 'image/webp', $12, 'k3', 1024, 800, 600, $8),
           ($4, $7, 'ready', 1024, 'image/webp', 'image/webp', $13, 'k4', 1024, 800, 600, $8),
           ($5, $6, 'ready', 1024, 'image/webp', 'image/webp', $14, 'k5', 1024, 800, 600, $9)`,
          [
            assetA1,
            assetA2,
            assetContain,
            assetB,
            assetMinistry,
            id.TA,
            id.TB,
            id.UST,
            id.UM,
            sha256("h1"),
            sha256("h2"),
            sha256("h3"),
            sha256("h4"),
            sha256("h5"),
          ],
        );
        await db.query(
          `insert into public.ministry_media_uploads (tenant_id, asset_id, ministry_assignment_id, created_by)
         values ($1, $2, $3, $4)`,
          [id.TA, assetMinistry, id.mA, id.UM],
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback").catch(() => undefined);
        throw error;
      }
    }, 60_000);

    afterAll(async () => {
      try {
        await db.query("rollback").catch(() => undefined);
        const tenants = [id.TA, id.TB];
        await removePictureEvidence(db, tenants);

        const users = [
          id.UDA,
          id.UDC,
          id.UD2,
          id.UM,
          id.UM2,
          id.US,
          id.UBS,
          id.UST,
          id.UMR,
          id.UMBO,
          id.UMN,
          id.UML,
          ...STAFF_ROLES.map((r) => id[`U_${r}`]),
          ...extraUsers,
        ];

        for (const sql of [
          "delete from public.audit_logs where tenant_id = any($1::uuid[])",
          "delete from public.media_uses where tenant_id = any($1::uuid[])",
          "delete from public.site_release_heads where tenant_id = any($1::uuid[])",
          "delete from public.site_releases where tenant_id = any($1::uuid[])",
          "delete from public.publish_intents where tenant_id = any($1::uuid[])",
          "delete from public.publication_reach_defaults where tenant_id = any($1::uuid[])",
          "delete from public.ministry_media_uploads where tenant_id = any($1::uuid[])",
          "delete from public.ministry_profile_revisions where tenant_id = any($1::uuid[])",
          "delete from public.media_assets where tenant_id = any($1::uuid[])",
          "delete from public.funds where tenant_id = any($1::uuid[])",
          "delete from public.site_domains where tenant_id = any($1::uuid[])",
          "delete from public.sites where tenant_id = any($1::uuid[])",
          "delete from public.donor_feed_preferences where tenant_id = any($1::uuid[])",
          "delete from public.donor_activities where tenant_id = any($1::uuid[])",
          "delete from public.donor_pledges where tenant_id = any($1::uuid[])",
          "delete from public.donations where tenant_id = any($1::uuid[])",
          "delete from public.follows where tenant_id = any($1::uuid[])",
          "delete from public.account_links where tenant_id = any($1::uuid[])",
          "delete from public.donors where tenant_id = any($1::uuid[])",
          "delete from public.giving_target_entity_locks where tenant_id = any($1::uuid[])",
          "delete from public.missionaries where tenant_id = any($1::uuid[])",
          "delete from private.party_restricted where tenant_id = any($1::uuid[])",
          "delete from public.parties where tenant_id = any($1::uuid[])",
          "delete from authz.memberships where tenant_id = any($1::uuid[])",
          "delete from public.profiles where tenant_id = any($1::uuid[])",
          "delete from public.legal_entities where tenant_id = any($1::uuid[])",
          "delete from public.tenants where id = any($1::uuid[])",
        ]) {
          await db.query(sql, [tenants]);
        }

        await db.query(
          "delete from authz.memberships where user_id = any($1::uuid[])",
          [users],
        );
        await db.query(
          "delete from public.profiles where id = any($1::uuid[]) or user_id = any($1::uuid[])",
          [users],
        );
        await db.query("delete from auth.users where id = any($1::uuid[])", [
          users,
        ]);
      } finally {
        await db.end().catch(() => undefined);
      }
    });

    it("publishes an editor's own draft into 1 release, 1 live head, and 1 audit row naming actor and assignment, and refuses non-publish roles and direct signed-in fulfil (D-18, AL-2680: every earlier assertion is kept; the direct fulfil still answered 42501 from a table privilege when EXECUTE on both fulfil functions was granted to authenticated, so it now requires the function-privilege refusal of both signatures and their absent grants, and the expired fulfil requires hint intent_expired, not any 22023)", async () => {
      const pageDoc = randomUUID();
      const pageVer = randomUUID();

      for (const role of STAFF_ROLES.filter((r) => r !== "development")) {
        const otherStaff = who(id, `U_${role}`, `m_${role}`, "TA");

        const refused = await runAs(
          otherStaff,
          requestPublishSql({
            tenant: id.TA,
            site: siteA,
            pageDoc,
            pageVersion: pageVer,
            pageSlug: "our-story",
            subjectKind: "standard",
            reach: "listed",
          }),
        );

        expect(refused.ok, role).toBe(false);
        expect(refused.code, role).toBe("42501");
      }

      for (const nonStaff of [missionaryA, donorA]) {
        const refused = await runAs(
          nonStaff,
          requestPublishSql({
            tenant: id.TA,
            site: siteA,
            pageDoc,
            pageVersion: pageVer,
            pageSlug: "our-story",
            subjectKind: "standard",
            reach: "listed",
          }),
        );

        expect(refused.ok).toBe(false);
        expect(refused.code).toBe("42501");
      }

      const reqRes = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "our-story",
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(reqRes.ok, reqRes.message).toBe(true);
      const intentId = readText(readColumn(reqRes.row?.res, "intent_id"));
      const digest = sha256(`page:${pageDoc}:${pageVer}`);

      const directFulfil = await runAs(
        dev,
        fulfilPublishSql({
          intentId,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "our-story",
          pageBody: { title: "Our Story", blocks: [] },
          digest,
        }),
      );

      expect(directFulfil.ok).toBe(false);
      expect(directFulfil.code).toBe("42501");
      expect(directFulfil.message).toMatch(
        /^permission denied for function fulfil_site_publish$/,
      );

      const directGuardFulfil = await runAs(
        dev,
        fulfilPublishSql({
          intentId,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "our-story",
          pageBody: { title: "Our Story", blocks: [] },
          digest,
        }).replace(
          "public.fulfil_site_publish(",
          `tenant_guard.fulfil_site_publish(${lit(id.TA)}::uuid,`,
        ),
      );

      expect(directGuardFulfil.ok).toBe(false);
      expect(directGuardFulfil.code).toBe("42501");
      expect(directGuardFulfil.message).toMatch(
        /^permission denied for function fulfil_site_publish$/,
      );
      await expect(
        rows(
          `select n.nspname as schema, p.pronargs as args,
                  has_function_privilege('authenticated', p.oid, 'EXECUTE') as granted
             from pg_proc as p
             join pg_namespace as n on n.oid = p.pronamespace
            where p.proname = 'fulfil_site_publish'
            order by n.nspname, p.pronargs`,
        ),
      ).resolves.toEqual([
        { schema: "public", args: 17, granted: false },
        { schema: "tenant_guard", args: 18, granted: false },
      ]);

      const fulfilled = await runService(
        fulfilPublishSql({
          intentId,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "our-story",
          pageBody: { title: "Our Story", blocks: [] },
          digest,
        }),
      );

      expect(fulfilled.ok, fulfilled.message).toBe(true);

      const out = readRow(readColumn(fulfilled.row, "res"));

      expect(out.already_fulfilled).toBe(false);
      expect(out.path).toBe("/our-story");

      const releases = await rows(
        "select id, doc_version_id, path, reach, published_by, published_by_assignment_id from public.site_releases where tenant_id = $1 and intent_id = $2",
        [id.TA, intentId],
      );

      expect(releases).toHaveLength(1);
      expect(releases[0]).toMatchObject({
        id: out.page_release_id,
        doc_version_id: pageVer,
        path: "/our-story",
        reach: "listed",
        published_by: id.UST,
        published_by_assignment_id: id.mST,
      });

      const heads = await rows(
        "select status, release_id, head_revision, path from public.site_release_heads where tenant_id = $1 and site_id = $2 and doc_id = $3",
        [id.TA, siteA, pageDoc],
      );

      expect(heads).toHaveLength(1);
      expect(heads[0]).toMatchObject({
        status: "live",
        release_id: out.page_release_id,
        path: "/our-story",
      });
      expect(Number(readRequiredRow(heads[0]).head_revision)).toBe(1);

      const audits = await rows(
        "select user_id, action, details from public.audit_logs where tenant_id = $1 and action = 'site_release.published' and details->>'intent_id' = $2",
        [id.TA, intentId],
      );

      expect(audits).toHaveLength(1);
      expect(readRequiredRow(audits[0]).user_id).toBe(id.UST);
      expect(readColumn(audits[0], "details", "assignment_id")).toBe(id.mST);

      const retrySame = await runService(
        fulfilPublishSql({
          intentId,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "our-story",
          pageBody: { title: "Our Story", blocks: [] },
          digest,
        }),
      );

      expect(retrySame.ok, retrySame.message).toBe(true);
      expect(readColumn(retrySame.row, "res", "already_fulfilled")).toBe(true);
      expect(readText(readColumn(retrySame.row?.res, "page_release_id"))).toBe(
        out.page_release_id,
      );

      const retryOther = await runService(
        fulfilPublishSql({
          intentId,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "our-story",
          pageBody: { title: "Tampered", blocks: [] },
          digest: sha256("other-digest"),
        }),
      );

      expect(retryOther.ok).toBe(false);
      expect(retryOther.code).toBe("22023");

      const expiredReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc,
          pageVersion: randomUUID(),
          pageSlug: "our-story",
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(expiredReq.ok).toBe(true);

      const expiredId = readText(readColumn(expiredReq.row?.res, "intent_id"));

      await db.query(
        "update public.publish_intents set expires_at = now() - interval '1 minute' where id = $1",
        [expiredId],
      );

      const expiredFulfil = await runService(
        fulfilPublishSql({
          intentId: expiredId,
          pageDoc,
          pageVersion: readRequiredRow(
            await scalar<{ page_version_id: string | null }>(
              "select page_version_id from public.publish_intents where id = $1",
              [expiredId],
            ),
          ).page_version_id,
          pageSlug: "our-story",
          pageBody: { title: "Expired", blocks: [] },
          digest: sha256("expired"),
        }),
      );

      expect(expiredFulfil.ok).toBe(false);
      expect(expiredFulfil.code).toBe("22023");
      expect(expiredFulfil.hint).toBe("intent_expired");
    });

    it("publishes an atomic page + navigation set in 1 tx and refuses moved navigation updatedAt or foreign references", async () => {
      const pageDoc = randomUUID();
      const pageVer = randomUUID();
      const navDoc = randomUUID();
      const navTs = "2026-12-01T00:00:00.000Z";
      const movedNavTs = "2026-12-01T00:05:00.000Z";

      const reqMoved = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "atomic-moved",
          subjectKind: "standard",
          navDoc,
          navUpdatedAt: navTs,
          reach: "listed",
        }),
      );

      expect(reqMoved.ok, reqMoved.message).toBe(true);

      const movedIntent = readText(readColumn(reqMoved.row?.res, "intent_id"));

      const movedFulfil = await runService(
        fulfilPublishSql({
          intentId: movedIntent,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "atomic-moved",
          pageBody: { title: "Atomic", blocks: [] },
          navDoc,
          navUpdatedAt: movedNavTs,
          navBody: { items: [] },
          digest: sha256("atomic-moved"),
        }),
      );

      expect(movedFulfil.ok).toBe(false);
      expect(movedFulfil.code).toBe("22023");
      await expect(
        rows("select id from public.site_releases where intent_id = $1", [
          movedIntent,
        ]),
      ).resolves.toHaveLength(0);

      const okFulfil = await runService(
        fulfilPublishSql({
          intentId: movedIntent,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "atomic-moved",
          pageBody: { title: "Atomic", blocks: [] },
          navDoc,
          navUpdatedAt: navTs,
          navBody: { items: [{ label: "Home", href: "/" }] },
          digest: sha256("atomic-ok"),
        }),
      );

      expect(okFulfil.ok, okFulfil.message).toBe(true);

      const pairReleases = await rows(
        "select doc_kind, doc_version_id, doc_updated_at, reach from public.site_releases where intent_id = $1 order by doc_kind",
        [movedIntent],
      );

      expect(pairReleases).toHaveLength(2);
      expect(pairReleases[0]).toMatchObject({
        doc_kind: "navigation",
        doc_version_id: null,
        reach: "listed",
      });
      expect(pairReleases[1]).toMatchObject({
        doc_kind: "page",
        doc_version_id: pageVer,
        reach: "listed",
      });

      const foreignSite = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteB,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "foreign-site",
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(foreignSite.ok).toBe(false);
      expect(foreignSite.code).toBe("42501");

      const foreignWorker = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "foreign-worker",
          subjectKind: "missionary",
          missionary: id.mBO,
          reach: "listed",
        }),
      );

      expect(foreignWorker.ok).toBe(false);
      expect(foreignWorker.code).toBe("42501");

      const foreignFund = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "foreign-fund",
          subjectKind: "project",
          fund: fundB,
          reach: "listed",
        }),
      );

      expect(foreignFund.ok).toBe(false);
      expect(foreignFund.code).toBe("42501");

      const assetIntent = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "foreign-asset",
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(assetIntent.ok).toBe(true);

      const assetIntentId = readText(
        readColumn(assetIntent.row?.res, "intent_id"),
      );

      const assetRow = readRequiredRow(
        await scalar<{
          page_doc_id: string | null;
          page_version_id: string | null;
        }>(
          "select page_doc_id, page_version_id from public.publish_intents where id = $1",
          [assetIntentId],
        ),
      );

      const foreignAssetFulfil = await runService(
        fulfilPublishSql({
          intentId: assetIntentId,
          pageDoc: assetRow.page_doc_id,
          pageVersion: assetRow.page_version_id,
          pageSlug: "foreign-asset",
          pageBody: { title: "Bad asset", blocks: [] },
          mediaIds: [assetB],
          digest: sha256("foreign-asset"),
        }),
      );

      expect(foreignAssetFulfil.ok).toBe(false);
      expect(foreignAssetFulfil.code).toBe("42501");
      expect(foreignAssetFulfil.hint).toBe("media_asset_unavailable");
      const careAsset = randomUUID();
      await db.query(
        `insert into public.media_assets(id,tenant_id,created_by,care_purpose,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height)
        values($1,$2,$3,'care-thread','ready',128,'image/png','image/png',repeat('d',64),'care-fixture',128,1,1)`,
        [careAsset, id.TA, id.UST],
      );

      const careFulfil = await runService(
        fulfilPublishSql({
          intentId: assetIntentId,
          pageDoc: assetRow.page_doc_id,
          pageVersion: assetRow.page_version_id,
          pageSlug: "foreign-asset",
          pageBody: { title: "Care image", blocks: [] },
          mediaIds: [careAsset],
          digest: sha256("care-image"),
        }),
      );

      expect(careFulfil.ok).toBe(false);
      expect(careFulfil.code).toBe("42501");
      expect(careFulfil.hint).toBe("media_asset_unavailable");
      expect(
        (
          await db.query("select id from public.media_uses where asset_id=$1", [
            careAsset,
          ])
        ).rowCount,
      ).toBe(0);

      const controlReadyAsset = randomUUID();
      await db.query(
        `insert into public.media_assets(id,tenant_id,created_by,care_purpose,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height)
        values($1,$2,$3,null,'ready',128,'image/png','image/png',repeat('e',64),'control-ready-fixture',128,1,1)`,
        [controlReadyAsset, id.TA, id.UST],
      );

      await expect(
        runAs(dev, confirmPicture(id.TA, siteA, controlReadyAsset)),
      ).resolves.toMatchObject({ ok: true });

      const controlFulfil = await runService(
        fulfilPublishSql({
          intentId: assetIntentId,
          pageDoc: assetRow.page_doc_id,
          pageVersion: assetRow.page_version_id,
          pageSlug: "foreign-asset",
          pageBody: { title: "Control ready image", blocks: [] },
          mediaIds: [controlReadyAsset],
          digest: sha256("control-ready-image"),
        }),
      );

      expect(controlFulfil.ok, controlFulfil.message).toBe(true);
      expect(
        (
          await db.query("select id from public.media_uses where asset_id=$1", [
            controlReadyAsset,
          ])
        ).rowCount,
      ).toBe(1);
    });

    it("normalizes bare home to /, updates changed paths without redirects, and refuses altered or reserved slugs", async () => {
      const homeDoc = randomUUID();
      const homeVer = randomUUID();

      const homeReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: homeDoc,
          pageVersion: homeVer,
          pageSlug: "home",
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(homeReq.ok, homeReq.message).toBe(true);
      expect(readText(readColumn(homeReq.row?.res, "page_path"))).toBe("/");

      const homeFulfil = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(homeReq.row?.res, "intent_id")),
          pageDoc: homeDoc,
          pageVersion: homeVer,
          pageSlug: "home",
          pageBody: { title: "Home", blocks: [] },
          digest: sha256("home-v1"),
        }),
      );

      expect(homeFulfil.ok, homeFulfil.message).toBe(true);
      expect(readText(readColumn(homeFulfil.row?.res, "path"))).toBe("/");

      const movedVer = randomUUID();

      const movedReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: homeDoc,
          pageVersion: movedVer,
          pageSlug: "welcome",
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(movedReq.ok).toBe(true);

      const movedFulfil = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(movedReq.row?.res, "intent_id")),
          pageDoc: homeDoc,
          pageVersion: movedVer,
          pageSlug: "welcome",
          pageBody: { title: "Welcome", blocks: [] },
          digest: sha256("welcome-v2"),
        }),
      );

      expect(movedFulfil.ok, movedFulfil.message).toBe(true);

      const head = await scalar<{ path: string | null; head_revision: string }>(
        "select path, head_revision::text from public.site_release_heads where tenant_id = $1 and doc_id = $2",
        [id.TA, homeDoc],
      );

      expect(head).toEqual({ path: "/welcome", head_revision: "2" });

      for (const badSlug of [
        "lang",
        "lang/en",
        "give/monthly",
        "help",
        "help/about",
        "admin",
        "home/sub",
        "About",
        "about/",
        "/about",
        "../x",
        "a.rsc",
        "a%2fb",
        "",
      ]) {
        const bad = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site: siteA,
            pageDoc: randomUUID(),
            pageVersion: randomUUID(),
            pageSlug: badSlug,
            subjectKind: "standard",
            reach: "listed",
          }),
        );

        expect(bad.ok, `slug ${badSlug}`).toBe(false);
        expect(bad.code, `slug ${badSlug}`).toBe("22023");
      }

      const alteredReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "good-slug",
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(alteredReq.ok).toBe(true);

      const alteredIntent = readText(
        readColumn(alteredReq.row?.res, "intent_id"),
      );

      const alteredRow = readRequiredRow(
        await scalar<{
          page_doc_id: string | null;
          page_version_id: string | null;
        }>(
          "select page_doc_id, page_version_id from public.publish_intents where id = $1",
          [alteredIntent],
        ),
      );

      const alteredFulfil = await runService(
        fulfilPublishSql({
          intentId: alteredIntent,
          pageDoc: alteredRow.page_doc_id,
          pageVersion: alteredRow.page_version_id,
          pageSlug: "different-slug",
          pageBody: { title: "Altered", blocks: [] },
          digest: sha256("altered"),
        }),
      );

      expect(alteredFulfil.ok).toBe(false);
      expect(alteredFulfil.code).toBe("22023");
    });

    it("enforces worker safety, reach default governance, and do_not_publish across subjects and funds", async () => {
      const noReachNoDefault = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "no-default",
          subjectKind: "standard",
          reach: null,
        }),
      );

      expect(noReachNoDefault.ok).toBe(false);
      expect(noReachNoDefault.code).toBe("22023");

      const devSetDefault = await runAs(
        dev,
        `select public.set_publication_reach_default(${lit(id.TA)}, 'link_only', 'Safety default')`,
      );

      expect(devSetDefault.ok).toBe(false);
      expect(devSetDefault.code).toBe("42501");

      const blankReasonDefault = await runAs(
        admin,
        `select public.set_publication_reach_default(${lit(id.TA)}, 'link_only', '   \u200B  ')`,
      );

      expect(blankReasonDefault.ok).toBe(false);
      expect(blankReasonDefault.code).toBe("22023");

      const adminSetDefault = await runAs(
        admin,
        `select public.set_publication_reach_default(${lit(id.TA)}, 'link_only', 'Default to link only for new pages')`,
      );

      expect(adminSetDefault.ok, adminSetDefault.message).toBe(true);

      const defaultedReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "uses-default",
          subjectKind: "standard",
          reach: null,
        }),
      );

      expect(defaultedReq.ok, defaultedReq.message).toBe(true);
      expect(
        readText(readColumn(defaultedReq.row?.res, "resolved_reach")),
      ).toBe("link_only");

      const unreviewedRefused = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "unreviewed-worker",
          subjectKind: "missionary",
          missionary: workerUnreviewed,
          reach: "listed",
        }),
      );

      expect(unreviewedRefused.ok).toBe(false);
      expect(unreviewedRefused.code).toBe("42501");

      const confirmed = await runAs(
        admin,
        `select public.confirm_worker_security_level(${lit(id.TA)}, ${lit(partyUnreviewed)}, 'standard', 'unreviewed_default', 'Confirmed standard')`,
      );

      expect(confirmed.ok, confirmed.message).toBe(true);

      const afterConfirm = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "confirmed-worker",
          subjectKind: "missionary",
          missionary: workerUnreviewed,
          reach: "listed",
        }),
      );

      expect(afterConfirm.ok, afterConfirm.message).toBe(true);

      const restrictedListed = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "restricted-listed",
          subjectKind: "missionary",
          missionary: workerRestricted,
          reach: "listed",
        }),
      );

      expect(restrictedListed.ok).toBe(false);
      expect(restrictedListed.code).toBe("42501");

      const restrictedLinkOnly = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "restricted-link",
          subjectKind: "missionary",
          missionary: workerRestricted,
          reach: "link_only",
        }),
      );

      expect(restrictedLinkOnly.ok, restrictedLinkOnly.message).toBe(true);

      const dnpFundRefused = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: "dnp-fund",
          subjectKind: "project",
          fund: fundDnpWorker,
          reach: "link_only",
        }),
      );

      expect(dnpFundRefused.ok).toBe(false);
      expect(dnpFundRefused.code).toBe("42501");
    });

    it("withdraws live heads on manual withdraw and on worker restriction without writing media_uses, while standard/sensitive/alias edits and status flips withdraw nothing", async () => {
      await expect(
        runAs(dev, confirmPicture(id.TA, siteA, assetA1)),
      ).resolves.toMatchObject({ ok: true });
      const workerPageDoc = randomUUID();
      const workerPageVer = randomUUID();

      const req1 = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: workerPageDoc,
          pageVersion: workerPageVer,
          pageSlug: "worker-live",
          subjectKind: "missionary",
          missionary: id.mA,
          reach: "listed",
        }),
      );

      expect(req1.ok, req1.message).toBe(true);

      const ful1 = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(req1.row?.res, "intent_id")),
          pageDoc: workerPageDoc,
          pageVersion: workerPageVer,
          pageSlug: "worker-live",
          pageBody: { title: "Worker", blocks: [] },
          mediaIds: [assetA1],
          digest: sha256("worker-live-1"),
        }),
      );

      expect(ful1.ok, ful1.message).toBe(true);

      const restrictedPageDoc = randomUUID();
      const restrictedPageVer = randomUUID();

      const reqR = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: restrictedPageDoc,
          pageVersion: restrictedPageVer,
          pageSlug: "restricted-alias-test",
          subjectKind: "missionary",
          missionary: workerRestricted,
          reach: "link_only",
        }),
      );

      expect(reqR.ok, reqR.message).toBe(true);

      const fulR = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(reqR.row?.res, "intent_id")),
          pageDoc: restrictedPageDoc,
          pageVersion: restrictedPageVer,
          pageSlug: "restricted-alias-test",
          pageBody: { title: "Cedar", blocks: [] },
          digest: sha256("restricted-alias-test"),
        }),
      );

      expect(fulR.ok, fulR.message).toBe(true);

      const usesBefore = Number(
        readRequiredRow(
          await scalar<{ c: string }>(
            "select count(*)::text c from public.media_uses where tenant_id = $1",
            [id.TA],
          ),
        ).c,
      );

      const toSensitive = await runAs(
        admin,
        `select public.restrict_worker_publication(${lit(id.TA)}, ${lit(id.pMA)}, 'sensitive', null, null, 'Raised to sensitive')`,
      );

      expect(toSensitive.ok, toSensitive.message).toBe(true);

      const aliasOnly = await runAs(
        admin,
        `select public.restrict_worker_publication(${lit(id.TA)}, ${lit(partyRestricted)}, null, 'Cedar Updated', null, 'Alias spelling update')`,
      );

      expect(aliasOnly.ok, aliasOnly.message).toBe(true);

      await db.query(
        "update public.funds set is_active = false where id = $1",
        [fundWorker],
      );
      await db.query(
        "update public.sites set status = 'inactive' where id = $1",
        [siteA],
      );
      await db.query(
        "update public.tenants set status = 'suspended' where id = $1",
        [id.TA],
      );

      const stillLive = await rows<{ doc_id: string; status: string }>(
        "select doc_id, status from public.site_release_heads where tenant_id = $1 and doc_id in ($2, $3) order by doc_id",
        [id.TA, workerPageDoc, restrictedPageDoc],
      );

      const expectedLiveIds = [workerPageDoc, restrictedPageDoc].sort();
      expect(stillLive).toEqual(
        expectedLiveIds.map((doc_id) => ({ doc_id, status: "live" })),
      );

      await db.query(
        "update public.tenants set status = 'active' where id = $1",
        [id.TA],
      );
      await db.query(
        "update public.sites set status = 'active' where id = $1",
        [siteA],
      );
      await db.query("update public.funds set is_active = true where id = $1", [
        fundWorker,
      ]);

      const toRestricted = await runAs(
        admin,
        `select public.restrict_worker_publication(${lit(id.TA)}, ${lit(id.pMA)}, 'restricted', 'Oak', null, 'Security incident')`,
      );

      expect(toRestricted.ok, toRestricted.message).toBe(true);

      const afterRestrict = await scalar<{
        status: string;
        release_id: string | null;
      }>(
        "select status, release_id::text from public.site_release_heads where tenant_id = $1 and doc_id = $2",
        [id.TA, workerPageDoc],
      );

      expect(afterRestrict).toEqual({ status: "withdrawn", release_id: null });

      const usesAfterRestrict = Number(
        readRequiredRow(
          await scalar<{ c: string }>(
            "select count(*)::text c from public.media_uses where tenant_id = $1",
            [id.TA],
          ),
        ).c,
      );

      expect(usesAfterRestrict).toBe(usesBefore);

      const noCapWithdraw = await runAs(
        finance,
        `select public.withdraw_site_release(${lit(id.TA)}, ${lit(siteA)}, 'page', ${lit(restrictedPageDoc)}, 'en', 'No cap', gen_random_uuid())`,
      );

      expect(noCapWithdraw.ok).toBe(false);
      expect(noCapWithdraw.code).toBe("42501");

      const blankWithdraw = await runAs(
        dev,
        `select public.withdraw_site_release(${lit(id.TA)}, ${lit(siteA)}, 'page', ${lit(restrictedPageDoc)}, 'en', '   ', gen_random_uuid())`,
      );

      expect(blankWithdraw.ok).toBe(false);
      expect(blankWithdraw.code).toBe("22023");

      const confirmedRelease = readRequiredRow(
        await scalar<{ release_id: string }>(
          "select release_id::text from public.site_release_heads where tenant_id = $1 and doc_kind = 'page' and doc_id = $2",
          [id.TA, restrictedPageDoc],
        ),
      ).release_id;

      const okWithdraw = await runAs(
        dev,
        `select public.withdraw_site_release(${lit(id.TA)}, ${lit(siteA)}, 'page', ${lit(restrictedPageDoc)}, 'en', 'Taking down temporarily', ${lit(confirmedRelease)})`,
      );

      expect(okWithdraw.ok, okWithdraw.message).toBe(true);

      const afterWithdraw = await scalar<{
        status: string;
        release_id: string | null;
        head_revision: string;
      }>(
        "select status, release_id::text, head_revision::text from public.site_release_heads where tenant_id = $1 and doc_id = $2",
        [id.TA, restrictedPageDoc],
      );

      expect(afterWithdraw).toEqual({
        status: "withdrawn",
        release_id: null,
        head_revision: "2",
      });
    });

    it("refuses deleting a media asset in live release use, allows it after republish without it, and fails closed on containment while keeping live pages up", async () => {
      const pageDoc = randomUUID();
      const v1 = randomUUID();
      const v2 = randomUUID();

      for (const asset of [assetA2, assetContain]) {
        await expect(
          runAs(dev, confirmPicture(id.TA, siteA, asset)),
        ).resolves.toMatchObject({ ok: true });
      }

      const req1 = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc,
          pageVersion: v1,
          pageSlug: "media-live-page",
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(req1.ok, req1.message).toBe(true);

      const ful1 = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(req1.row?.res, "intent_id")),
          pageDoc,
          pageVersion: v1,
          pageSlug: "media-live-page",
          pageBody: { title: "With Media", blocks: [] },
          mediaIds: [assetA2, assetContain],
          digest: sha256("media-v1"),
        }),
      );

      expect(ful1.ok, ful1.message).toBe(true);

      const deleteInUse = await runAs(
        dev,
        `select public.delete_media_asset(${lit(id.TA)}, ${lit(assetA2)})`,
      );

      expect(deleteInUse.ok).toBe(false);
      expect(deleteInUse.code).toBe("55006");

      const containNoCap = await runAs(
        finance,
        `select public.contain_media_asset(${lit(id.TA)}, ${lit(assetContain)}, 'Incident')`,
      );

      expect(containNoCap.ok).toBe(false);
      expect(containNoCap.code).toBe("42501");

      const containBlank = await runAs(
        dev,
        `select public.contain_media_asset(${lit(id.TA)}, ${lit(assetContain)}, '   ')`,
      );

      expect(containBlank.ok).toBe(false);
      expect(containBlank.code).toBe("22023");

      const containOk = await runAs(
        dev,
        `select public.contain_media_asset(${lit(id.TA)}, ${lit(assetContain)}, 'Wrong face in background')`,
      );

      expect(containOk.ok, containOk.message).toBe(true);

      const assetState = await scalar<{ status: string }>(
        "select status from public.media_assets where id = $1",
        [assetContain],
      );

      expect(assetState?.status).toBe("contained");

      const mediaColCount = Number(
        readRequiredRow(
          await scalar<{ c: string }>(
            "select count(*)::text c from information_schema.columns where table_schema = 'public' and table_name = 'media_assets'",
          ),
        ).c,
      );

      expect(mediaColCount).toBe(25);

      const purgeColumns = await scalar<{ c: string | null }>(
        "select string_agg(column_name::text, ',' order by column_name) c from information_schema.columns where table_schema = 'public' and table_name = 'media_assets' and column_name = any($1::text[])",
        [
          [
            "generation",
            "upload_token_expires_at",
            "failed_at",
            "purged_at",
            "staging_swept_at",
            "purge_failure_code",
            "purge_failed_at",
          ],
        ],
      );

      expect(purgeColumns?.c?.split(",")).toEqual([
        "failed_at",
        "generation",
        "purge_failed_at",
        "purge_failure_code",
        "purged_at",
        "staging_swept_at",
        "upload_token_expires_at",
      ]);

      const staffReadContained = await runAs(
        dev,
        `select * from public.resolve_staff_media_access(${lit(assetContain)}::uuid)`,
      );

      expect(staffReadContained.ok).toBe(true);
      expect(staffReadContained.row).toBeUndefined();

      const signedInTenantContained = await runAs(
        dev,
        `select * from public.resolve_signed_in_media_tenant(${lit(assetContain)}::uuid)`,
      );

      expect(signedInTenantContained.ok).toBe(true);
      expect(signedInTenantContained.row).toBeUndefined();

      const signedInReadContained = await runAs(
        dev,
        `select public.resolve_signed_in_media_access(${lit(assetContain)}::uuid) as allowed`,
      );

      expect(signedInReadContained.ok).toBe(true);
      expect(signedInReadContained.row?.allowed).toBe(false);

      const pageStillLive = await scalar<{ status: string }>(
        "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
        [id.TA, pageDoc],
      );

      expect(pageStillLive?.status).toBe("live");

      const req2 = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc,
          pageVersion: v2,
          pageSlug: "media-live-page",
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(req2.ok, req2.message).toBe(true);

      const ful2 = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(req2.row?.res, "intent_id")),
          pageDoc,
          pageVersion: v2,
          pageSlug: "media-live-page",
          pageBody: { title: "Without Media", blocks: [] },
          mediaIds: [],
          digest: sha256("media-v2"),
        }),
      );

      expect(ful2.ok, ful2.message).toBe(true);

      const deleteAfterRepublish = await runAs(
        dev,
        `select public.delete_media_asset(${lit(id.TA)}, ${lit(assetA2)})`,
      );

      expect(deleteAfterRepublish.ok, deleteAfterRepublish.message).toBe(true);
    });

    it("projects missionary and fund starter subjects using worker_published_name, refusing do_not_publish and masking restricted funds", async () => {
      const ensureAlias = await runAs(
        admin,
        `select public.restrict_worker_publication(${lit(id.TA)}, ${lit(partyRestricted)}, null, 'Cedar Updated', null, 'Projection alias setup')`,
      );

      expect(ensureAlias.ok, ensureAlias.message).toBe(true);

      const restrictedMissionary = await runAs(
        dev,
        `select * from public.web_studio_missionary_subject(${lit(id.TA)}, ${lit(workerRestricted)})`,
      );

      expect(restrictedMissionary.ok, restrictedMissionary.message).toBe(true);
      expect(restrictedMissionary.row).toMatchObject({
        id: workerRestricted,
        public_name: "Cedar Updated",
        security_level: "restricted",
      });

      const dnpMissionary = await runAs(
        dev,
        `select * from public.web_studio_missionary_subject(${lit(id.TA)}, ${lit(workerDnp)})`,
      );

      expect(dnpMissionary.ok).toBe(true);
      expect(dnpMissionary.row).toBeUndefined();

      const restrictedFund = await runAs(
        dev,
        `select * from public.web_studio_fund_subject(${lit(id.TA)}, ${lit(fundRestrictedWorker)})`,
      );

      expect(restrictedFund.ok, restrictedFund.message).toBe(true);
      expect(restrictedFund.row).toMatchObject({
        id: fundRestrictedWorker,
        public_name: "Cedar Updated",
        public_description: null,
        worker_security_level: "restricted",
      });

      const dnpFund = await runAs(
        dev,
        `select * from public.web_studio_fund_subject(${lit(id.TA)}, ${lit(fundDnpWorker)})`,
      );

      expect(dnpFund.ok).toBe(true);
      expect(dnpFund.row).toBeUndefined();

      const sysFund = await runAs(
        dev,
        `select * from public.web_studio_fund_subject(${lit(id.TA)}, ${lit(fundSystem)})`,
      );

      expect(sysFund.ok).toBe(true);
      expect(sysFund.row).toBeUndefined();

      const stdFund = await runAs(
        dev,
        `select * from public.web_studio_fund_subject(${lit(id.TA)}, ${lit(fundStandard)})`,
      );

      expect(stdFund.ok, stdFund.message).toBe(true);
      expect(stdFund.row).toMatchObject({
        id: fundStandard,
        public_name: "Clean Water",
        public_description: "Clean water wells",
      });
    });

    it("R1: refuses unpublishable, unreviewed, and foreign worker references in navigation and block links across all address shapes, and withdraws every shape in the same transaction on restriction", async () => {
      const sitePagePaths = new Map<string, string>();
      const mediaAltById = new Map<string, string>();
      const ownHosts = new Set(["org-a.example"]);

      const navDnp = serializeNavigationForPublish(
        {
          label: "Menu DNP",
          items: [
            {
              label: "Support the Lees",
              href: `https://org-a.example/checkout?missionary_id=${workerDnp}`,
              openInNewTab: false,
            },
          ],
        },
        sitePagePaths,
        undefined,
        ownHosts,
      );

      expect(navDnp.referencedWorkerIds).toEqual([workerDnp]);

      const navDnpReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          navDoc: randomUUID(),
          navUpdatedAt: "2026-12-01T10:00:00Z",
          navRefWorkers: navDnp.referencedWorkerIds,
          navRefFunds: navDnp.referencedFundIds,
        }),
      );

      expect(navDnpReq.ok).toBe(false);
      expect(navDnpReq.code).toBe("42501");

      const r1PartyUnrev = randomUUID();
      const r1WorkerUnrev = randomUUID();
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'R1 Unreviewed Worker', 'standard', 'unreviewed_default', false)`,
        [r1PartyUnrev, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
         values ($1, $2, $3, null, $4)`,
        [r1WorkerUnrev, id.TA, r1PartyUnrev, id.TA],
      );

      const navUnrev = serializeNavigationForPublish(
        {
          label: "Menu Unreviewed",
          items: [
            {
              label: "Support Unreviewed",
              href: `https://org-a.example/checkout?missionary_id=${r1WorkerUnrev}`,
              openInNewTab: false,
            },
          ],
        },
        sitePagePaths,
        undefined,
        ownHosts,
      );

      expect(navUnrev.referencedWorkerIds).toEqual([r1WorkerUnrev]);

      const navUnrevReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          navDoc: randomUUID(),
          navUpdatedAt: "2026-12-01T10:00:00Z",
          navRefWorkers: navUnrev.referencedWorkerIds,
          navRefFunds: navUnrev.referencedFundIds,
        }),
      );

      expect(navUnrevReq.ok).toBe(false);
      expect(navUnrevReq.code).toBe("42501");

      const badBlockHrefs = [
        `/checkout?workerId=${workerDnp}`,
        `/checkout?missionary_id=+${workerDnp}`,
        `/workers/${workerDnp}`,
        `https://org-a.example/checkout?missionary_id=${workerDnp}`,
      ];

      for (const [idx, href] of badBlockHrefs.entries()) {
        const ser = serializePageForPublish(
          {
            title: `Bad Block ${idx}`,
            slug: `r1-bad-block-${idx}`,
            family: "standard",
            layout: [
              {
                blockType: "call-to-action",
                headline: "Give",
                buttonLabel: "Support",
                buttonHref: href,
              },
            ],
          },
          { mediaAltById, sitePagePaths, ownHosts },
        );

        expect(ser.referencedWorkerIds, href).toEqual([workerDnp]);

        const req = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site: siteA,
            pageDoc: randomUUID(),
            pageVersion: randomUUID(),
            pageSlug: ser.slug,
            subjectKind: ser.subjectKind,
            refWorkers: ser.referencedWorkerIds,
            refFunds: ser.referencedFundIds,
            reach: "listed",
          }),
        );

        expect(req.ok, href).toBe(false);
        expect(req.code, href).toBe("42501");
      }

      const unknownWorker = randomUUID();

      const foreignSer = serializePageForPublish(
        {
          title: "Foreign Ref",
          slug: "r1-foreign-ref",
          family: "standard",
          layout: [
            {
              blockType: "call-to-action",
              headline: "Give",
              buttonLabel: "Foreign",
              buttonHref: `/checkout?workerId=${id.mBO}`,
            },
          ],
        },
        { mediaAltById, sitePagePaths },
      );

      const unknownSer = serializePageForPublish(
        {
          title: "Unknown Ref",
          slug: "r1-unknown-ref",
          family: "standard",
          layout: [
            {
              blockType: "call-to-action",
              headline: "Give",
              buttonLabel: "Unknown",
              buttonHref: `/checkout?workerId=${unknownWorker}`,
            },
          ],
        },
        { mediaAltById, sitePagePaths },
      );

      const foreignReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: foreignSer.slug,
          subjectKind: "standard",
          refWorkers: foreignSer.referencedWorkerIds,
          reach: "listed",
        }),
      );

      const unknownReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc: randomUUID(),
          pageVersion: randomUUID(),
          pageSlug: unknownSer.slug,
          subjectKind: "standard",
          refWorkers: unknownSer.referencedWorkerIds,
          reach: "listed",
        }),
      );

      expect(foreignReq.ok).toBe(false);
      expect(unknownReq.ok).toBe(false);
      expect(foreignReq.code).toBe(unknownReq.code);
      expect(foreignReq.message).toBe(unknownReq.message);

      const linkCases = [
        {
          kind: "navigation" as const,
          name: "nav-missionary",
          href: (w: string) =>
            `https://org-a.example/checkout?missionary_id=${w}`,
        },
        {
          kind: "navigation" as const,
          name: "nav-workerId",
          href: (w: string) => `https://org-a.example/checkout?workerId=+${w}`,
        },
        {
          kind: "navigation" as const,
          name: "nav-path",
          href: (w: string) => `https://org-a.example/workers/${w}`,
        },
        {
          kind: "page" as const,
          name: "block-workerId",
          href: (w: string) => `/checkout?workerId=${w}`,
        },
        {
          kind: "page" as const,
          name: "block-padded",
          href: (w: string) => `/checkout?missionary_id=+${w}`,
        },
        {
          kind: "page" as const,
          name: "block-path",
          href: (w: string) => `/workers/${w}`,
        },
        {
          kind: "page" as const,
          name: "block-absolute",
          href: (w: string) =>
            `https://org-a.example/checkout?missionary_id=${w}`,
        },
      ];

      for (const linkCase of linkCases) {
        const pId = randomUUID();
        const wId = randomUUID();
        const docId = randomUUID();
        const verId = randomUUID();
        const navUpdatedAt = "2026-12-01T10:15:00Z";
        await db.query(
          `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
           values ($1, $2, $3, $4, 'standard', 'manual', false)`,
          [pId, id.TA, `R1 Worker ${linkCase.name}`, `Alias ${linkCase.name}`],
        );
        await db.query(
          `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
           values ($1, $2, $3, null, $4)`,
          [wId, id.TA, pId, id.TA],
        );

        const preparePublish = async () => {
          if (linkCase.kind === "navigation") {
            const nav = serializeNavigationForPublish(
              {
                label: `Menu ${linkCase.name}`,
                items: [
                  {
                    label: "Support Worker",
                    href: linkCase.href(wId),
                    openInNewTab: false,
                  },
                ],
              },
              sitePagePaths,
              undefined,
              ownHosts,
            );

            const navSite = randomUUID();
            await db.query(
              `insert into public.sites (id, tenant_id, name, is_default, status)
             values ($1, $2, $3, false, 'active')`,
              [navSite, id.TA, `R1 Site ${linkCase.name}`],
            );

            return {
              request: {
                tenant: id.TA,
                site: navSite,
                navDoc: docId,
                navUpdatedAt,
                navRefWorkers: nav.referencedWorkerIds,
                navRefFunds: nav.referencedFundIds,
              },
              fulfil: (intentId: string) =>
                fulfilPublishSql({
                  intentId,
                  navDoc: docId,
                  navUpdatedAt,
                  navBody: nav.body,
                  navRefWorkers: nav.referencedWorkerIds,
                  navRefFunds: nav.referencedFundIds,
                  digest: sha256(`r1-${linkCase.name}-${docId}`),
                }),
            };
          }

          const page = serializePageForPublish(
            {
              title: `Page ${linkCase.name}`,
              slug: `r1-${linkCase.name.toLowerCase()}`,
              family: "standard",
              layout: [
                {
                  blockType: "call-to-action",
                  headline: "Give",
                  buttonLabel: "Support",
                  buttonHref: linkCase.href(wId),
                },
              ],
            },
            { mediaAltById, sitePagePaths, ownHosts },
          );

          return {
            request: {
              tenant: id.TA,
              site: siteA,
              pageDoc: docId,
              pageVersion: verId,
              pageSlug: page.slug,
              subjectKind: "standard",
              refWorkers: page.referencedWorkerIds,
              refFunds: page.referencedFundIds,
              reach: "listed",
            },
            fulfil: (intentId: string) =>
              fulfilPublishSql({
                intentId,
                pageDoc: docId,
                pageVersion: verId,
                pageSlug: page.slug,
                pageBody: page.body,
                refWorkers: page.referencedWorkerIds,
                refFunds: page.referencedFundIds,
                digest: sha256(`r1-${linkCase.name}-${docId}`),
              }),
          };
        };

        const publish = await preparePublish();
        const req = await runAs(dev, requestPublishSql(publish.request));
        expect(req.ok, `${linkCase.name}: ${req.message}`).toBe(true);
        const intentId = readText(readColumn(req.row?.res, "intent_id"));
        const ful = await runService(publish.fulfil(intentId));
        expect(ful.ok, `${linkCase.name}: ${ful.message}`).toBe(true);

        await db.query("begin");

        try {
          await db.query(
            "update public.parties set security_level = 'restricted', security_level_source = 'manual' where id = $1",
            [pId],
          );

          const inTxHead = await db.query(
            "select status, release_id from public.site_release_heads where tenant_id = $1 and doc_id = $2",
            [id.TA, docId],
          );

          expect(inTxHead.rows[0], linkCase.name).toMatchObject({
            status: "withdrawn",
            release_id: null,
          });
          await db.query("commit");
        } catch (error) {
          await db.query("rollback").catch(() => undefined);
          throw error;
        }
      }
    });

    it("R3: Invariant 6 withdraws live releases on every trigger branch (do_not_publish, high_risk, project fund, block reference, navigation) and leaves unrelated workers and non-restricting edits live", async () => {
      const makeWorker = async (label: string) => {
        const partyId = randomUUID();
        const workerId = randomUUID();
        await db.query(
          `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
           values ($1, $2, $3, $4, 'standard', 'manual', false)`,
          [partyId, id.TA, label, `Field team ${workerId.slice(0, 8)}`],
        );
        await db.query(
          `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
           values ($1, $2, $3, null, $4)`,
          [workerId, id.TA, partyId, id.TA],
        );

        return { partyId, workerId };
      };

      const assertRemainsLiveOnNegatives = async (
        targetPartyId: string,
        docId: string,
        label: string,
      ) => {
        const bystander = await makeWorker(`Bystander ${label}`);
        await db.query(
          "update public.parties set security_level = 'restricted', do_not_publish = true where id = $1",
          [bystander.partyId],
        );

        let head = await scalar<{ status: string }>(
          "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
          [id.TA, docId],
        );

        expect(head?.status, `${label}: unrelated worker`).toBe("live");

        await db.query(
          "update public.parties set security_level = 'sensitive', public_alias = $2 where id = $1",
          [targetPartyId, `Alias ${label}`],
        );
        head = await scalar<{ status: string }>(
          "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
          [id.TA, docId],
        );
        expect(head?.status, `${label}: sensitive + alias`).toBe("live");

        await db.query(
          "update public.parties set security_level = 'standard' where id = $1",
          [targetPartyId],
        );
        head = await scalar<{ status: string }>(
          "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
          [id.TA, docId],
        );
        expect(head?.status, `${label}: back to standard`).toBe("live");
      };

      const publishPage = async (opts: {
        slug: string;
        subjectKind: "standard" | "missionary" | "project";
        missionary?: string | null;
        fund?: string | null;
        refWorkers?: string[];
        refFunds?: string[];
        reach?: "listed" | "link_only";
        blocks?: JsonBodyObject[];
      }) => {
        const docId = randomUUID();
        const verId = randomUUID();
        const body = { title: opts.slug, blocks: opts.blocks ?? [] };

        const req = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site: siteA,
            pageDoc: docId,
            pageVersion: verId,
            pageSlug: opts.slug,
            subjectKind: opts.subjectKind,
            missionary: opts.missionary ?? null,
            fund: opts.fund ?? null,
            refWorkers: opts.refWorkers ?? [],
            refFunds: opts.refFunds ?? [],
            reach: opts.reach ?? "listed",
            pageBody: body,
          }),
        );

        expect(req.ok, `${opts.slug}: ${req.message}`).toBe(true);
        const intentId = readText(readColumn(req.row?.res, "intent_id"));

        const ful = await runService(
          fulfilPublishSql({
            intentId,
            pageDoc: docId,
            pageVersion: verId,
            pageSlug: opts.slug,
            pageBody: body,
            refWorkers: opts.refWorkers ?? [],
            refFunds: opts.refFunds ?? [],
            digest: sha256(`r3-${opts.slug}-${docId}`),
          }),
        );

        expect(ful.ok, `${opts.slug}: ${ful.message}`).toBe(true);

        return docId;
      };

      const dnpWorker = await makeWorker("R3 DNP Worker");

      const dnpDoc = await publishPage({
        slug: "r3-dnp-page",
        subjectKind: "missionary",
        missionary: dnpWorker.workerId,
      });

      await assertRemainsLiveOnNegatives(dnpWorker.partyId, dnpDoc, "dnp");
      await db.query(
        "update public.parties set do_not_publish = true where id = $1",
        [dnpWorker.partyId],
      );
      await expect(
        scalar<{ status: string; withdrawal_cause: string | null }>(
          "select status, withdrawal_cause from public.site_release_heads where tenant_id = $1 and doc_id = $2",
          [id.TA, dnpDoc],
        ),
      ).resolves.toMatchObject({
        status: "withdrawn",
        withdrawal_cause: "worker_restriction",
      });

      const hrWorker = await makeWorker("R3 HighRisk Worker");

      const hrDoc = await publishPage({
        slug: "r3-high-risk-page",
        subjectKind: "missionary",
        missionary: hrWorker.workerId,
      });

      await assertRemainsLiveOnNegatives(hrWorker.partyId, hrDoc, "high_risk");
      await db.query(
        "update public.parties set security_level = 'high_risk', security_level_source = 'manual' where id = $1",
        [hrWorker.partyId],
      );
      expect(
        (
          await scalar<{ status: string }>(
            "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
            [id.TA, hrDoc],
          )
        )?.status,
      ).toBe("withdrawn");

      const restrictedToHrWorker = await makeWorker("R3 RestrictedToHR Worker");
      await db.query(
        "update public.parties set security_level = 'restricted', security_level_source = 'manual' where id = $1",
        [restrictedToHrWorker.partyId],
      );

      const r2hrDoc = await publishPage({
        slug: "r3-restricted-to-hr-page",
        subjectKind: "missionary",
        missionary: restrictedToHrWorker.workerId,
        reach: "link_only",
      });

      await db.query(
        "update public.parties set security_level = 'high_risk', security_level_source = 'manual' where id = $1",
        [restrictedToHrWorker.partyId],
      );
      expect(
        (
          await scalar<{ status: string }>(
            "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
            [id.TA, r2hrDoc],
          )
        )?.status,
      ).toBe("withdrawn");

      const projWorker = await makeWorker("R3 Project Worker");
      const projFundId = randomUUID();
      await db.query(
        `insert into public.funds (id, tenant_id, legal_entity_id, name, description, missionary_id, is_active)
         values ($1, $2, $2, 'R3 Project Fund', 'Project fund desc', $3, true)`,
        [projFundId, id.TA, projWorker.workerId],
      );

      const projDoc = await publishPage({
        slug: "r3-project-page",
        subjectKind: "project",
        fund: projFundId,
      });

      await assertRemainsLiveOnNegatives(
        projWorker.partyId,
        projDoc,
        "project",
      );
      await db.query(
        "update public.parties set security_level = 'restricted', security_level_source = 'manual' where id = $1",
        [projWorker.partyId],
      );
      expect(
        (
          await scalar<{ status: string }>(
            "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
            [id.TA, projDoc],
          )
        )?.status,
      ).toBe("withdrawn");

      const blockWorker = await makeWorker("R3 Block Worker");

      const blockDoc = await publishPage({
        slug: "r3-block-only-page",
        subjectKind: "standard",
        refWorkers: [blockWorker.workerId],
        blocks: [
          {
            blockType: "callToAction",
            buttonHref: `/workers/${blockWorker.workerId}`,
          },
        ],
      });

      await assertRemainsLiveOnNegatives(
        blockWorker.partyId,
        blockDoc,
        "block_worker",
      );
      await db.query(
        "update public.parties set security_level = 'restricted', security_level_source = 'manual' where id = $1",
        [blockWorker.partyId],
      );
      expect(
        (
          await scalar<{ status: string }>(
            "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
            [id.TA, blockDoc],
          )
        )?.status,
      ).toBe("withdrawn");

      const navWorker = await makeWorker("R3 Nav Worker");
      const navDocId = randomUUID();
      const navSite = randomUUID();
      await db.query(
        `insert into public.sites (id, tenant_id, name, is_default, status)
         values ($1, $2, 'R3 Nav Site', false, 'active')`,
        [navSite, id.TA],
      );
      const navUpdatedAt = "2026-12-01T11:00:00Z";

      const navReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: navSite,
          navDoc: navDocId,
          navUpdatedAt,
          navRefWorkers: [navWorker.workerId],
        }),
      );

      expect(navReq.ok, navReq.message).toBe(true);

      const navFul = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(navReq.row?.res, "intent_id")),
          navDoc: navDocId,
          navUpdatedAt,
          navBody: {
            label: "R3 Nav",
            items: [
              {
                label: "Support",
                href: `https://org-a.example/checkout?missionary_id=${navWorker.workerId}`,
                openInNewTab: false,
              },
            ],
          },
          navRefWorkers: [navWorker.workerId],
          digest: sha256(`r3-nav-${navDocId}`),
        }),
      );

      expect(navFul.ok, navFul.message).toBe(true);
      await assertRemainsLiveOnNegatives(navWorker.partyId, navDocId, "nav");
      await db.query(
        "update public.parties set security_level = 'restricted', security_level_source = 'manual' where id = $1",
        [navWorker.partyId],
      );
      expect(
        (
          await scalar<{ status: string }>(
            "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
            [id.TA, navDocId],
          )
        )?.status,
      ).toBe("withdrawn");
    });

    it("R6: contained media asset fails closed across delivery resolvers, lists/lookups, and upload/finalize commands without 500 or resurrection", async () => {
      const r6Ready = randomUUID();
      const r6Contained = randomUUID();
      const r6MinistryContained = randomUUID();

      for (const [assetId, tag] of [
        [r6Ready, "r6-ready"],
        [r6Contained, "r6-contained"],
        [r6MinistryContained, "r6-ministry-contained"],
      ] as const) {
        const hash = sha256(tag);
        await db.query(
          `insert into public.media_assets (
             id, tenant_id, status, declared_byte_size, declared_mime_type,
             mime_type, content_hash, master_key, variants, byte_size, width, height, created_by
           ) values (
             $1, $2, 'ready', 2048, 'image/jpeg',
             'image/jpeg', $3, $4,
             jsonb_build_object(
               'w320', jsonb_build_object('key', $5::text, 'width', 320, 'height', 240, 'byte_size', 512, 'mime_type', 'image/jpeg'),
               'w960', jsonb_build_object('key', $6::text, 'width', 960, 'height', 720, 'byte_size', 1024, 'mime_type', 'image/jpeg'),
               'w1600', jsonb_build_object('key', $7::text, 'width', 1600, 'height', 1200, 'byte_size', 2048, 'mime_type', 'image/jpeg')
             ),
             2048, 1600, 1200, $8
           )`,
          [
            assetId,
            id.TA,
            hash,
            `t/${id.TA}/master/${hash}`,
            `t/${id.TA}/variants/${hash}/w320.jpg`,
            `t/${id.TA}/variants/${hash}/w960.jpg`,
            `t/${id.TA}/variants/${hash}/w1600.jpg`,
            assetId === r6MinistryContained ? id.UM : id.UST,
          ],
        );
      }

      await db.query(
        `insert into public.ministry_media_uploads (tenant_id, asset_id, ministry_assignment_id, created_by)
         values ($1, $2, $3, $4)`,
        [id.TA, r6MinistryContained, id.mA, id.UM],
      );

      for (const target of [r6Contained, r6MinistryContained]) {
        const res = await runAs(
          dev,
          `select public.contain_media_asset(${lit(id.TA)}::uuid, ${lit(target)}::uuid, 'R6 containment proof') as res`,
        );

        expect(res.ok, res.message).toBe(true);
      }

      const containedRow = await scalar<{ status: string }>(
        "select status from public.media_assets where tenant_id = $1 and id = $2",
        [id.TA, r6Contained],
      );

      expect(containedRow?.status).toBe("contained");
      expect(MEDIA_STATUSES).toContain(containedRow?.status ?? "");

      const staffReadyRes = await runAs(
        dev,
        `select * from public.resolve_staff_media_access(${lit(r6Ready)}::uuid)`,
      );

      expect(staffReadyRes.ok, staffReadyRes.message).toBe(true);
      expect(staffReadyRes.rows).toHaveLength(1);

      const staffContainedRes = await runAs(
        dev,
        `select * from public.resolve_staff_media_access(${lit(r6Contained)}::uuid)`,
      );

      expect(staffContainedRes.ok, staffContainedRes.message).toBe(true);
      expect(staffContainedRes.rows).toHaveLength(0);

      for (const caller of [dev, missionaryA, donorA]) {
        const tenantContainedRes = await runAs(
          caller,
          `select * from public.resolve_signed_in_media_tenant(${lit(r6Contained)}::uuid)`,
        );

        expect(tenantContainedRes.ok, tenantContainedRes.message).toBe(true);
        expect(tenantContainedRes.rows).toHaveLength(0);

        const tenantMinistryRes = await runAs(
          caller,
          `select * from public.resolve_signed_in_media_tenant(${lit(r6MinistryContained)}::uuid)`,
        );

        expect(tenantMinistryRes.ok, tenantMinistryRes.message).toBe(true);
        expect(tenantMinistryRes.rows).toHaveLength(0);

        const accessMinistryRes = await runAs(
          caller,
          `select public.resolve_signed_in_media_access(${lit(r6MinistryContained)}::uuid) as readable`,
        );

        expect(accessMinistryRes.ok, accessMinistryRes.message).toBe(true);
        expect(accessMinistryRes.row?.readable).toBe(false);
      }

      const staffList = await runAs(
        dev,
        `select id, status from public.media_assets where id in (${lit(r6Ready)}::uuid, ${lit(r6Contained)}::uuid) order by status`,
      );

      expect(staffList.ok, staffList.message).toBe(true);
      expect(staffList.rows).toEqual([
        { id: r6Contained, status: "contained" },
        { id: r6Ready, status: "ready" },
      ]);

      const custodyLookup = await runAs(
        dev,
        `select a.id, a.tenant_id, a.status
           from public.media_assets a
           left join public.ministry_media_uploads u
             on u.tenant_id = a.tenant_id and u.asset_id = a.id
          where u.asset_id is null
            and a.id = ${lit(r6Contained)}::uuid
            and a.tenant_id = ${lit(id.TA)}::uuid`,
      );

      expect(custodyLookup.ok, custodyLookup.message).toBe(true);
      expect(custodyLookup.rows).toEqual([
        { id: r6Contained, tenant_id: id.TA, status: "contained" },
      ]);

      const missionaryAssets = await runAs(
        missionaryA,
        `select id, status from public.media_assets where id = ${lit(r6MinistryContained)}::uuid`,
      );

      expect(missionaryAssets.ok).toBe(true);
      expect(missionaryAssets.rows).toHaveLength(0);

      const missionaryUploads = await runAs(
        missionaryA,
        `select asset_id from public.ministry_media_uploads where asset_id = ${lit(r6MinistryContained)}::uuid`,
      );

      expect(missionaryUploads.ok, missionaryUploads.message).toBe(true);
      expect(missionaryUploads.rows).toHaveLength(0);

      const staffUploads = await runAs(
        dev,
        `select asset_id from public.ministry_media_uploads where asset_id = ${lit(r6MinistryContained)}::uuid`,
      );

      expect(staffUploads.ok, staffUploads.message).toBe(true);
      expect(staffUploads.rows).toEqual([{ asset_id: r6MinistryContained }]);

      for (const target of [r6Contained, r6MinistryContained]) {
        const hash = sha256(`retry-${target}`);

        const declared = await runService(
          `select public.declare_media_finalize(
             ${lit(id.TA)}::uuid,
             ${lit(target)}::uuid,
             ${lit(hash)},
             ${lit(`t/${id.TA}/master/${hash}`)},
             '{}'::jsonb,
             'image/jpeg',
             1024,
             800,
             600,
             now()
           ) as res`,
        );

        expect(declared.ok, declared.message).toBe(true);
        expect(declared.row?.res).toEqual({
          outcome: "terminal",
          status: "contained",
        });

        const published = await runService(
          `select public.publish_media_finalize(
             ${lit(id.TA)}::uuid,
             ${lit(target)}::uuid,
             ${lit(hash)},
             now()
           ) as res`,
        );

        expect(published.ok, published.message).toBe(true);
        expect(published.row?.res).toEqual({
          outcome: "terminal",
          status: "contained",
        });

        expect(
          (
            await scalar<{ status: string }>(
              "select status from public.media_assets where tenant_id = $1 and id = $2",
              [id.TA, target],
            )
          )?.status,
        ).toBe("contained");
      }

      const admitOwn = await runAs(
        missionaryA,
        `select public.admit_own_media_finalize(${lit(id.TA)}::uuid, ${lit(r6MinistryContained)}::uuid) as res`,
      );

      expect(admitOwn.ok).toBe(false);
      expect(admitOwn.code).toBe("42501");

      const containAuditsBefore = await rows<{ id: string }>(
        "select id from public.audit_logs where tenant_id = $1 and action = 'media_asset.contained' and resource_id = $2",
        [id.TA, r6Contained],
      );

      expect(containAuditsBefore).toHaveLength(1);

      const repeatContain = await runAs(
        dev,
        `select public.contain_media_asset(${lit(id.TA)}::uuid, ${lit(r6Contained)}::uuid, 'repeat') as res`,
      );

      expect(repeatContain.ok, repeatContain.message).toBe(true);
      expect(repeatContain.row?.res).toMatchObject({
        asset_id: r6Contained,
        status: "contained",
        already_contained: true,
      });

      const containAuditsAfter = await rows<{ id: string }>(
        "select id from public.audit_logs where tenant_id = $1 and action = 'media_asset.contained' and resource_id = $2",
        [id.TA, r6Contained],
      );

      expect(containAuditsAfter).toHaveLength(1);

      const uploadingAsset = randomUUID();
      await db.query(
        `insert into public.media_assets (
           id, tenant_id, status, declared_byte_size, declared_mime_type, created_by
         ) values ($1, $2, 'uploading', 1024, 'image/webp', $3)`,
        [uploadingAsset, id.TA, id.UST],
      );

      const containUploading = await runAs(
        dev,
        `select public.contain_media_asset(${lit(id.TA)}::uuid, ${lit(uploadingAsset)}::uuid, 'not ready') as res`,
      );

      expect(containUploading.ok).toBe(false);
      expect(containUploading.code).toBe("22023");

      const pageDoc = randomUUID();
      const pageVer = randomUUID();

      const pubReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "r6-contained-img",
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(pubReq.ok, pubReq.message).toBe(true);

      const pubFul = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(pubReq.row?.res, "intent_id")),
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "r6-contained-img",
          pageBody: { title: "Contained Image Page", layout: [] },
          mediaIds: [r6Contained],
          digest: sha256(`r6-contained-img-${pageDoc}`),
        }),
      );

      expect(pubFul.ok).toBe(false);
      expect(
        (
          await scalar<{ status: string }>(
            "select status from public.media_assets where tenant_id = $1 and id = $2",
            [id.TA, r6Contained],
          )
        )?.status,
      ).toBe("contained");
    });

    it("A6: database publish check admits external host links (partner.example, foreign org host, unverified claimed host) while refusing org verified hosts and Core shared hosts", async () => {
      const externalSite = randomUUID();
      await db.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'A6 Site', false, 'active')",
        [externalSite, id.TA],
      );
      const partnerFundId = randomUUID();
      const pageDoc = randomUUID();
      const pageVer = randomUUID();

      const pageBody = {
        schemaVersion: 1,
        family: "standard",
        title: "Partners",
        slug: "a6-partners",
        path: "/a6-partners",
        blocks: [
          {
            blockType: "call-to-action",
            headline: "Partner Project",
            buttonLabel: "Visit",
            buttonHref: `https://partner.example/projects/${partnerFundId}`,
          },
          {
            blockType: "call-to-action",
            headline: "Partner Worker",
            buttonLabel: "Visit Worker",
            buttonHref: `https://partner.example/workers/${workerDnp}`,
          },
          {
            blockType: "call-to-action",
            headline: "Foreign Org Host",
            buttonLabel: "Other Org",
            buttonHref: `https://org-b.example/projects/${fundB}`,
          },
          {
            blockType: "call-to-action",
            headline: "Claimed Unverified Host",
            buttonLabel: "Pending",
            buttonHref: `https://claimed-a.example/workers/${workerDnp}`,
          },
        ],
      };

      const reqOk = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: externalSite,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "a6-partners",
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(reqOk.ok, reqOk.message).toBe(true);

      const fulOk = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(reqOk.row?.res, "intent_id")),
          pageDoc,
          pageVersion: pageVer,
          pageSlug: "a6-partners",
          pageBody,
          digest: sha256(`a6-partners-${pageDoc}`),
        }),
      );

      expect(fulOk.ok, fulOk.message).toBe(true);

      const stored = await scalar<{
        referenced_worker_ids: string[];
        referenced_fund_ids: string[];
        referenced_page_paths: string[];
      }>(
        "select referenced_worker_ids, referenced_fund_ids, referenced_page_paths from public.site_releases where id = $1",
        [readText(readColumn(fulOk.row?.res, "page_release_id"))],
      );

      expect(stored?.referenced_worker_ids).toEqual([]);
      expect(stored?.referenced_fund_ids).toEqual([]);
      expect(stored?.referenced_page_paths).toEqual([]);

      for (const blockedHref of [
        `https://org-a.example/checkout?workerId=${workerDnp}`,
        `https://donor.asymmetric.al/checkout?missionary_id=${workerDnp}`,
        `/admin/api/admin/member-care/directory/${workerDnp}`,
        `/missionary/workers/${workerDnp}`,
      ]) {
        const badDoc = randomUUID();
        const badVer = randomUUID();

        const reqBad = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site: externalSite,
            pageDoc: badDoc,
            pageVersion: badVer,
            pageSlug: `a6-bad-${badDoc.slice(0, 8)}`,
            subjectKind: "standard",
            reach: "listed",
          }),
        );

        expect(reqBad.ok, reqBad.message).toBe(true);

        const fulBad = await runService(
          fulfilPublishSql({
            intentId: readText(readColumn(reqBad.row?.res, "intent_id")),
            pageDoc: badDoc,
            pageVersion: badVer,
            pageSlug: `a6-bad-${badDoc.slice(0, 8)}`,
            pageBody: {
              schemaVersion: 1,
              family: "standard",
              title: "Blocked",
              slug: `a6-bad-${badDoc.slice(0, 8)}`,
              path: `/a6-bad-${badDoc.slice(0, 8)}`,
              blocks: [
                {
                  blockType: "call-to-action",
                  headline: "Give",
                  buttonLabel: "Give",
                  buttonHref: blockedHref,
                },
              ],
            },
            digest: sha256(`a6-bad-${badDoc}`),
          }),
        );

        expect(fulBad.ok, blockedHref).toBe(false);
        expect(fulBad.code, blockedHref).toBe("42501");
      }
    });

    it("A1: same-site page-address links in blocks and navigation are checked, recorded, and withdrawn on restriction in both publish orders", async () => {
      const makeWorker = async (name: string) => {
        const partyId = randomUUID();
        const workerId = randomUUID();
        await db.query(
          `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
           values ($1, $2, $3, $4, 'standard', 'manual', false)`,
          [partyId, id.TA, name, `Alias ${workerId.slice(0, 6)}`],
        );
        await db.query(
          `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
           values ($1, $2, $3, null, $2)`,
          [workerId, id.TA, partyId],
        );

        return { partyId, workerId };
      };

      const siteOrder1 = randomUUID();
      const siteOrder2 = randomUUID();
      await db.query(
        `insert into public.sites (id, tenant_id, name, is_default, status) values
           ($1, $3, 'A1 Order 1', false, 'active'),
           ($2, $3, 'A1 Order 2', false, 'active')`,
        [siteOrder1, siteOrder2, id.TA],
      );

      const jane = await makeWorker("A1 Jane One");
      const janeSlug = `jane-one-${jane.workerId.slice(0, 8)}`;
      const janeDoc = randomUUID();
      const janeVer = randomUUID();

      const reqJane = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteOrder1,
          pageDoc: janeDoc,
          pageVersion: janeVer,
          pageSlug: janeSlug,
          subjectKind: "missionary",
          missionary: jane.workerId,
          reach: "listed",
        }),
      );

      expect(reqJane.ok, reqJane.message).toBe(true);

      const fulJane = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(reqJane.row?.res, "intent_id")),
          pageDoc: janeDoc,
          pageVersion: janeVer,
          pageSlug: janeSlug,
          pageBody: {
            schemaVersion: 1,
            family: "missionary",
            title: "Field Update",
            slug: janeSlug,
            path: `/${janeSlug}`,
            blocks: [],
          },
          digest: sha256(`a1-jane-${janeDoc}`),
        }),
      );

      expect(fulJane.ok, fulJane.message).toBe(true);

      const home1Doc = randomUUID();
      const home1Ver = randomUUID();
      const nav1Doc = randomUUID();
      const nav1Ts = "2026-12-01T14:00:00Z";

      const reqHome1 = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteOrder1,
          pageDoc: home1Doc,
          pageVersion: home1Ver,
          pageSlug: "home",
          subjectKind: "standard",
          navDoc: nav1Doc,
          navUpdatedAt: nav1Ts,
          reach: "listed",
        }),
      );

      expect(reqHome1.ok, reqHome1.message).toBe(true);

      const fulHome1 = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(reqHome1.row?.res, "intent_id")),
          pageDoc: home1Doc,
          pageVersion: home1Ver,
          pageSlug: "home",
          pageBody: {
            schemaVersion: 1,
            family: "standard",
            title: "Home",
            slug: "home",
            path: "/",
            blocks: [
              {
                blockType: "call-to-action",
                headline: "Team",
                buttonLabel: "Read Story",
                buttonHref: `/en/${janeSlug}/`,
              },
            ],
          },
          navDoc: nav1Doc,
          navUpdatedAt: nav1Ts,
          navBody: {
            label: "Main",
            items: [
              {
                label: "Team Member",
                href: `https://org-a.example/${janeSlug}`,
                openInNewTab: false,
              },
            ],
          },
          digest: sha256(`a1-home1-${home1Doc}`),
        }),
      );

      expect(fulHome1.ok, fulHome1.message).toBe(true);

      await db.query(
        "update public.parties set do_not_publish = true where id = $1",
        [jane.partyId],
      );

      const order1Heads = await rows<{
        doc_id: string;
        status: string;
        withdrawal_cause: string | null;
      }>(
        "select doc_id, status, withdrawal_cause from public.site_release_heads where tenant_id = $1 and site_id = $2",
        [id.TA, siteOrder1],
      );

      expect(order1Heads).toHaveLength(3);

      for (const h of order1Heads) {
        expect(h.status, h.doc_id).toBe("withdrawn");
        expect(h.withdrawal_cause, h.doc_id).toBe("worker_restriction");
      }

      const oliver = await makeWorker("A1 Oliver Two");
      const oliverSlug = `oliver-two-${oliver.workerId.slice(0, 8)}`;
      const home2Doc = randomUUID();
      const home2Ver = randomUUID();
      const nav2Doc = randomUUID();
      const nav2Ts = "2026-12-01T14:05:00Z";

      const reqHome2 = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteOrder2,
          pageDoc: home2Doc,
          pageVersion: home2Ver,
          pageSlug: "home",
          subjectKind: "standard",
          navDoc: nav2Doc,
          navUpdatedAt: nav2Ts,
          reach: "listed",
        }),
      );

      expect(reqHome2.ok, reqHome2.message).toBe(true);

      const fulHome2 = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(reqHome2.row?.res, "intent_id")),
          pageDoc: home2Doc,
          pageVersion: home2Ver,
          pageSlug: "home",
          pageBody: {
            schemaVersion: 1,
            family: "standard",
            title: "Home Two",
            slug: "home",
            path: "/",
            blocks: [
              {
                blockType: "hero",
                headline: "Welcome",
                primaryCtaLabel: "Meet Team",
                primaryCtaHref: `/${oliverSlug}`,
              },
            ],
          },
          navDoc: nav2Doc,
          navUpdatedAt: nav2Ts,
          navBody: {
            label: "Main Two",
            items: [
              {
                label: "Member Link",
                href: `https://org-a.example/${oliverSlug}/`,
                openInNewTab: false,
              },
            ],
          },
          digest: sha256(`a1-home2-${home2Doc}`),
        }),
      );

      expect(fulHome2.ok, fulHome2.message).toBe(true);

      const restrictedLinkOnlyDoc = randomUUID();
      const restrictedLinkOnlyVer = randomUUID();

      const reqRestrictedOnLinkedPath = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteOrder2,
          pageDoc: restrictedLinkOnlyDoc,
          pageVersion: restrictedLinkOnlyVer,
          pageSlug: oliverSlug,
          subjectKind: "missionary",
          missionary: workerRestricted,
          reach: "link_only",
        }),
      );

      expect(reqRestrictedOnLinkedPath.ok).toBe(false);
      expect(reqRestrictedOnLinkedPath.code).toBe("42501");

      const oliverDoc = randomUUID();
      const oliverVer = randomUUID();

      const reqOliver = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteOrder2,
          pageDoc: oliverDoc,
          pageVersion: oliverVer,
          pageSlug: oliverSlug,
          subjectKind: "missionary",
          missionary: oliver.workerId,
          reach: "listed",
        }),
      );

      expect(reqOliver.ok, reqOliver.message).toBe(true);

      const fulOliver = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(reqOliver.row?.res, "intent_id")),
          pageDoc: oliverDoc,
          pageVersion: oliverVer,
          pageSlug: oliverSlug,
          pageBody: {
            schemaVersion: 1,
            family: "missionary",
            title: "Profile",
            slug: oliverSlug,
            path: `/${oliverSlug}`,
            blocks: [],
          },
          digest: sha256(`a1-oliver-${oliverDoc}`),
        }),
      );

      expect(fulOliver.ok, fulOliver.message).toBe(true);

      await db.query(
        "update public.parties set do_not_publish = true where id = $1",
        [oliver.partyId],
      );

      const order2Heads = await rows<{
        doc_id: string;
        status: string;
        withdrawal_cause: string | null;
      }>(
        "select doc_id, status, withdrawal_cause from public.site_release_heads where tenant_id = $1 and site_id = $2",
        [id.TA, siteOrder2],
      );

      expect(order2Heads).toHaveLength(3);

      for (const h of order2Heads) {
        expect(h.status, h.doc_id).toBe("withdrawn");
        expect(h.withdrawal_cause, h.doc_id).toBe("worker_restriction");
      }
    });

    it("A2 and A3: screens every published field against withheld worker names at publish and withdraws caption/menu-only mentions on restriction (D-18, AL-2678 WP5-Expand: the worker's login, whose profile names it, is its account link, never missionaries.profile_id)", async () => {
      const siteScreen = randomUUID();
      await db.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'A2/A3 Site', false, 'active')",
        [siteScreen, id.TA],
      );

      const mariaParty = randomUUID();
      const mariaWorker = randomUUID();
      const mariaUser = randomUUID();
      const mariaFund = randomUUID();
      extraUsers.push(mariaUser);
      await db.query("insert into auth.users (id, email) values ($1, $2)", [
        mariaUser,
        `maria-${mariaUser.slice(0, 8)}@example.test`,
      ]);
      await db.query(
        `insert into public.profiles (id, email, first_name, last_name, full_name, role, tenant_id)
         values ($1, $2, 'María', 'Muñoz', 'María Muñoz', 'missionary', $3)
         on conflict (id) do update
           set first_name = excluded.first_name,
               last_name = excluded.last_name,
               full_name = excluded.full_name,
               tenant_id = excluded.tenant_id`,
        [mariaUser, `maria-${mariaUser.slice(0, 8)}@example.test`, id.TA],
      );
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'María Muñoz', 'Cypress Light', 'restricted', 'manual', false)`,
        [mariaParty, id.TA],
      );
      await db.query(
        `insert into private.party_restricted (party_id, tenant_id, legal_name, real_country, precise_location)
         values ($1, $2, 'Elena Vance', 'Sensitive Country', 'Northern Valley')`,
        [mariaParty, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, legal_entity_id)
         values ($1, $2, $3, $2)`,
        [mariaWorker, id.TA, mariaParty],
      );
      await db.query(
        "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
        [id.TA, mariaUser, mariaParty],
      );
      await db.query(
        `insert into public.ministry_profile_revisions (tenant_id, ministry_assignment_id, author_user_id, story, display_name, review_state)
         values ($1, $2, $3, 'Earlier story', 'Clara Prior', 'withdrawn')`,
        [id.TA, mariaWorker, mariaUser],
      );
      await db.query(
        `insert into public.funds (id, tenant_id, legal_entity_id, name, description, is_active, missionary_id, system_purpose)
         values ($1, $2, $2, 'Muñoz Family Outreach', 'Support', true, $3, null)`,
        [mariaFund, id.TA, mariaWorker],
      );

      const starterDoc = randomUUID();
      const starterVer = randomUUID();
      const starterSlug = `maria-munoz-${mariaWorker.slice(0, 8)}`;

      const starterReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteScreen,
          pageDoc: starterDoc,
          pageVersion: starterVer,
          pageSlug: starterSlug,
          subjectKind: "missionary",
          missionary: mariaWorker,
          reach: "link_only",
        }),
      );

      const starterRefusal = starterReq.ok
        ? await runService(
            fulfilPublishSql({
              intentId: readText(readColumn(starterReq.row?.res, "intent_id")),
              pageDoc: starterDoc,
              pageVersion: starterVer,
              pageSlug: starterSlug,
              pageBody: {
                schemaVersion: 1,
                family: "missionary",
                title: "María Muñoz — Give",
                slug: starterSlug,
                path: `/${starterSlug}`,
                blocks: [],
              },
              digest: sha256(`a2-starter-${starterDoc}`),
            }),
          )
        : starterReq;

      expect(starterRefusal.ok).toBe(false);
      expect(starterRefusal.code).toBe("42501");
      expect(starterRefusal.message).not.toMatch(
        /mar[ií]a|mu[nñ]oz|elena|vance|cypress/i,
      );

      const requiredWarnings = starterReq.ok
        ? [/page title/i, /page address/i]
        : [/page address/i];

      for (const warning of requiredWarnings) {
        expect(starterRefusal.message).toMatch(warning);
      }

      const aliasDoc = randomUUID();
      const aliasVer = randomUUID();
      const aliasSlug = `cypress-light-${mariaWorker.slice(0, 8)}`;

      const aliasReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteScreen,
          pageDoc: aliasDoc,
          pageVersion: aliasVer,
          pageSlug: aliasSlug,
          subjectKind: "missionary",
          missionary: mariaWorker,
          reach: "link_only",
        }),
      );

      expect(aliasReq.ok, aliasReq.message).toBe(true);

      const aliasFul = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(aliasReq.row?.res, "intent_id")),
          pageDoc: aliasDoc,
          pageVersion: aliasVer,
          pageSlug: aliasSlug,
          pageBody: {
            schemaVersion: 1,
            family: "missionary",
            title: "Cypress Light — Give",
            slug: aliasSlug,
            path: `/${aliasSlug}`,
            summary: "Pray for María and her teammates.",
            blocks: [],
          },
          digest: sha256(`a2-alias-${aliasDoc}`),
        }),
      );

      expect(aliasFul.ok, aliasFul.message).toBe(true);

      const refusedBodies: {
        label: string;
        body: JsonBodyObject;
      }[] = [
        {
          label: "folded display name in caption",
          body: {
            schemaVersion: 1,
            family: "standard",
            title: "Field Photos",
            slug: "a3-caption",
            path: "/a3-caption",
            blocks: [
              {
                blockType: "media-feature",
                mediaCaption: "Standing with Maria-Munoz! by the river",
              },
            ],
          },
        },
        {
          label: "legal name in testimonial attribution",
          body: {
            schemaVersion: 1,
            family: "standard",
            title: "Voices",
            slug: "a3-legal",
            path: "/a3-legal",
            blocks: [
              {
                blockType: "testimonial",
                quote: "Thankful for every partner.",
                attribution: "Elena Vance",
              },
            ],
          },
        },
        {
          label: "family, given order in seoDescription",
          body: {
            schemaVersion: 1,
            family: "standard",
            title: "Notes",
            slug: "a3-famgiven",
            path: "/a3-famgiven",
            seoDescription: "Report from Muñoz, María on coastal clinics",
            blocks: [],
          },
        },
        {
          label: "earlier profile revision display name in alt text",
          body: {
            schemaVersion: 1,
            family: "standard",
            title: "Gallery",
            slug: "a3-prior",
            path: "/a3-prior",
            blocks: [
              {
                blockType: "hero",
                headline: "Autumn",
                backgroundImageAlt: "Portrait of Clara Prior teaching",
              },
            ],
          },
        },
        {
          label: "worker fund name in body",
          body: {
            schemaVersion: 1,
            family: "standard",
            title: "Projects",
            slug: "a3-fundname",
            path: "/a3-fundname",
            summary: "Support Munoz Family Outreach this quarter.",
            blocks: [],
          },
        },
      ];

      for (const sample of refusedBodies) {
        const d = randomUUID();
        const v = randomUUID();
        const slug = readText(sample.body.slug);

        const r = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site: siteScreen,
            pageDoc: d,
            pageVersion: v,
            pageSlug: slug,
            subjectKind: "standard",
            reach: "listed",
          }),
        );

        expect(r.ok, sample.label).toBe(true);

        const f = await runService(
          fulfilPublishSql({
            intentId: readText(readColumn(r.row?.res, "intent_id")),
            pageDoc: d,
            pageVersion: v,
            pageSlug: slug,
            pageBody: sample.body,
            digest: sha256(`a3-${d}`),
          }),
        );

        expect(f.ok, sample.label).toBe(false);
        expect(f.code, sample.label).toBe("42501");
        expect(f.message, sample.label).not.toMatch(
          /mar[ií]a|mu[nñ]oz|elena|vance|clara|prior|cypress/i,
        );
      }

      const navBadDoc = randomUUID();
      const navBadTs = "2026-12-01T15:00:00Z";

      const navBadReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteScreen,
          navDoc: navBadDoc,
          navUpdatedAt: navBadTs,
          reach: "listed",
        }),
      );

      expect(navBadReq.ok, navBadReq.message).toBe(true);

      const navBadFul = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(navBadReq.row?.res, "intent_id")),
          navDoc: navBadDoc,
          navUpdatedAt: navBadTs,
          navBody: {
            label: "Main",
            items: [{ label: "Meet Elena Vance", href: "/team" }],
          },
          digest: sha256(`a3-nav-bad-${navBadDoc}`),
        }),
      );

      expect(navBadFul.ok).toBe(false);
      expect(navBadFul.code).toBe("42501");
      expect(navBadFul.message).not.toMatch(/elena|vance/i);

      const givenOnlyDoc = randomUUID();
      const givenOnlyVer = randomUUID();

      const givenReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteScreen,
          pageDoc: givenOnlyDoc,
          pageVersion: givenOnlyVer,
          pageSlug: "a3-given-only",
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(givenReq.ok, givenReq.message).toBe(true);

      const givenFul = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(givenReq.row?.res, "intent_id")),
          pageDoc: givenOnlyDoc,
          pageVersion: givenOnlyVer,
          pageSlug: "a3-given-only",
          pageBody: {
            schemaVersion: 1,
            family: "standard",
            title: "Community",
            slug: "a3-given-only",
            path: "/a3-given-only",
            summary:
              "Thank you Elena and Maria for helping out, plus Elena Vanceton.",
            blocks: [],
          },
          digest: sha256(`a3-given-only-${givenOnlyDoc}`),
        }),
      );

      expect(givenFul.ok, givenFul.message).toBe(true);

      const laterParty = randomUUID();
      const laterWorker = randomUUID();
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'Nora Brooks', 'Alder Creek', 'standard', 'manual', false)`,
        [laterParty, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
         values ($1, $2, $3, null, $2)`,
        [laterWorker, id.TA, laterParty],
      );

      const captionOnlyDoc = randomUUID();
      const captionOnlyVer = randomUUID();
      const navMentionDoc = randomUUID();
      const navMentionTs = "2026-12-01T15:10:00Z";

      const reqMention = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteScreen,
          pageDoc: captionOnlyDoc,
          pageVersion: captionOnlyVer,
          pageSlug: "a3-nora-caption",
          subjectKind: "standard",
          navDoc: navMentionDoc,
          navUpdatedAt: navMentionTs,
          reach: "listed",
        }),
      );

      expect(reqMention.ok, reqMention.message).toBe(true);

      const fulMention = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(reqMention.row?.res, "intent_id")),
          pageDoc: captionOnlyDoc,
          pageVersion: captionOnlyVer,
          pageSlug: "a3-nora-caption",
          pageBody: {
            schemaVersion: 1,
            family: "standard",
            title: "Spring Update",
            slug: "a3-nora-caption",
            path: "/a3-nora-caption",
            blocks: [
              {
                blockType: "testimonial",
                quote: "Great fellowship.",
                attribution: "Nora Brooks",
              },
            ],
          },
          navDoc: navMentionDoc,
          navUpdatedAt: navMentionTs,
          navBody: {
            label: "Main",
            items: [{ label: "Nora Brooks Blog", href: "/blog" }],
          },
          digest: sha256(`a3-mention-${captionOnlyDoc}`),
        }),
      );

      expect(fulMention.ok, fulMention.message).toBe(true);

      await db.query(
        "update public.parties set security_level = 'restricted', security_level_source = 'manual' where id = $1",
        [laterParty],
      );

      const withdrawnMentions = await rows<{
        doc_id: string;
        status: string;
        withdrawal_cause: string | null;
      }>(
        "select doc_id, status, withdrawal_cause from public.site_release_heads where tenant_id = $1 and doc_id in ($2, $3)",
        [id.TA, captionOnlyDoc, navMentionDoc],
      );

      expect(withdrawnMentions).toHaveLength(2);

      for (const h of withdrawnMentions) {
        expect(h.status, h.doc_id).toBe("withdrawn");
        expect(h.withdrawal_cause, h.doc_id).toBe("worker_restriction");
      }

      const unrelatedStillLive = await scalar<{ status: string }>(
        "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
        [id.TA, givenOnlyDoc],
      );

      expect(unrelatedStillLive?.status).toBe("live");
    });

    it("A4: redacts withdrawn and restricted-worker release identity from unaudited reads across all five roles and gates full release reveal behind audited safety.restrict_publication", async () => {
      const siteA4 = randomUUID();
      await db.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'A4 Site', false, 'active')",
        [siteA4, id.TA],
      );

      const otherOrgAdminUser = randomUUID();
      const otherOrgAdminMembership = randomUUID();
      extraUsers.push(otherOrgAdminUser);
      await db.query("insert into auth.users (id, email) values ($1, $2)", [
        otherOrgAdminUser,
        `a4-orgb-${otherOrgAdminUser.slice(0, 8)}@example.test`,
      ]);
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, is_tenant_admin, revoked_at)
         values ($1, $2, $3, 'staff', 'development', true, true, null)`,
        [otherOrgAdminMembership, otherOrgAdminUser, id.TB],
      );

      const orgBAdmin: Who = {
        sub: "US",
        headers: {
          "x-asym-tenant": id.TB,
          "x-asym-assignment": otherOrgAdminMembership,
        },
      };

      const runAsRaw = async (
        sub: string,
        headers: Record<string, string>,
        sql: string,
      ): Promise<Omit<CallOutcome, "hint">> => {
        await db.query("begin");
        const sessionId = await fixtureSessionId(db, "authenticated", sub);
        await db.query("set local role authenticated;");

        try {
          await db.query(
            `select set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true)`,
            [
              JSON.stringify({
                session_id: sessionId,
                sub,
                role: "authenticated",
              }),
              JSON.stringify(headers),
            ],
          );
          const res = await db.query<Outcome["rows"][number]>(sql);
          await db.query("commit");

          return {
            ok: true,
            code: null,
            message: "",
            row: res.rows[0],
            rows: res.rows,
          };
        } catch (error) {
          await db.query("rollback").catch(() => undefined);
          const err = pgError(error);

          return {
            ok: false,
            code: err.code ?? null,
            message: err.message ?? String(error),
            row: undefined,
            rows: [],
          };
        }
      };

      const workerParty = randomUUID();
      const workerId = randomUUID();
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'Hannah Mercer', 'Willow Cove', 'standard', 'manual', false)`,
        [workerParty, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
         values ($1, $2, $3, null, $2)`,
        [workerId, id.TA, workerParty],
      );

      const pageDoc = randomUUID();
      const pageVer = randomUUID();
      const slug = `hannah-mercer-${workerId.slice(0, 8)}`;

      const reqPub = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA4,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: slug,
          subjectKind: "missionary",
          missionary: workerId,
          reach: "listed",
        }),
      );

      expect(reqPub.ok, reqPub.message).toBe(true);
      const intentId = readText(readColumn(reqPub.row?.res, "intent_id"));

      const fulPub = await runService(
        fulfilPublishSql({
          intentId,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: slug,
          pageBody: {
            schemaVersion: 1,
            family: "missionary",
            title: "Hannah Mercer — Give",
            slug,
            path: `/${slug}`,
            blocks: [],
          },
          digest: sha256(`a4-pub-${pageDoc}`),
        }),
      );

      expect(fulPub.ok, fulPub.message).toBe(true);

      const releaseId = readText(
        readColumn(fulPub.row?.res, "page_release_id"),
      );

      const manualDoc = randomUUID();
      const manualVer = randomUUID();
      const manualSlug = `hannah-manual-${workerId.slice(0, 8)}`;

      const reqManual = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA4,
          pageDoc: manualDoc,
          pageVersion: manualVer,
          pageSlug: manualSlug,
          subjectKind: "missionary",
          missionary: workerId,
          reach: "listed",
        }),
      );

      expect(reqManual.ok, reqManual.message).toBe(true);

      const fulManual = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(reqManual.row?.res, "intent_id")),
          pageDoc: manualDoc,
          pageVersion: manualVer,
          pageSlug: manualSlug,
          pageBody: {
            schemaVersion: 1,
            family: "missionary",
            title: "Hannah Mercer Archive",
            slug: manualSlug,
            path: `/${manualSlug}`,
            blocks: [],
          },
          digest: sha256(`a4-manual-${manualDoc}`),
        }),
      );

      expect(fulManual.ok, fulManual.message).toBe(true);

      const manualRelease = readRequiredRow(
        await scalar<{ release_id: string }>(
          "select release_id::text from public.site_release_heads where tenant_id = $1 and doc_kind = 'page' and doc_id = $2",
          [id.TA, manualDoc],
        ),
      ).release_id;

      const manualWithdraw = await runAs(
        dev,
        `select public.withdraw_site_release(${lit(id.TA)}::uuid, ${lit(siteA4)}::uuid, 'page', ${lit(manualDoc)}::uuid, 'en', 'Paused before restriction', ${lit(manualRelease)}::uuid) as res`,
      );

      expect(manualWithdraw.ok, manualWithdraw.message).toBe(true);

      await db.query(
        "update public.parties set security_level = 'restricted', security_level_source = 'manual' where id = $1",
        [workerParty],
      );

      const publishAudit = await scalar<{ details: JsonBodyObject }>(
        "select details from public.audit_logs where tenant_id = $1 and action = 'site_release.published' and details->>'intent_id' = $2",
        [id.TA, intentId],
      );

      expect(publishAudit?.details.path).toBeUndefined();
      expect(JSON.stringify(publishAudit?.details ?? {})).not.toMatch(
        /hannah|mercer/i,
      );

      for (const roleSpec of [
        { label: "publisher", who: dev, seesMeta: true },
        { label: "staff without safety right", who: finance, seesMeta: true },
        {
          label: "staff with safety right (unaudited)",
          who: admin,
          seesMeta: true,
        },
        { label: "missionary", who: missionaryA, seesMeta: false },
      ]) {
        const metaRead = await runAs(
          roleSpec.who,
          `select id, doc_kind, doc_id, doc_version_id, reach, published_at from public.site_releases where id = ${lit(releaseId)}::uuid`,
        );

        expect(metaRead.ok, `${roleSpec.label} metadata`).toBe(true);
        expect(metaRead.rows, `${roleSpec.label} metadata rows`).toHaveLength(
          roleSpec.seesMeta ? 1 : 0,
        );

        for (const secretCol of [
          "body",
          "path",
          "subject_kind",
          "ministry_assignment_id",
          "fund_id",
          "referenced_worker_ids",
          "referenced_fund_ids",
          "referenced_page_paths",
          "screened_text",
        ]) {
          const secretRead = await runAs(
            roleSpec.who,
            `select ${secretCol} from public.site_releases where id = ${lit(releaseId)}::uuid`,
          );

          expect(secretRead.ok, `${roleSpec.label} ${secretCol}`).toBe(false);
          expect(secretRead.code, `${roleSpec.label} ${secretCol}`).toBe(
            "42501",
          );
        }

        const intentRead = await runAs(
          roleSpec.who,
          `select id from public.publish_intents where id = ${lit(intentId)}::uuid`,
        );

        expect(intentRead.ok, `${roleSpec.label} publish_intents`).toBe(false);
        expect(intentRead.code, `${roleSpec.label} publish_intents`).toBe(
          "42501",
        );

        const headRead = await runAs(
          roleSpec.who,
          `select doc_id, status, path, withdrawal_cause, updated_at from public.site_release_heads where doc_id in (${lit(pageDoc)}::uuid, ${lit(manualDoc)}::uuid) order by doc_id`,
        );

        expect(headRead.ok, `${roleSpec.label} heads`).toBe(true);

        expect(headRead.rows).toHaveLength(roleSpec.seesMeta ? 2 : 0);

        for (const h of headRead.rows) {
          expect(h.status).toBe("withdrawn");
          expect(h.path).toBeNull();
        }

        const restrictedHead = headRead.rows.find((r) => r.doc_id === pageDoc);
        expect(restrictedHead?.withdrawal_cause).toBe(
          roleSpec.seesMeta ? "worker_restriction" : undefined,
        );
      }

      const orgBMeta = await runAsRaw(
        otherOrgAdminUser,
        orgBAdmin.headers,
        `select id from public.site_releases where id = ${lit(releaseId)}::uuid`,
      );

      expect(orgBMeta.ok).toBe(true);
      expect(orgBMeta.rows).toHaveLength(0);

      const orgBHead = await runAsRaw(
        otherOrgAdminUser,
        orgBAdmin.headers,
        `select id from public.site_release_heads where doc_id = ${lit(pageDoc)}::uuid`,
      );

      expect(orgBHead.ok).toBe(true);
      expect(orgBHead.rows).toHaveLength(0);

      for (const denied of [
        { label: "publisher", who: dev },
        { label: "staff without safety right", who: finance },
        { label: "missionary", who: missionaryA },
      ]) {
        const res = await runAs(
          denied.who,
          `select public.reveal_site_release(${lit(id.TA)}::uuid, ${lit(releaseId)}::uuid, 'Investigating') as res`,
        );

        expect(res.ok, denied.label).toBe(false);
        expect(res.code, denied.label).toBe("42501");
      }

      const orgBRevealOwn = await runAsRaw(
        otherOrgAdminUser,
        orgBAdmin.headers,
        `select public.reveal_site_release(${lit(id.TB)}::uuid, ${lit(releaseId)}::uuid, 'Cross org') as res`,
      );

      expect(orgBRevealOwn.ok).toBe(false);
      expect(orgBRevealOwn.code).toBe("P0002");

      const orgBRevealA = await runAsRaw(
        otherOrgAdminUser,
        orgBAdmin.headers,
        `select public.reveal_site_release(${lit(id.TA)}::uuid, ${lit(releaseId)}::uuid, 'Cross org') as res`,
      );

      expect(orgBRevealA.ok).toBe(false);
      expect(orgBRevealA.code).toBe("42501");

      const blankReason = await runAs(
        admin,
        `select public.reveal_site_release(${lit(id.TA)}::uuid, ${lit(releaseId)}::uuid, '   ') as res`,
      );

      expect(blankReason.ok).toBe(false);
      expect(blankReason.code).toBe("22023");

      const revealed = await runAs(
        admin,
        `select public.reveal_site_release(${lit(id.TA)}::uuid, ${lit(releaseId)}::uuid, 'Safety audit review') as res`,
      );

      expect(revealed.ok, revealed.message).toBe(true);
      expect(revealed.row?.res).toMatchObject({
        release_id: releaseId,
        path: `/${slug}`,
        subject_kind: "missionary",
        ministry_assignment_id: workerId,
        body: { title: "Hannah Mercer — Give" },
      });

      const revealAudits = await rows<{
        user_id: string;
        action: string;
        resource_id: string;
        details: JsonBodyObject;
      }>(
        "select user_id, action, resource_id, details from public.audit_logs where tenant_id = $1 and action = 'site_release.revealed' and resource_id = $2",
        [id.TA, releaseId],
      );

      expect(revealAudits).toHaveLength(1);
      expect(readRequiredRow(revealAudits[0]).user_id).toBe(id.US);
      expect(readRequiredRow(revealAudits[0]).details).toEqual({
        assignment_id: id.mS,
        reason: "Safety audit review",
      });
      expect(
        JSON.stringify(readRequiredRow(revealAudits[0]).details),
      ).not.toMatch(/hannah|mercer|willow/i);
    });

    it("B7: a menu-only publish always resolves to listed in the intent, response, release, and audit log", async () => {
      const siteB7 = randomUUID();
      await db.query(
        `insert into public.sites (id, tenant_id, name, is_default, status)
         values ($1, $2, 'B7 Menu Site', false, 'active')`,
        [siteB7, id.TA],
      );
      const navDoc = randomUUID();
      const navUpdatedAt = "2026-12-01T10:00:00.000Z";

      const navBody = {
        label: "Main",
        items: [{ label: "Home", href: "/" }],
      };

      const req = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteB7,
          navDoc,
          navUpdatedAt,
          reach: "link_only",
          navBody,
        }),
      );

      expect(req.ok, req.message).toBe(true);

      const intentRes = readRow(readColumn(req.row, "res"));

      expect(intentRes.resolved_reach).toBe("listed");

      const intentRow = await scalar<{ resolved_reach: string }>(
        "select resolved_reach from public.publish_intents where tenant_id = $1 and id = $2",
        [id.TA, intentRes.intent_id],
      );

      expect(intentRow?.resolved_reach).toBe("listed");

      const ful = await runService(
        fulfilPublishSql({
          intentId: readText(intentRes.intent_id),
          navDoc,
          navUpdatedAt,
          navBody,
          digest: sha256(`b7-nav-${navDoc}`),
        }),
      );

      expect(ful.ok, ful.message).toBe(true);

      const fulRes = readRow(readColumn(ful.row, "res"));

      expect(fulRes.reach).toBe("listed");

      const relRow = await scalar<{ reach: string }>(
        "select reach from public.site_releases where tenant_id = $1 and id = $2",
        [id.TA, fulRes.navigation_release_id],
      );

      expect(relRow?.reach).toBe("listed");

      const auditRow = await scalar<{ details: { reach?: string } }>(
        "select details from public.audit_logs where tenant_id = $1 and action = 'site_release.published' and details->>'intent_id' = $2",
        [id.TA, intentRes.intent_id],
      );

      expect(auditRow?.details?.reach).toBe("listed");
    });

    it("B8: fulfil uses the reach resolved by the intent even when the organization default changes mid-publish", async () => {
      const setLinkOnly = await runAs(
        admin,
        `select public.set_publication_reach_default(${lit(id.TA)}::uuid, 'link_only', 'B8 start default') as res`,
      );

      expect(setLinkOnly.ok, setLinkOnly.message).toBe(true);

      const pageDoc = randomUUID();
      const pageVer = randomUUID();
      const slug = `b8-mid-change-${pageDoc.slice(0, 8)}`;
      const pageBody = { title: "B8 Reach Test", blocks: [] };

      const req = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteA,
          pageDoc,
          pageVersion: pageVer,
          pageSlug: slug,
          subjectKind: "standard",
          reach: null,
          pageBody,
        }),
      );

      expect(req.ok, req.message).toBe(true);

      const intentRes = readRow(readColumn(req.row, "res"));

      expect(intentRes.resolved_reach).toBe("link_only");

      const setListed = await runAs(
        admin,
        `select public.set_publication_reach_default(${lit(id.TA)}::uuid, 'listed', 'B8 mid-publish flip') as res`,
      );

      expect(setListed.ok, setListed.message).toBe(true);

      const ful = await runService(
        fulfilPublishSql({
          intentId: readText(intentRes.intent_id),
          pageDoc,
          pageVersion: pageVer,
          pageSlug: slug,
          pageBody,
          digest: sha256(`b8-page-${pageDoc}`),
        }),
      );

      expect(ful.ok, ful.message).toBe(true);

      const fulRes = readRow(readColumn(ful.row, "res"));

      expect(fulRes.reach).toBe("link_only");

      const relRow = await scalar<{ reach: string }>(
        "select reach from public.site_releases where tenant_id = $1 and id = $2",
        [id.TA, fulRes.page_release_id],
      );

      expect(relRow?.reach).toBe("link_only");

      const auditRow = await scalar<{ details: { reach?: string } }>(
        "select details from public.audit_logs where tenant_id = $1 and action = 'site_release.published' and details->>'intent_id' = $2",
        [id.TA, intentRes.intent_id],
      );

      expect(auditRow?.details?.reach).toBe("link_only");
    });

    it("A7(b): withdraw_restricted_site_releases has no dead branches and every surviving WHEN clause and body branch is strictly necessary", async () => {
      const fnDefRow = await scalar<{ def: string }>(
        "select pg_get_functiondef('private.withdraw_site_releases_for_parties(uuid,uuid[],boolean)'::regprocedure) as def",
      );

      const fnDef = readRequiredRow(fnDefRow).def;
      expect(fnDef).not.toMatch(/with\s+recursive/i);
      expect(fnDef).toContain("private.judge_live_site_heads(");

      const judgeDefRow = await scalar<{ def: string }>(
        "select pg_get_functiondef('private.judge_live_site_heads(uuid,uuid[],text[])'::regprocedure) as def",
      );

      const judgeDef = readRequiredRow(judgeDefRow).def;
      expect(judgeDef).not.toMatch(/with\s+recursive/i);

      const trigDefRow = await scalar<{ def: string }>(
        `select pg_get_triggerdef(oid) as def
           from pg_trigger
          where tgrelid = 'public.parties'::regclass
            and tgname = 'parties_withdraw_site_releases'
            and not tgisinternal`,
      );

      const trigDef = readRequiredRow(trigDefRow).def;

      const siteA7b = randomUUID();
      await db.query(
        `insert into public.sites (id, tenant_id, name, is_default, status)
         values ($1, $2, 'A7b Trigger Site', false, 'active')`,
        [siteA7b, id.TA],
      );
      const partyId = randomUUID();
      const workerId = randomUUID();
      const refSlug = `a7b-ref-${partyId.slice(0, 8)}`;
      const textSlug = `a7b-text-${partyId.slice(0, 8)}`;
      const linkSlug = `a7b-link-${partyId.slice(0, 8)}`;
      const refDoc = randomUUID();
      const textDoc = randomUUID();
      const linkDoc = randomUUID();

      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'Nadia Brooks', 'Birch Ridge', 'standard', 'manual', false)`,
        [partyId, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
         values ($1, $2, $3, null, $2)`,
        [workerId, id.TA, partyId],
      );

      const pubOne = async (
        docId: string,
        slug: string,
        opts: {
          subjectKind?: "standard" | "missionary";
          missionary?: string | null;
          workers?: string[];
          refPaths?: string[];
          reach?: "listed" | "link_only";
          body: JsonBodyObject;
        },
      ) => {
        const verId = randomUUID();

        const req = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site: siteA7b,
            pageDoc: docId,
            pageVersion: verId,
            pageSlug: slug,
            subjectKind: opts.subjectKind ?? "standard",
            missionary: opts.missionary ?? null,
            refWorkers: opts.workers ?? [],
            pageRefPaths: opts.refPaths ?? [],
            reach: opts.reach ?? "listed",
            pageBody: opts.body,
          }),
        );

        expect(req.ok, req.message).toBe(true);

        const ful = await runService(
          fulfilPublishSql({
            intentId: readText(readColumn(req.row, "res", "intent_id")),
            pageDoc: docId,
            pageVersion: verId,
            pageSlug: slug,
            refWorkers: opts.workers ?? [],
            pageRefPaths: opts.refPaths ?? [],
            pageBody: opts.body,
            digest: sha256(`a7b-${docId}-${verId}`),
          }),
        );

        expect(ful.ok, ful.message).toBe(true);
      };

      await pubOne(linkDoc, linkSlug, {
        refPaths: [`/${refSlug}`],
        body: {
          title: "Regional Overview",
          blocks: [
            {
              blockType: "callToAction",
              buttonHref: `/${refSlug}`,
              buttonLabel: "Meet the team",
            },
          ],
        },
      });
      await pubOne(refDoc, refSlug, {
        subjectKind: "missionary",
        missionary: workerId,
        reach: "link_only",
        body: { title: "Team Member Profile", blocks: [] },
      });
      await pubOne(textDoc, textSlug, {
        body: { title: "Newsletter featuring Nadia Brooks", blocks: [] },
      });

      const tx = new Client({ connectionString: ADMIN_URL });
      await tx.connect();

      try {
        await tx.query("begin");

        const headStatus = async (docId: string) =>
          (
            await tx.query<{ status: string }>(
              "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
              [id.TA, docId],
            )
          ).rows[0]?.status;

        await tx.query("savepoint baseline");
        await tx.query(
          "update public.parties set security_level = 'restricted' where tenant_id = $1 and id = $2",
          [id.TA, partyId],
        );
        await expect(headStatus(refDoc)).resolves.toBe("withdrawn");
        await expect(headStatus(textDoc)).resolves.toBe("withdrawn");
        await expect(headStatus(linkDoc)).resolves.toBe("withdrawn");
        await tx.query("rollback to savepoint baseline");

        await tx.query("savepoint m_when_restricted");
        await tx.query(
          "drop trigger parties_withdraw_site_releases on public.parties",
        );
        await tx.query(
          `create trigger parties_withdraw_site_releases
             after update of security_level, do_not_publish on public.parties
             for each row
             when (
               (new.security_level = 'high_risk' and old.security_level is distinct from 'high_risk')
               or (new.do_not_publish is true and old.do_not_publish is not true)
             )
             execute function private.withdraw_restricted_site_releases()`,
        );
        await tx.query(
          "update public.parties set security_level = 'restricted' where tenant_id = $1 and id = $2",
          [id.TA, partyId],
        );
        await expect(headStatus(refDoc)).resolves.toBe("live");
        await tx.query("rollback to savepoint m_when_restricted");

        await tx.query("savepoint m_when_high_risk");
        await tx.query(
          "drop trigger parties_withdraw_site_releases on public.parties",
        );
        await tx.query(
          "update public.parties set security_level = 'restricted' where tenant_id = $1 and id = $2",
          [id.TA, partyId],
        );
        await expect(headStatus(refDoc)).resolves.toBe("live");
        await tx.query(
          `create trigger parties_withdraw_site_releases
             after update of security_level, do_not_publish on public.parties
             for each row
             when (
               (new.security_level = 'restricted' and old.security_level not in ('restricted', 'high_risk'))
               or (new.do_not_publish is true and old.do_not_publish is not true)
             )
             execute function private.withdraw_restricted_site_releases()`,
        );
        await tx.query(
          "update public.parties set security_level = 'high_risk' where tenant_id = $1 and id = $2",
          [id.TA, partyId],
        );
        await expect(headStatus(refDoc)).resolves.toBe("live");
        await tx.query("rollback to savepoint m_when_high_risk");

        await tx.query("savepoint m_when_dnp");
        await tx.query(
          "drop trigger parties_withdraw_site_releases on public.parties",
        );
        await tx.query(
          `create trigger parties_withdraw_site_releases
             after update of security_level, do_not_publish on public.parties
             for each row
             when (
               (new.security_level = 'restricted' and old.security_level not in ('restricted', 'high_risk'))
               or (new.security_level = 'high_risk' and old.security_level is distinct from 'high_risk')
             )
             execute function private.withdraw_restricted_site_releases()`,
        );
        await tx.query(
          "update public.parties set do_not_publish = true where tenant_id = $1 and id = $2",
          [id.TA, partyId],
        );
        await expect(headStatus(refDoc)).resolves.toBe("live");
        await tx.query("rollback to savepoint m_when_dnp");

        await tx.query("savepoint m_body_workers");

        const fnNoWorkers = judgeDef.replace(
          "w.worker_id = ANY(p_worker_ids)",
          "FALSE",
        );

        expect(fnNoWorkers).not.toBe(judgeDef);
        await tx.query(fnNoWorkers);
        await tx.query(
          "update public.parties set security_level = 'restricted' where tenant_id = $1 and id = $2",
          [id.TA, partyId],
        );
        await expect(headStatus(refDoc)).resolves.toBe("live");
        await tx.query("rollback to savepoint m_body_workers");

        await tx.query("savepoint m_body_screened");

        const fnNoScreened = fnDef.replace(
          "private.withheld_folded_names_for_parties(p_tenant_id, NULL)",
          "'{}'::TEXT[]",
        );

        expect(fnNoScreened).not.toBe(fnDef);
        await tx.query(fnNoScreened);
        await tx.query(
          "update public.parties set security_level = 'restricted' where tenant_id = $1 and id = $2",
          [id.TA, partyId],
        );
        await expect(headStatus(textDoc)).resolves.toBe("live");
        await tx.query("rollback to savepoint m_body_screened");

        await tx.query("savepoint m_link_target");

        const fnNoTarget = judgeDef.replace(
          "SELECT head_id, ministry_assignment_id FROM targets WHERE ministry_assignment_id IS NOT NULL",
          "SELECT head_id, ministry_assignment_id FROM targets WHERE FALSE",
        );

        expect(fnNoTarget).not.toBe(judgeDef);
        await tx.query(fnNoTarget);
        await tx.query(
          "update public.parties set security_level = 'restricted' where tenant_id = $1 and id = $2",
          [id.TA, partyId],
        );
        await expect(headStatus(linkDoc)).resolves.toBe("live");
        await tx.query("rollback to savepoint m_link_target");

        expect(trigDef).toContain("parties_withdraw_site_releases");
        await tx.query("rollback");
      } finally {
        await tx.query("rollback").catch(() => undefined);
        await tx.end().catch(() => undefined);
      }
    });

    it.each(["explicit path", "literal index link"] as const)(
      "request and fulfil refuse a listed link to a restricted live Page via %s",
      async (source) => {
        const site18 = randomUUID();
        await db.query(
          "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, '3b item 18 Site', false, 'active')",
          [site18, id.TA],
        );

        const cedarSlug =
          source === "literal index link"
            ? "home"
            : `cedar-18-${site18.slice(0, 8)}`;

        const listSlug = `list-18-${site18.slice(0, 8)}`;

        const serialized = serializePageForPublish(
          {
            title: "Updates",
            slug: listSlug,
            layout: [
              {
                blockType: "call-to-action",
                headline: "From the field",
                buttonLabel: "Home",
                buttonHref: "/index",
              },
            ],
          },
          { mediaAltById: new Map(), sitePagePaths: new Map() },
        );

        const references =
          source === "literal index link"
            ? {
                pageBody: serialized.body,
                pageRefPaths: serialized.referencedPagePaths,
              }
            : { pageRefPaths: [`/${cedarSlug}`] };

        const cedarDoc = randomUUID();
        const cedarVer = randomUUID();

        const cedarReq = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site: site18,
            pageDoc: cedarDoc,
            pageVersion: cedarVer,
            pageSlug: cedarSlug,
            subjectKind: "missionary",
            missionary: workerRestricted,
            reach: "link_only",
          }),
        );

        expect(cedarReq.ok, cedarReq.message).toBe(true);

        const cedarFul = await runService(
          fulfilPublishSql({
            intentId: readText(readColumn(cedarReq.row, "res", "intent_id")),
            pageDoc: cedarDoc,
            pageVersion: cedarVer,
            pageSlug: cedarSlug,
            pageBody: { title: "Cedar Hope", blocks: [] },
            digest: sha256(`3b-18-${cedarDoc}`),
          }),
        );

        expect(cedarFul.ok, cedarFul.message).toBe(true);

        const refused = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site: site18,
            pageDoc: randomUUID(),
            pageVersion: randomUUID(),
            pageSlug: listSlug,
            subjectKind: "standard",
            reach: "listed",
            ...references,
          }),
        );

        expect(refused.ok, "the reference must reach request").toBe(false);
        expect(refused.message).toMatch(/cannot be published as listed/);

        const laterDoc = randomUUID();
        const laterVer = randomUUID();
        const laterSlug = `later-18-${site18.slice(0, 8)}`;

        const laterReq = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site: site18,
            pageDoc: laterDoc,
            pageVersion: laterVer,
            pageSlug: laterSlug,
            subjectKind: "standard",
            reach: "listed",
          }),
        );

        expect(laterReq.ok, laterReq.message).toBe(true);

        const laterFul = await runService(
          fulfilPublishSql({
            intentId: readText(readColumn(laterReq.row, "res", "intent_id")),
            pageDoc: laterDoc,
            pageVersion: laterVer,
            pageSlug: laterSlug,
            pageBody:
              source === "literal index link"
                ? serialized.body
                : { title: "Updates", blocks: [] },
            pageRefPaths: source === "explicit path" ? [`/${cedarSlug}`] : [],
            digest: sha256(`3b-18-${laterDoc}`),
          }),
        );

        expect(laterFul.ok, "the reference must reach fulfil").toBe(false);
        expect(laterFul.message).toMatch(/cannot be published as listed/);
        expect(
          (
            await rows<{ doc_id: string }>(
              "select doc_id from public.site_release_heads where tenant_id = $1 and site_id = $2 and status = 'live'",
              [id.TA, site18],
            )
          ).map((r) => r.doc_id),
        ).toEqual([cedarDoc]);
      },
    );

    it("N1: a one-word name from any source is never matched alone at publish or on restriction", async () => {
      const siteN1 = randomUUID();
      await db.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'N1 Site', false, 'active')",
        [siteN1, id.TA],
      );

      const graceUser = randomUUID();
      const graceParty = randomUUID();
      const graceWorker = randomUUID();
      const graceFund = randomUUID();
      extraUsers.push(graceUser);
      await db.query("insert into auth.users (id, email) values ($1, $2)", [
        graceUser,
        `grace-${graceUser.slice(0, 8)}@example.test`,
      ]);
      await db.query(
        `insert into public.profiles (id, email, display_name, full_name, role, tenant_id)
         values ($1, $2, 'Hope', 'Grace', 'missionary', $3)
         on conflict (id) do update
           set display_name = excluded.display_name,
               full_name = excluded.full_name,
               tenant_id = excluded.tenant_id`,
        [graceUser, `grace-${graceUser.slice(0, 8)}@example.test`, id.TA],
      );
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'Grace', 'Cedar Valley', 'standard', 'manual', false)`,
        [graceParty, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
         values ($1, $2, $3, $4, $2)`,
        [graceWorker, id.TA, graceParty, graceUser],
      );
      await db.query(
        `insert into public.ministry_profile_revisions (tenant_id, ministry_assignment_id, author_user_id, story, display_name, review_state)
         values ($1, $2, $3, 'Story', 'Faith', 'withdrawn')`,
        [id.TA, graceWorker, graceUser],
      );
      await db.query(
        `insert into public.funds (id, tenant_id, legal_entity_id, name, description, is_active, missionary_id, system_purpose)
         values ($1, $2, $2, 'Mercy', 'Support', true, $3, null)`,
        [graceFund, id.TA, graceWorker],
      );

      const dnpParty = randomUUID();
      const dnpWorker = randomUUID();
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'Samuel Mercer', 'Christian', 'restricted', 'manual', true)`,
        [dnpParty, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
         values ($1, $2, $3, null, $2)`,
        [dnpWorker, id.TA, dnpParty],
      );

      const liveDoc = randomUUID();
      const liveVer = randomUUID();
      const liveSlug = `n1-welcome-${liveDoc.slice(0, 8)}`;

      const liveBody = {
        schemaVersion: 1,
        family: "standard",
        title: "Grace and Hope",
        slug: liveSlug,
        path: `/${liveSlug}`,
        summary: "Faith, Mercy, and Christian fellowship across our work.",
        blocks: [],
      };

      const reqLive = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteN1,
          pageDoc: liveDoc,
          pageVersion: liveVer,
          pageSlug: liveSlug,
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(reqLive.ok, reqLive.message).toBe(true);

      const fulLive = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(reqLive.row, "res", "intent_id")),
          pageDoc: liveDoc,
          pageVersion: liveVer,
          pageSlug: liveSlug,
          pageBody: liveBody,
          digest: sha256(`n1-live-${liveDoc}`),
        }),
      );

      expect(fulLive.ok, fulLive.message).toBe(true);

      await db.query(
        "update public.parties set security_level = 'restricted' where tenant_id = $1 and id = $2",
        [id.TA, graceParty],
      );

      const afterRestrict = await scalar<{ status: string }>(
        "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
        [id.TA, liveDoc],
      );

      expect(afterRestrict?.status).toBe("live");

      const nextDoc = randomUUID();
      const nextVer = randomUUID();
      const nextSlug = `n1-next-${nextDoc.slice(0, 8)}`;

      const nextBody = {
        schemaVersion: 1,
        family: "standard",
        title: "Living in Grace and Christian Mercy",
        slug: nextSlug,
        path: `/${nextSlug}`,
        summary: "Stories of Hope and Faith.",
        blocks: [],
      };

      const reqNext = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteN1,
          pageDoc: nextDoc,
          pageVersion: nextVer,
          pageSlug: nextSlug,
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(reqNext.ok, reqNext.message).toBe(true);

      const fulNext = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(reqNext.row, "res", "intent_id")),
          pageDoc: nextDoc,
          pageVersion: nextVer,
          pageSlug: nextSlug,
          pageBody: nextBody,
          digest: sha256(`n1-next-${nextDoc}`),
        }),
      );

      expect(fulNext.ok, fulNext.message).toBe(true);

      const twoWordDoc = randomUUID();
      const twoWordVer = randomUUID();
      const twoWordSlug = `n1-two-word-${twoWordDoc.slice(0, 8)}`;

      const twoWordBody = {
        schemaVersion: 1,
        family: "standard",
        title: "Letter from Samuel Mercer",
        slug: twoWordSlug,
        path: `/${twoWordSlug}`,
        blocks: [],
      };

      const reqTwoWord = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteN1,
          pageDoc: twoWordDoc,
          pageVersion: twoWordVer,
          pageSlug: twoWordSlug,
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(reqTwoWord.ok, reqTwoWord.message).toBe(true);

      const fulTwoWord = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(reqTwoWord.row, "res", "intent_id")),
          pageDoc: twoWordDoc,
          pageVersion: twoWordVer,
          pageSlug: twoWordSlug,
          pageBody: twoWordBody,
          digest: sha256(`n1-two-word-${twoWordDoc}`),
        }),
      );

      expect(fulTwoWord.ok).toBe(false);
      expect(fulTwoWord.code).toBe("42501");
      expect(fulTwoWord.message).toMatch(/page title/i);
      expect(fulTwoWord.message).not.toMatch(/samuel|mercer/i);
    });

    it("N2: matches withheld names across bold, link, and soft line breaks inside one block while preserving block boundaries at publish and on restriction", async () => {
      const siteN2 = randomUUID();
      await db.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'N2 Site', false, 'active')",
        [siteN2, id.TA],
      );

      const janeParty = randomUUID();
      const janeWorker = randomUUID();
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'Jane Lee', 'Pine Brook', 'standard', 'manual', false)`,
        [janeParty, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
         values ($1, $2, $3, null, $2)`,
        [janeWorker, id.TA, janeParty],
      );

      const makeRichBody = (slug: string, children: JsonBodyObject[]) => ({
        schemaVersion: 1,
        family: "standard",
        title: "Regional Update",
        slug,
        path: `/${slug}`,
        blocks: [
          {
            blockType: "rich-text",
            heading: "Stories",
            body: {
              root: {
                type: "root",
                version: 1,
                children,
              },
            },
          },
        ],
      });

      const boldChildren = [
        {
          type: "paragraph",
          version: 1,
          children: [
            { type: "text", text: "Pray for ", format: 0, version: 1 },
            { type: "text", text: "Jane ", format: 1, version: 1 },
            { type: "text", text: "Lee", format: 0, version: 1 },
            { type: "text", text: " this week.", format: 0, version: 1 },
          ],
        },
      ];

      const linkChildren = [
        {
          type: "paragraph",
          version: 1,
          children: [
            { type: "text", text: "Meet ", format: 0, version: 1 },
            {
              type: "link",
              version: 1,
              fields: { linkType: "custom", url: "/updates", newTab: false },
              children: [{ type: "text", text: "Jane", format: 0, version: 1 }],
            },
            { type: "text", text: " Lee today.", format: 0, version: 1 },
          ],
        },
      ];

      const breakChildren = [
        {
          type: "paragraph",
          version: 1,
          children: [
            { type: "text", text: "Jane", format: 0, version: 1 },
            { type: "linebreak", version: 1 },
            { type: "text", text: "Lee", format: 0, version: 1 },
          ],
        },
      ];

      const siblingParaChildren = [
        {
          type: "paragraph",
          version: 1,
          children: [
            { type: "text", text: "Pray for Jane", format: 0, version: 1 },
          ],
        },
        {
          type: "paragraph",
          version: 1,
          children: [
            {
              type: "text",
              text: "Lee is a valley town.",
              format: 0,
              version: 1,
            },
          ],
        },
      ];

      const nestedListChildren = [
        {
          type: "list",
          listType: "bullet",
          version: 1,
          children: [
            {
              type: "listitem",
              version: 1,
              children: [
                {
                  type: "text",
                  text: "Coordinator Jane",
                  format: 0,
                  version: 1,
                },
                {
                  type: "list",
                  listType: "bullet",
                  version: 1,
                  children: [
                    {
                      type: "listitem",
                      version: 1,
                      children: [
                        {
                          type: "text",
                          text: "Lee region updates",
                          format: 0,
                          version: 1,
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ];

      const publishPage = async (
        slugPrefix: string,
        children: JsonBodyObject[],
      ) => {
        const docId = randomUUID();
        const verId = randomUUID();
        const slug = `${slugPrefix}-${docId.slice(0, 8)}`;
        const body = makeRichBody(slug, children);

        const req = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site: siteN2,
            pageDoc: docId,
            pageVersion: verId,
            pageSlug: slug,
            subjectKind: "standard",
            reach: "listed",
          }),
        );

        expect(req.ok, req.message).toBe(true);

        const ful = await runService(
          fulfilPublishSql({
            intentId: readText(readColumn(req.row, "res", "intent_id")),
            pageDoc: docId,
            pageVersion: verId,
            pageSlug: slug,
            pageBody: body,
            digest: sha256(`n2-${docId}`),
          }),
        );

        return { docId, ful };
      };

      const preBold = await publishPage("n2-pre-bold", boldChildren);
      expect(preBold.ful.ok, preBold.ful.message).toBe(true);
      const preLink = await publishPage("n2-pre-link", linkChildren);
      expect(preLink.ful.ok, preLink.ful.message).toBe(true);
      const preBreak = await publishPage("n2-pre-break", breakChildren);
      expect(preBreak.ful.ok, preBreak.ful.message).toBe(true);
      const preSibling = await publishPage("n2-pre-sib", siblingParaChildren);
      expect(preSibling.ful.ok, preSibling.ful.message).toBe(true);
      const preList = await publishPage("n2-pre-list", nestedListChildren);
      expect(preList.ful.ok, preList.ful.message).toBe(true);

      await db.query(
        "update public.parties set security_level = 'restricted' where tenant_id = $1 and id = $2",
        [id.TA, janeParty],
      );

      const statusOf = async (docId: string) =>
        (
          await scalar<{ status: string }>(
            "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
            [id.TA, docId],
          )
        )?.status;

      await expect(statusOf(preBold.docId)).resolves.toBe("withdrawn");
      await expect(statusOf(preLink.docId)).resolves.toBe("withdrawn");
      await expect(statusOf(preBreak.docId)).resolves.toBe("withdrawn");
      await expect(statusOf(preSibling.docId)).resolves.toBe("live");
      await expect(statusOf(preList.docId)).resolves.toBe("live");

      for (const [label, children] of [
        ["bold", boldChildren],
        ["link", linkChildren],
        ["break", breakChildren],
      ] as const) {
        const res = await publishPage(`n2-post-${label}`, children);
        expect(res.ful.ok, `expected ${label} publish to be refused`).toBe(
          false,
        );
        expect(res.ful.code).toBe("42501");
        expect(res.ful.message).toMatch(/page content/i);
        expect(res.ful.message).not.toMatch(/jane|lee/i);
      }

      const postSibling = await publishPage("n2-post-sib", siblingParaChildren);
      expect(postSibling.ful.ok, postSibling.ful.message).toBe(true);
      const postList = await publishPage("n2-post-list", nestedListChildren);
      expect(postList.ful.ok, postList.ful.message).toBe(true);
    });

    it("N4: compares addresses using web-address.ts normalization so starter-produced accented slugs are refused and withdrawn", async () => {
      const siteN4 = randomUUID();
      await db.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'N4 Site', false, 'active')",
        [siteN4, id.TA],
      );

      const joseParty = randomUUID();
      const joseWorker = randomUUID();
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'José García', 'Cedar Trail', 'standard', 'manual', false)`,
        [joseParty, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
         values ($1, $2, $3, null, $2)`,
        [joseWorker, id.TA, joseParty],
      );

      const starterSlug = `${normalizeWebAddressSegment("José García")}-${joseWorker.slice(0, 8)}`;
      expect(starterSlug).toBe(`jos-garc-a-${joseWorker.slice(0, 8)}`);

      const preDoc = randomUUID();
      const preVer = randomUUID();

      const preBody = {
        schemaVersion: 1,
        family: "standard",
        title: "Regional Story",
        slug: starterSlug,
        path: `/${starterSlug}`,
        blocks: [],
      };

      const reqPre = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteN4,
          pageDoc: preDoc,
          pageVersion: preVer,
          pageSlug: starterSlug,
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(reqPre.ok, reqPre.message).toBe(true);

      const fulPre = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(reqPre.row, "res", "intent_id")),
          pageDoc: preDoc,
          pageVersion: preVer,
          pageSlug: starterSlug,
          pageBody: preBody,
          digest: sha256(`n4-pre-${preDoc}`),
        }),
      );

      expect(fulPre.ok, fulPre.message).toBe(true);

      await db.query(
        "update public.parties set security_level = 'restricted' where tenant_id = $1 and id = $2",
        [id.TA, joseParty],
      );

      const preHead = await scalar<{ status: string; path: string | null }>(
        "select status, path from public.site_release_heads where tenant_id = $1 and doc_id = $2",
        [id.TA, preDoc],
      );

      expect(preHead?.status).toBe("withdrawn");
      expect(preHead?.path).toBeNull();

      const repubDoc = randomUUID();
      const repubVer = randomUUID();

      const repubReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteN4,
          pageDoc: repubDoc,
          pageVersion: repubVer,
          pageSlug: starterSlug,
          subjectKind: "missionary",
          missionary: joseWorker,
          reach: "link_only",
        }),
      );

      const repubRefusal = repubReq.ok
        ? await runService(
            fulfilPublishSql({
              intentId: readText(readColumn(repubReq.row, "res", "intent_id")),
              pageDoc: repubDoc,
              pageVersion: repubVer,
              pageSlug: starterSlug,
              pageBody: {
                schemaVersion: 1,
                family: "missionary",
                title: "Cedar Trail — Give",
                slug: starterSlug,
                path: `/${starterSlug}`,
                blocks: [],
              },
              digest: sha256(`n4-repub-${repubDoc}`),
            }),
          )
        : repubReq;

      expect(repubRefusal.ok).toBe(false);
      expect(repubRefusal.code).toBe("42501");
      expect(repubRefusal.message).toMatch(/page address/i);
      expect(repubRefusal.message).not.toMatch(/jos[eé]|garc[ií]a/i);

      const linkDoc = randomUUID();
      const linkVer = randomUUID();
      const linkSlug = `n4-link-${linkDoc.slice(0, 8)}`;

      const linkReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteN4,
          pageDoc: linkDoc,
          pageVersion: linkVer,
          pageSlug: linkSlug,
          subjectKind: "standard",
          reach: "listed",
        }),
      );

      expect(linkReq.ok, linkReq.message).toBe(true);

      const linkFul = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(linkReq.row, "res", "intent_id")),
          pageDoc: linkDoc,
          pageVersion: linkVer,
          pageSlug: linkSlug,
          pageBody: {
            schemaVersion: 1,
            family: "standard",
            title: "Team Notes",
            slug: linkSlug,
            path: `/${linkSlug}`,
            blocks: [
              {
                blockType: "call-to-action",
                headline: "Read more",
                buttonLabel: "Story",
                buttonHref: `/${starterSlug}`,
              },
            ],
          },
          digest: sha256(`n4-link-${linkDoc}`),
        }),
      );

      expect(linkFul.ok).toBe(false);
      expect(linkFul.code).toBe("42501");
      expect(linkFul.message).toMatch(/link address/i);
      expect(linkFul.message).not.toMatch(/jos[eé]|garc[ií]a/i);

      const aliasSlug = `${normalizeWebAddressSegment("Cedar Trail")}-${joseWorker.slice(0, 8)}`;
      const aliasDoc = randomUUID();
      const aliasVer = randomUUID();

      const aliasReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteN4,
          pageDoc: aliasDoc,
          pageVersion: aliasVer,
          pageSlug: aliasSlug,
          subjectKind: "missionary",
          missionary: joseWorker,
          reach: "link_only",
        }),
      );

      expect(aliasReq.ok, aliasReq.message).toBe(true);

      const aliasFul = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(aliasReq.row, "res", "intent_id")),
          pageDoc: aliasDoc,
          pageVersion: aliasVer,
          pageSlug: aliasSlug,
          pageBody: {
            schemaVersion: 1,
            family: "missionary",
            title: "Cedar Trail — Give",
            slug: aliasSlug,
            path: `/${aliasSlug}`,
            blocks: [],
          },
          digest: sha256(`n4-alias-${aliasDoc}`),
        }),
      );

      expect(aliasFul.ok, aliasFul.message).toBe(true);
    });

    it("N3: withdraws live releases in the same transaction when a withheld name enters or changes on any source record after restriction (D-18, AL-2678 WP5-Expand: the worker's first login, whose profile names it, is its account link, never missionaries.profile_id)", async () => {
      const siteN3 = randomUUID();
      await db.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'N3 Site', false, 'active')",
        [siteN3, id.TA],
      );

      const statusOf = async (docId: string) =>
        (
          await scalar<{ status: string }>(
            "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
            [id.TA, docId],
          )
        )?.status;

      const pubStandard = async (
        slugPrefix: string,
        title: string,
        summary = "Community notes",
      ) => {
        const docId = randomUUID();
        const verId = randomUUID();
        const slug = `${slugPrefix}-${docId.slice(0, 8)}`;

        const body = {
          schemaVersion: 1,
          family: "standard",
          title,
          slug,
          path: `/${slug}`,
          summary,
          blocks: [],
        };

        const req = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site: siteN3,
            pageDoc: docId,
            pageVersion: verId,
            pageSlug: slug,
            subjectKind: "standard",
            reach: "listed",
          }),
        );

        expect(req.ok, req.message).toBe(true);

        const ful = await runService(
          fulfilPublishSql({
            intentId: readText(readColumn(req.row, "res", "intent_id")),
            pageDoc: docId,
            pageVersion: verId,
            pageSlug: slug,
            pageBody: body,
            digest: sha256(`n3-${docId}`),
          }),
        );

        expect(ful.ok, ful.message).toBe(true);

        return docId;
      };

      const johnUser = randomUUID();
      const johnParty = randomUUID();
      const johnWorker = randomUUID();
      extraUsers.push(johnUser);
      await db.query("insert into auth.users (id, email) values ($1, $2)", [
        johnUser,
        `john-${johnUser.slice(0, 8)}@example.test`,
      ]);
      await db.query(
        `insert into public.profiles (id, user_id, email, full_name, display_name, role, tenant_id)
         values ($1, $1, $2, 'John Smith', 'John Smith', 'missionary', $3)
         on conflict (id) do update
           set user_id = excluded.user_id,
               full_name = excluded.full_name,
               display_name = excluded.display_name,
               tenant_id = excluded.tenant_id`,
        [johnUser, `john-${johnUser.slice(0, 8)}@example.test`, id.TA],
      );
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'John Smith', 'River Stone', 'restricted', 'manual', false)`,
        [johnParty, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, legal_entity_id)
         values ($1, $2, $3, $2)`,
        [johnWorker, id.TA, johnParty],
      );
      await db.query(
        "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
        [id.TA, johnUser, johnParty],
      );

      const aliasDoc = randomUUID();
      const aliasVer = randomUUID();
      const aliasSlug = `river-stone-${johnWorker.slice(0, 8)}`;

      const aliasReq = await runAs(
        dev,
        requestPublishSql({
          tenant: id.TA,
          site: siteN3,
          pageDoc: aliasDoc,
          pageVersion: aliasVer,
          pageSlug: aliasSlug,
          subjectKind: "missionary",
          missionary: johnWorker,
          reach: "link_only",
        }),
      );

      expect(aliasReq.ok, aliasReq.message).toBe(true);

      const aliasFul = await runService(
        fulfilPublishSql({
          intentId: readText(readColumn(aliasReq.row, "res", "intent_id")),
          pageDoc: aliasDoc,
          pageVersion: aliasVer,
          pageSlug: aliasSlug,
          pageBody: {
            schemaVersion: 1,
            family: "missionary",
            title: "River Stone — Give",
            slug: aliasSlug,
            path: `/${aliasSlug}`,
            blocks: [],
          },
          digest: sha256(`n3-alias-${aliasDoc}`),
        }),
      );

      expect(aliasFul.ok, aliasFul.message).toBe(true);

      const teamDoc = await pubStandard(
        "n3-our-team",
        "Our team",
        "Notes from the Smith family this quarter.",
      );

      const partyNameDoc = await pubStandard(
        "n3-party-name",
        "Field bulletin",
        "News from Harbor Ridge Fellowship.",
      );

      const revNameDoc = await pubStandard(
        "n3-rev-name",
        "Archive update",
        "Previously known as Meadow Creek Team.",
      );

      const fundNameDoc = await pubStandard(
        "n3-fund-name",
        "Giving highlights",
        "Support the Sunrise Basin Project.",
      );

      const linkUserDoc = await pubStandard(
        "n3-link-user",
        "Partner stories",
        "Letter from Owen Mercer.",
      );

      await db.query(
        "update public.profiles set display_name = 'The Smith Family' where id = $1",
        [johnUser],
      );
      await expect(statusOf(teamDoc)).resolves.toBe("withdrawn");
      await expect(statusOf(aliasDoc)).resolves.toBe("live");

      await db.query(
        "update public.parties set display_name = 'Harbor Ridge Fellowship' where tenant_id = $1 and id = $2",
        [id.TA, johnParty],
      );
      await expect(statusOf(partyNameDoc)).resolves.toBe("withdrawn");
      await expect(statusOf(aliasDoc)).resolves.toBe("live");

      await db.query(
        `insert into public.ministry_profile_revisions (tenant_id, ministry_assignment_id, author_user_id, story, display_name, review_state)
         values ($1, $2, $3, 'Draft', 'Meadow Creek Team', 'withdrawn')`,
        [id.TA, johnWorker, johnUser],
      );
      await expect(statusOf(revNameDoc)).resolves.toBe("withdrawn");
      await expect(statusOf(aliasDoc)).resolves.toBe("live");

      await db.query(
        `insert into public.funds (id, tenant_id, legal_entity_id, name, description, is_active, missionary_id, system_purpose)
         values ($1, $2, $2, 'Sunrise Basin Project', 'Support', true, $3, null)`,
        [randomUUID(), id.TA, johnWorker],
      );
      await expect(statusOf(fundNameDoc)).resolves.toBe("withdrawn");
      await expect(statusOf(aliasDoc)).resolves.toBe("live");

      const linkedUser = randomUUID();
      extraUsers.push(linkedUser);
      await db.query("insert into auth.users (id, email) values ($1, $2)", [
        linkedUser,
        `linked-${linkedUser.slice(0, 8)}@example.test`,
      ]);
      await db.query(
        `insert into public.profiles (id, user_id, email, full_name, display_name, role, tenant_id)
         values ($1, $1, $2, 'Owen Mercer', 'Owen Mercer', 'missionary', $3)
         on conflict (id) do update
           set user_id = excluded.user_id,
               full_name = excluded.full_name,
               display_name = excluded.display_name,
               tenant_id = excluded.tenant_id`,
        [linkedUser, `linked-${linkedUser.slice(0, 8)}@example.test`, id.TA],
      );
      await db.query(
        `insert into public.account_links (tenant_id, party_id, user_id, linked_via)
         values ($1, $2, $3, 'invitation')`,
        [id.TA, johnParty, linkedUser],
      );
      await expect(statusOf(linkUserDoc)).resolves.toBe("withdrawn");
      await expect(statusOf(aliasDoc)).resolves.toBe("live");

      const freshStoryDoc = await pubStandard(
        "n3-fresh-legal",
        "Regional newsletter",
        "Pray for Marcus Sterling on the road.",
      );

      const freshParty = randomUUID();
      const freshWorker = randomUUID();
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'Alex Mercer', null, 'standard', 'unreviewed_default', false)`,
        [freshParty, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
         values ($1, $2, $3, null, $2)`,
        [freshWorker, id.TA, freshParty],
      );

      const setId = await runAs(
        admin,
        `select public.set_worker_identity(
          ${lit(id.TA)}::uuid,
          ${lit(freshParty)}::uuid,
          'Marcus Sterling',
          'Sensitive Country',
          'Valley City',
          'Alex Mercer',
          'restricted',
          'Pine Ridge',
          'Initial safety classification'
        ) as res`,
      );

      expect(setId.ok, setId.message).toBe(true);
      await expect(statusOf(freshStoryDoc)).resolves.toBe("withdrawn");
    });

    it("N5: limits link references and restriction withdrawals to one hop (page subject or named address) so transitive chains keep home and menu live in both publish orders", async () => {
      const makeWorker = async (name: string) => {
        const partyId = randomUUID();
        const workerId = randomUUID();
        await db.query(
          `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
           values ($1, $2, $3, $4, 'standard', 'manual', false)`,
          [partyId, id.TA, name, `Alias ${workerId.slice(0, 6)}`],
        );
        await db.query(
          `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
           values ($1, $2, $3, null, $2)`,
          [workerId, id.TA, partyId],
        );

        return { partyId, workerId };
      };

      const pubPage = async (opts: {
        site: string;
        docId: string;
        slug: string;
        title: string;
        subjectKind?: "standard" | "missionary";
        missionary?: string | null;
        href?: string | null;
        summary?: string;
      }) => {
        const verId = randomUUID();

        const req = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site: opts.site,
            pageDoc: opts.docId,
            pageVersion: verId,
            pageSlug: opts.slug,
            subjectKind: opts.subjectKind ?? "standard",
            missionary: opts.missionary ?? null,
            reach: "listed",
          }),
        );

        expect(req.ok, req.message).toBe(true);

        const ful = await runService(
          fulfilPublishSql({
            intentId: readText(readColumn(req.row, "res", "intent_id")),
            pageDoc: opts.docId,
            pageVersion: verId,
            pageSlug: opts.slug,
            pageBody: {
              schemaVersion: 1,
              family: opts.subjectKind ?? "standard",
              title: opts.title,
              slug: opts.slug,
              path: opts.slug === "home" ? "/" : `/${opts.slug}`,
              summary: opts.summary ?? "Summary",
              blocks: opts.href
                ? [
                    {
                      blockType: "call-to-action",
                      headline: "Explore",
                      buttonLabel: "Open",
                      buttonHref: opts.href,
                    },
                  ]
                : [],
            },
            digest: sha256(`n5-${opts.docId}`),
          }),
        );

        expect(ful.ok, ful.message).toBe(true);
      };

      const pubNav = async (site: string, navDoc: string, href: string) => {
        const navTs = "2026-12-01T16:00:00Z";

        const req = await runAs(
          dev,
          requestPublishSql({
            tenant: id.TA,
            site,
            navDoc,
            navUpdatedAt: navTs,
            reach: "listed",
          }),
        );

        expect(req.ok, req.message).toBe(true);

        const ful = await runService(
          fulfilPublishSql({
            intentId: readText(readColumn(req.row, "res", "intent_id")),
            navDoc,
            navUpdatedAt: navTs,
            navBody: {
              label: "Main",
              items: [{ label: "Home", href, openInNewTab: false }],
            },
            digest: sha256(`n5-nav-${navDoc}`),
          }),
        );

        expect(ful.ok, ful.message).toBe(true);
      };

      const statusOf = async (docId: string) =>
        (
          await scalar<{ status: string }>(
            "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
            [id.TA, docId],
          )
        )?.status;

      const site1 = randomUUID();
      const site2 = randomUUID();
      await db.query(
        `insert into public.sites (id, tenant_id, name, is_default, status) values
           ($1, $3, 'N5 Order 1', false, 'active'),
           ($2, $3, 'N5 Order 2', false, 'active')`,
        [site1, site2, id.TA],
      );

      const jane1 = await makeWorker("N5 Jane Alpha");
      const jane1Slug = `n5-jane-1-${jane1.workerId.slice(0, 8)}`;
      const jane1Doc = randomUUID();
      const team1Doc = randomUUID();
      const home1Doc = randomUUID();
      const menu1Doc = randomUUID();
      const mention1Doc = randomUUID();
      const hub1Doc = randomUUID();

      await pubPage({
        site: site1,
        docId: jane1Doc,
        slug: jane1Slug,
        title: "Field Update",
        subjectKind: "missionary",
        missionary: jane1.workerId,
      });
      await pubPage({
        site: site1,
        docId: team1Doc,
        slug: "team",
        title: "Our Team",
        href: `/${jane1Slug}`,
      });
      await pubPage({
        site: site1,
        docId: home1Doc,
        slug: "home",
        title: "Home",
        href: "/team",
      });
      await pubNav(site1, menu1Doc, "/");
      await pubPage({
        site: site1,
        docId: mention1Doc,
        slug: "community-note",
        title: "Community Note",
        summary: "Thankful for N5 Jane Alpha this season.",
      });
      await pubPage({
        site: site1,
        docId: hub1Doc,
        slug: "hub",
        title: "Hub",
        href: "/community-note",
      });

      const home1Refs = await scalar<{ referenced_worker_ids: string[] }>(
        `select r.referenced_worker_ids
           from public.site_release_heads h
           join public.site_releases r on r.id = h.release_id
          where h.tenant_id = $1 and h.doc_id = $2`,
        [id.TA, home1Doc],
      );

      expect(home1Refs?.referenced_worker_ids).toEqual([]);

      await db.query(
        "update public.parties set security_level = 'restricted' where tenant_id = $1 and id = $2",
        [id.TA, jane1.partyId],
      );
      await expect(statusOf(jane1Doc)).resolves.toBe("withdrawn");
      await expect(statusOf(team1Doc)).resolves.toBe("withdrawn");
      await expect(statusOf(home1Doc)).resolves.toBe("live");
      await expect(statusOf(menu1Doc)).resolves.toBe("live");
      await expect(statusOf(mention1Doc)).resolves.toBe("withdrawn");
      await expect(statusOf(hub1Doc)).resolves.toBe("live");

      const jane2 = await makeWorker("N5 Jane Beta");
      const jane2Slug = `n5-jane-2-${jane2.workerId.slice(0, 8)}`;
      const jane2Doc = randomUUID();
      const team2Doc = randomUUID();
      const home2Doc = randomUUID();
      const menu2Doc = randomUUID();
      const namedAddrDoc = randomUUID();
      const index2Doc = randomUUID();
      const top2Doc = randomUUID();

      await pubPage({
        site: site2,
        docId: team2Doc,
        slug: "team",
        title: "Our Team",
        href: `/${jane2Slug}`,
      });
      await pubPage({
        site: site2,
        docId: home2Doc,
        slug: "home",
        title: "Home",
        href: "/team",
      });
      await pubNav(site2, menu2Doc, "/");
      await pubPage({
        site: site2,
        docId: jane2Doc,
        slug: jane2Slug,
        title: "Field Update",
        subjectKind: "missionary",
        missionary: jane2.workerId,
      });

      const namedSlug = `n5-jane-beta-story`;
      await pubPage({
        site: site2,
        docId: index2Doc,
        slug: "story-index",
        title: "Story Index",
        href: `/${namedSlug}`,
      });
      await pubPage({
        site: site2,
        docId: top2Doc,
        slug: "top-page",
        title: "Top",
        href: "/story-index",
      });
      await pubPage({
        site: site2,
        docId: namedAddrDoc,
        slug: namedSlug,
        title: "Neutral Story",
      });

      await db.query(
        "update public.parties set security_level = 'restricted' where tenant_id = $1 and id = $2",
        [id.TA, jane2.partyId],
      );
      await expect(statusOf(jane2Doc)).resolves.toBe("withdrawn");
      await expect(statusOf(team2Doc)).resolves.toBe("withdrawn");
      await expect(statusOf(home2Doc)).resolves.toBe("live");
      await expect(statusOf(menu2Doc)).resolves.toBe("live");
      await expect(statusOf(namedAddrDoc)).resolves.toBe("withdrawn");
      await expect(statusOf(index2Doc)).resolves.toBe("withdrawn");
      await expect(statusOf(top2Doc)).resolves.toBe("live");
    });
  },
);
