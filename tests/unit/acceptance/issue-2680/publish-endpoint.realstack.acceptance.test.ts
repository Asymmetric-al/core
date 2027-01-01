import { budgetLimit, CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import { newPublicForm } from "@asym/lib/cms/public-form";
import { isJsonBodyRecord } from "../../../../apps/admin/lib/value-guards";
import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { claimSql } from "../issue-2676/site-fixture";
import { createProviderSession } from "../shared/provider-session";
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
  onTestFinished,
  vi,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  bootCmsStack,
  lexical,
  textNode,
  typedLink,
} from "../issue-2679/cms-harness";
import type { CmsStack } from "../issue-2679/cms-harness";
import { releaseState } from "./public-admission-fixture";
import { removePictureEvidence } from "./picture-fixture";
import { createRealPgSupabaseClient } from "./pg-supabase-adapter";
import type { RealPgSessionSpec } from "./pg-supabase-adapter";
import {
  readColumn,
  readOptionalColumn,
  readRequiredRow,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const SESSION_SPECS = vi.hoisted(() => new Map<string, RealPgSessionSpec>());

let failNextFulfil = false;
let beforeFulfil: (() => Promise<void>) | null = null;
let afterIntent: (() => Promise<void>) | null = null;

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The publish race runs on Postgres without Auth or PostgREST, so the test cookie selects the caller's real SQL session.
vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(
    (
      _url: string,
      _key: string,
      options: {
        cookies?: { getAll: () => { name: string; value: string }[] };
      },
    ) => {
      const token =
        options.cookies
          ?.getAll()
          .find((cookie) => cookie.name === "sb-test-user")?.value ?? null;

      const spec = token ? (SESSION_SPECS.get(token) ?? null) : null;

      if (!spec || !ADMIN_URL) {
        return {
          auth: { getSession: async () => ({ data: { session: null } }) },
          from: () => ({
            select: () => ({
              eq: () => ({ limit: async () => ({ data: [], error: null }) }),
            }),
          }),
          rpc: async () => ({
            data: null,
            error: { code: "42501", message: "no session" },
          }),
        };
      }

      const client = createRealPgSupabaseClient(ADMIN_URL, {
        role: "authenticated",
        session: spec,
      });

      const rpc = client.rpc.bind(client);

      return {
        ...client,
        auth: {
          ...client.auth,
          getUser: async () => ({ data: { user: null } }),
        },
        rpc: (name: string, params?: unknown) => {
          if (name === "admit_public_request_v2") {
            return {
              setHeader: (key: string, value: string) => ({
                abortSignal: async () => {
                  const { data, error } = await rpc(name, params, {
                    [key.toLowerCase()]: value,
                  });

                  return {
                    error,
                    data: Array.isArray(data)
                      ? readRows(data).map((row) => ({
                          ...row,
                          generation: Number(row.generation),
                        }))
                      : null,
                  };
                },
              }),
            };
          }

          if (name === "web_studio_release_standing") {
            return {
              setHeader: (key: string, value: string) =>
                rpc(name, params, { [key.toLowerCase()]: value }),
            };
          }

          return rpc(name, params).then(async (answer) => {
            if (name === "request_site_publish" && afterIntent) {
              const hook = afterIntent;
              afterIntent = null;
              await hook();
            }

            return answer;
          });
        },
      };
    },
  ),
}));

const SERVICE_KEY = "publish-fixture-service";
const unexpectedRequests: unknown[] = [];

function publishTransport(
  client: Pick<ReturnType<typeof createRealPgSupabaseClient>, "rpc">,
): typeof fetch {
  return async (input, init) => {
    try {
      const request = new Request(input, init);

      if (
        request.method !== "POST" ||
        request.url !==
          "https://example.supabase.co/rest/v1/rpc/fulfil_site_publish" ||
        request.headers.get("apikey") !== SERVICE_KEY ||
        request.headers.get("authorization") !== `Bearer ${SERVICE_KEY}`
      ) {
        throw new Error("Unexpected publish request or service role");
      }

      const params: unknown = await request.json();

      if (beforeFulfil) {
        const hook = beforeFulfil;
        beforeFulfil = null;
        await hook();
      }

      if (failNextFulfil) {
        failNextFulfil = false;

        return Response.json(
          { code: "08006", message: "simulated fulfil interruption" },
          { status: 400 },
        );
      }

      const { data, error } = await client.rpc("fulfil_site_publish", params);

      return error
        ? Response.json(error, { status: 400 })
        : Response.json(data);
    } catch (error) {
      unexpectedRequests.push(error);
      throw error;
    }
  };
}

function checkPublishRequests() {
  vi.unstubAllGlobals();

  if (unexpectedRequests.length > 0) {
    throw new AggregateError(
      unexpectedRequests.splice(0),
      "Unexpected publish request",
    );
  }
}

const A = randomUUID();
const SITE_A = randomUUID();

describe("AL-2680 R2: Web Studio publish endpoint against real request_site_publish and fulfil_site_publish (real stack)", () => {
  it.skipIf(!IN_MIGRATE_JOB)("migrate supplies its database", () => {
    expect(ADMIN_URL).not.toBe("");
  });

  describe.skipIf(!ADMIN_URL)("against Payload and real Postgres RPCs", () => {
    let s: CmsStack;
    let createPayloadRequest: typeof import("../../../../apps/admin/node_modules/payload/dist/index.js").createPayloadRequest;
    let publisherA: Awaited<ReturnType<CmsStack["person"]>>;

    beforeAll(async () => {
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
      s = await bootCmsStack();
      ({ createPayloadRequest } =
        await import("../../../../apps/admin/node_modules/payload/dist/index.js"));
      publisherA = await s.person(A, "development");
      await s.admin.query(
        `insert into public.tenants (id, name, slug, status)
         values ($1, 'R2 Org A', $2, 'active')`,
        [A, `r2-org-${A.slice(0, 8)}`],
      );
      await s.admin.query(
        `insert into public.sites (id, tenant_id, name, is_default, status)
         values ($1, $2, 'Main Site', true, 'active')`,
        [SITE_A, A],
      );
      await s.admin.query(
        `insert into auth.users (id, email) values ($1, $2)`,
        [publisherA.id, `r2-pub-${publisherA.id.slice(0, 8)}@example.test`],
      );
      await s.admin.query(
        `insert into public.profiles (id, email, full_name, role, tenant_id)
         values ($1, $2, 'Publisher A', 'admin', $3)
         on conflict (id) do update
           set email = excluded.email,
               full_name = excluded.full_name,
               role = excluded.role,
               tenant_id = excluded.tenant_id`,
        [publisherA.id, `r2-pub-${publisherA.id.slice(0, 8)}@example.test`, A],
      );
      await s.admin.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, revoked_at)
         values ($1, $2, $3, 'staff', 'development', true, null)`,
        [publisherA.assignmentId, publisherA.id, A],
      );
      SESSION_SPECS.set("pub-a", {
        userId: publisherA.id,
        sessionId: await createProviderSession(s.admin, publisherA.id),
        tenantId: A,
        assignmentId: publisherA.assignmentId,
      });
      await s.site(A, SITE_A);
    }, 120_000);

    beforeEach(() => {
      const client = createRealPgSupabaseClient(ADMIN_URL, {
        role: "service_role",
      });

      vi.stubGlobal("fetch", publishTransport(client));
    });

    afterEach(checkPublishRequests);

    async function publishRequest(request: Request) {
      const req = await createPayloadRequest({
        payload: s.payload,
        req: request,
        user: publisherA,
      });

      return Object.assign(req, { t: (key: string) => key });
    }

    afterAll(async () => {
      SESSION_SPECS.clear();
      failNextFulfil = false;
      beforeFulfil = null;
      afterIntent = null;

      if (s?.admin !== undefined) {
        await removePictureEvidence(s.admin, [A]);
        await s.admin.query(
          "delete from public.media_uses where tenant_id=$1",
          [A],
        );
        await s.admin.query(
          "delete from public.media_assets where tenant_id=$1",
          [A],
        );

        await s.admin
          .query("delete from public.audit_logs where tenant_id = $1", [A])
          .catch(() => undefined);
        await s.admin
          .query("delete from public.site_release_heads where tenant_id = $1", [
            A,
          ])
          .catch(() => undefined);
        await s.admin
          .query("delete from public.site_releases where tenant_id = $1", [A])
          .catch(() => undefined);
        await s.admin
          .query("delete from public.publish_intents where tenant_id = $1", [A])
          .catch(() => undefined);
        await s.admin
          .query("delete from authz.memberships where tenant_id = $1", [A])
          .catch(() => undefined);
        await s.admin
          .query("delete from public.site_domains where tenant_id = $1", [A])
          .catch(() => undefined);
        await s.admin
          .query("delete from public.sites where tenant_id = $1", [A])
          .catch(() => undefined);
        await s.admin
          .query("delete from public.profiles where tenant_id = $1", [A])
          .catch(() => undefined);
        await s.admin
          .query("delete from auth.users where id = $1", [publisherA.id])
          .catch(() => undefined);
        await s.admin
          .query("delete from public.tenants where id = $1", [A])
          .catch(() => undefined);
      }

      await s?.cleanup();
      vi.unstubAllEnvs();
    });

    async function pageSave(pageId: number | string, versionId?: string) {
      const { rows } = await s.admin.query(
        `select id, version_title as title, version_updated_at as saved_at, autosave
           from cms._pages_v
          where parent_id = $1
            and case when $2::uuid is null then latest else id = $2 end`,
        [pageId, versionId ?? null],
      );

      expect(rows).toHaveLength(1);
      const savedAt = readColumn(rows[0], "saved_at");

      if (!(savedAt instanceof Date)) {
        throw new TypeError("Expected the version's save time");
      }

      return {
        versionId: readRowId(rows[0]),
        title: readText(readColumn(rows[0], "title")),
        updatedAt: savedAt.toISOString(),
        autosave: readColumn(rows[0], "autosave"),
      };
    }

    async function expectLaterAutosave(
      pageId: number | string,
      source: Awaited<ReturnType<typeof pageSave>>,
      title: string,
    ) {
      const latest = await pageSave(pageId);

      expect.soft(latest.versionId).not.toBe(source.versionId);
      expect(latest).toMatchObject({ title, autosave: true });
      await expect.soft(pageSave(pageId, source.versionId)).resolves.toEqual({
        ...source,
        autosave: false,
      });

      return latest;
    }

    const releasesOf = async (docId: number | string) =>
      (
        await s.admin.query<{
          doc_updated_at: Date | null;
          doc_version_id: string;
          page_version_updated_at: Date | null;
          title: string;
        }>(
          `select r.doc_version_id, r.doc_updated_at, r.body ->> 'title' as title,
                  i.page_version_updated_at
             from public.site_releases as r
             join public.publish_intents as i on i.id = r.intent_id
            where r.tenant_id = $1 and r.doc_id = $2
            order by r.published_at`,
          [A, docId],
        )
      ).rows;

    it.each([
      ["listed", "public", "older_version_public"],
      ["link_only", "shared_by_link", "older_version_shared_by_link"],
    ])(
      "the Pages list distinguishes a later autosave from the published %s version",
      async (reach, initial, edited) => {
        const { webStudioPagePublicationEndpoint, webStudioPublishEndpoint } =
          await import("../../../../apps/admin/src/cms/publish-endpoints");

        const slug = `page-${randomUUID().slice(0, 8)}`;
        const page = await s.page(A, SITE_A, { slug });

        const autosave = (title: string) =>
          s.payload.update({
            collection: "pages",
            id: page.id,
            data: { title },
            draft: true,
            autosave: true,
            overrideAccess: false,
            user: publisherA,
          });

        const base = "https://admin.example.org/web-studio/api/web-studio";

        const headers = {
          cookie: "sb-test-user=pub-a",
          "content-type": "application/json",
        };

        const readList = async () => {
          const req = await publishRequest(
            new Request(`${base}/page-publication?ids=${page.id}`, { headers }),
          );

          const result = await webStudioPagePublicationEndpoint.handler(req);
          expect(result.status).toBe(200);

          return readRow(await result.json());
        };

        await autosave("First draft");
        const source = await pageSave(page.id);
        expect(source).toMatchObject({ title: "First draft", autosave: true });

        const request = await publishRequest(
          new Request(`${base}/publish`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              siteId: SITE_A,
              page: { docId: page.id, versionId: source.versionId },
              reach,
            }),
          }),
        );

        const response = await webStudioPublishEndpoint.handler(request);
        expect(response.status).toBe(200);
        await expect(readList()).resolves.toEqual({
          states: { [page.id]: initial },
          visibility: { [page.id]: "not_shown" },
          paths: { [page.id]: `/${slug}` },
        });

        await autosave("Later draft");
        await expectLaterAutosave(page.id, source, "Later draft");
        await expect(releasesOf(page.id)).resolves.toMatchObject([
          { doc_version_id: source.versionId, title: "First draft" },
        ]);
        await expect(readList()).resolves.toEqual({
          states: { [page.id]: edited },
          visibility: { [page.id]: "not_shown" },
          paths: { [page.id]: `/${slug}` },
        });
      },
    );

    it("publishes a real page and navigation pair end-to-end, and a failed fulfil leaves an expiring pending intent that never blocks a retry", async () => {
      const { webStudioPublishEndpoint } =
        await import("../../../../apps/admin/src/cms/publish-endpoints");

      const page = await s.page(A, SITE_A, {
        title: "Real Endpoint Page",
        slug: `r2-page-${randomUUID().slice(0, 8)}`,
      });

      const nav = await s.navigation(A, SITE_A);

      const versions = await s.admin.query(
        "select id from cms._pages_v where parent_id = $1 and latest = true order by updated_at desc limit 1",
        [page.id],
      );

      const versionId = readRowId(versions.rows[0]);
      const navUpdatedAt = readText(nav.updatedAt);

      const postPublish = async () => {
        const req = await publishRequest(
          new Request(
            "https://admin.example.org/web-studio/api/web-studio/publish",
            {
              method: "POST",
              headers: {
                cookie: "sb-test-user=pub-a",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                siteId: SITE_A,
                page: { docId: page.id, versionId },
                navigation: { docId: nav.id, updatedAt: navUpdatedAt },
                reach: "listed",
              }),
            },
          ),
        );

        return await webStudioPublishEndpoint.handler(req);
      };

      failNextFulfil = true;
      const failedRes = await postPublish();
      expect(failedRes.status).toBe(503);
      await expect(failedRes.json()).resolves.toMatchObject({
        code: "outcome_unknown",
      });

      const pendingIntents = await s.admin.query(
        "select id, status, expires_at from public.publish_intents where tenant_id = $1 and page_doc_id = $2 order by created_at asc",
        [A, page.id],
      );

      expect(pendingIntents.rows).toHaveLength(1);
      expect(readColumn(pendingIntents.rows[0], "status")).toBe("pending");
      const failedIntentId = readRowId(pendingIntents.rows[0]);

      const headsBeforeRetry = await s.admin.query(
        "select id from public.site_release_heads where tenant_id = $1 and doc_id in ($2, $3)",
        [A, page.id, nav.id],
      );

      expect(headsBeforeRetry.rows).toHaveLength(0);

      const retryRes = await postPublish();
      expect(retryRes.status).toBe(200);

      const retryBody = readRow(await retryRes.json());

      expect(retryBody.code).toBe("published");
      expect(retryBody.intentId).not.toBe(failedIntentId);
      expect(retryBody.pageReleaseId).toBeTruthy();
      expect(retryBody.navigationReleaseId).toBeTruthy();
      expect(retryBody.reach).toBe("listed");
      expect(retryBody.path).toBe(`/${readText(page.slug)}`);

      const liveHeads = await s.admin.query(
        "select doc_kind, status, release_id from public.site_release_heads where tenant_id = $1 and doc_id in ($2, $3) order by doc_kind",
        [A, page.id, nav.id],
      );

      expect(liveHeads.rows).toHaveLength(2);
      expect(liveHeads.rows[0]).toMatchObject({
        doc_kind: "navigation",
        status: "live",
        release_id: retryBody.navigationReleaseId,
      });
      expect(liveHeads.rows[1]).toMatchObject({
        doc_kind: "page",
        status: "live",
        release_id: retryBody.pageReleaseId,
      });

      await s.admin.query(
        "update public.publish_intents set expires_at = now() - interval '1 second' where id = $1",
        [failedIntentId],
      );

      const failedIntent = await s.admin.query(
        "select to_json(page_version_updated_at) as saved_at from public.publish_intents where id = $1",
        [failedIntentId],
      );

      const serviceClient = createRealPgSupabaseClient(ADMIN_URL, {
        role: "service_role",
      });

      const expiredFulfil = await serviceClient.rpc("fulfil_site_publish", {
        p_intent_id: failedIntentId,
        p_page_doc_id: page.id,
        p_page_version_id: versionId,
        p_page_version_updated_at: readText(
          readRow(failedIntent.rows[0]).saved_at,
        ),
        p_page_slug: readText(page.slug),
        p_page_body: { title: "Expired" },
        p_page_media_asset_ids: [],
        p_page_referenced_worker_ids: [],
        p_page_referenced_fund_ids: [],
        p_navigation_doc_id: nav.id,
        p_navigation_updated_at: navUpdatedAt,
        p_navigation_body: { label: "Nav", items: [] },
        p_content_digest: "a".repeat(64),
        p_navigation_referenced_worker_ids: [],
        p_navigation_referenced_fund_ids: [],
      });

      expect(expiredFulfil.error?.code).toBe("22023");
      expect(expiredFulfil.error?.message).toContain("expired");

      const stillPending = await s.admin.query(
        "select status from public.publish_intents where id = $1",
        [failedIntentId],
      );

      expect(readColumn(stillPending.rows[0], "status")).toBe("pending");
    });

    const callPublish = async (payloadBody: JsonBodyObject) => {
      const { webStudioPublishEndpoint } =
        await import("../../../../apps/admin/src/cms/publish-endpoints");

      const req = await publishRequest(
        new Request(
          "https://admin.example.org/web-studio/api/web-studio/publish",
          {
            method: "POST",
            headers: {
              cookie: "sb-test-user=pub-a",
              "content-type": "application/json",
            },
            body: JSON.stringify(payloadBody),
          },
        ),
      );

      return await webStudioPublishEndpoint.handler(req);
    };

    it("publishes a link to the address that was typed, after two saves", async () => {
      const typed = [
        "/about?next=/give",
        "/news#year.2026",
        "/news?from=nov.20",
        "/history?author=Ana+Brown",
      ];

      const page = await s.page(A, SITE_A);

      const save = (layout: unknown) =>
        s.payload.update({
          collection: "pages",
          id: page.id,
          data: { layout },
          draft: true,
          overrideAccess: false,
          user: publisherA,
        });

      const first = await save([
        { blockType: "rich-text", body: lexical(typed.map(typedLink)) },
      ]);

      await save(readColumn(first, "layout"));

      const { rows: saves } = await s.admin.query(
        "select id from cms._pages_v where parent_id = $1 and latest = true",
        [page.id],
      );

      const published = await callPublish({
        siteId: SITE_A,
        page: { docId: page.id, versionId: readRowId(saves[0]) },
        reach: "listed",
      });

      expect(published.status, await published.text()).toBe(200);

      const { rows: releases } = await s.admin.query(
        `select jsonb_path_query_array(body, 'strict $.**.url') as addresses
           from public.site_releases where tenant_id = $1 and doc_id = $2`,
        [A, page.id],
      );

      expect(releases).toEqual([{ addresses: typed }]);
    });

    it("publishes 100 different pictures and refuses 101 before creating any publication records", async () => {
      const session = SESSION_SPECS.get("pub-a");

      if (!ADMIN_URL || !session) {
        throw new Error("The publisher must be signed in");
      }

      const publisher = createRealPgSupabaseClient(ADMIN_URL, {
        role: "authenticated",
        session,
      });

      const host = `pictures-${SITE_A}.example.test`;
      const ids = Array.from({ length: 101 }, () => randomUUID());
      const visitor = new Client({ connectionString: ADMIN_URL });
      await visitor.connect();

      onTestFinished(async () => {
        await visitor.end();
        await s.admin.query("delete from public.site_domains where host=$1", [
          host,
        ]);
      });

      await visitor.query("set role anon");
      await s.admin.query(claimSql({ host, site: SITE_A, tenant: A }));

      await s.admin.query(
        `insert into public.media_assets(id,tenant_id,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height,created_by)
        select id,$1,'ready',1024,'image/webp','image/webp',encode(sha256(convert_to(id::text,'UTF8')),'hex'),id::text,1024,800,600,$2
        from unnest($3::uuid[]) id`,
        [A, publisherA.id, ids],
      );

      for (const id of ids) {
        await s.media(A, id, "Picture");

        const result = await publisher.rpc("record_cms_picture_use", {
          p_tenant_id: A,
          p_site_id: SITE_A,
          p_asset_id: id,
          p_expected_revision: 0,
          p_source: "own",
          p_last_day: null,
          p_safety: "no",
          p_action: "confirm",
          p_reason: null,
        });

        expect(result.error).toBeNull();
      }

      const layout = (count: number) => [
        {
          blockType: "gallery",
          images: ids.slice(0, count).map((media) => ({ media })),
        },
      ];

      const page = await s.page(A, SITE_A, {
        slug: "pictures",
        layout: layout(100),
      });

      const publish = async () => {
        const { rows } = await s.admin.query(
          "select id from cms._pages_v where parent_id=$1 and latest",
          [page.id],
        );

        return await callPublish({
          siteId: SITE_A,
          page: { docId: page.id, versionId: readRowId(rows[0]) },
          reach: "listed",
        });
      };

      const live = async () =>
        readRows(
          (
            await visitor.query(
              `select image->>'mediaId' as media from public.admit_public_request_v2($1,'/pictures') a
          cross join lateral public.read_public_release($1,'/pictures',a.release_id) r
          cross join lateral jsonb_array_elements(r.body->'blocks'->0->'images') image`,
              [host],
            )
          ).rows,
        );

      const state = async () =>
        readRow(
          (
            await s.admin.query(
              `select h.release_id,h.head_revision,
          (select count(*)::int from public.publish_intents where tenant_id=$1) intents,
          (select count(*)::int from public.site_releases where tenant_id=$1) releases,
          (select count(*)::int from public.media_uses where tenant_id=$1) uses,
          (select count(*)::int from public.audit_logs where tenant_id=$1 and action='site_release.published') events
          from public.site_release_heads h where tenant_id=$1 and doc_id=$2`,
              [A, page.id],
            )
          ).rows[0],
        );

      const accepted = await publish();
      expect(accepted.status, await accepted.text()).toBe(200);
      const shown = ids.slice(0, 100).map((media) => ({ media }));
      await expect(live()).resolves.toEqual(shown);

      const req = await publishRequest(
        new Request("https://admin.example.org/web-studio/api/pages", {
          headers: { cookie: "sb-test-user=pub-a" },
        }),
      );

      await s.payload.update({
        collection: "pages",
        id: page.id,
        data: { layout: layout(101) },
        draft: true,
        overrideAccess: false,
        user: publisherA,
        req,
      });
      const before = await state();
      const refused = await publish();
      expect(refused.status).toBe(400);

      await expect(refused.json()).resolves.toEqual({
        error:
          "This page has too many pictures to publish. It has 101, and a page can have up to 100.",
      });

      await expect(state()).resolves.toEqual(before);
      await expect(live()).resolves.toEqual(shown);

      const evidence = await s.admin.query(
        `select phase, app_profile, database_profile, intent_id from cms.publish_capacity_audit
         where tenant=$1 and site_id=$2 and page_id=$3 order by recorded_at desc limit 2`,
        [A, SITE_A, page.id],
      );

      expect(evidence.rows).toEqual(
        ["refused", "started"].map((phase) => ({
          phase,
          app_profile: CAPACITY_PROFILE.version,
          database_profile: CAPACITY_PROFILE.version,
          intent_id: null,
        })),
      );
    }, 120_000);

    it("saves, publishes and answers a page at its limits with its menu, then refuses one more section and keeps both live", async () => {
      const siteId = randomUUID();
      const host = `full-page-${siteId}.example.test`;

      await s.admin.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Full Site', false, 'active')",
        [siteId, A],
      );
      await s.site(A, siteId);
      await s.admin.query(claimSql({ host, site: siteId, tenant: A }));

      const visitor = new Client({ connectionString: ADMIN_URL });
      await visitor.connect();
      onTestFinished(async () => {
        await visitor.end();
        await s.admin.query("delete from public.site_domains where host = $1", [
          host,
        ]);
      });
      await visitor.query("set role anon");

      const characters = budgetLimit("page.textCharacters");

      const quote = {
        blockType: "testimonial",
        quote: "Thank you",
        attribution: "Ruth",
      };

      const words = (length: number) => ({
        blockType: "rich-text",
        body: lexical([textNode("ก".repeat(length))]),
      });

      const full = [
        words(characters),
        words(characters),
        words(characters),
        words(40_000),
        ...Array.from(
          { length: budgetLimit("page.sections") - 4 },
          () => quote,
        ),
      ];

      const page = await s.page(A, siteId, { slug: "full" });
      const menu = await s.navigation(A, siteId);

      const save = (title: string, layout: typeof full) =>
        s.payload.update({
          collection: "pages",
          id: page.id,
          data: { title, layout },
          draft: true,
          overrideAccess: false,
          user: publisherA,
        });

      const publish = async () => {
        const { rows } = await s.admin.query(
          "select id from cms._pages_v where parent_id = $1 and latest",
          [page.id],
        );

        return await callPublish({
          siteId,
          page: { docId: page.id, versionId: readRowId(rows[0]) },
          navigation: { docId: menu.id, updatedAt: readText(menu.updatedAt) },
          reach: "listed",
        });
      };

      const visit = async () => {
        const { rows } = await visitor.query(
          `select r.*, octet_length(to_jsonb(r)::text) as bytes
             from public.admit_public_request_v2($1, '/full') a
             cross join lateral public.read_public_release($1, '/full', a.release_id) r`,
          [host],
        );

        return readRow(rows[0]);
      };

      const heads = async () => {
        const { rows } = await s.admin.query(
          "select doc_kind, release_id, status, head_revision from public.site_release_heads where site_id = $1 order by doc_kind",
          [siteId],
        );

        return readRows(rows);
      };

      const timed = async <T>(work: () => Promise<T>) => {
        const start = performance.now();
        const value = await work();

        return { value, ms: Math.round(performance.now() - start) };
      };

      const runs: Record<string, number>[] = [];

      for (const title of ["One", "Two", "Three"]) {
        const saved = await timed(() => save(title, full));
        const published = await timed(publish);

        expect(published.value.status).toBe(200);

        const answered = await timed(visit);

        runs.push({
          save: saved.ms,
          publish: published.ms,
          answer: answered.ms,
          answerBytes: Number(answered.value.bytes),
        });
      }

      process.stdout.write(
        `Website page at its limits ${JSON.stringify(runs)}\n`,
      );

      const before = await heads();
      const shown = await visit();

      expect(before).toHaveLength(2);

      const longer = await save("Four", [...full, quote]);
      const refused = await publish();

      expect(refused.status).toBe(400);
      await expect(refused.json()).resolves.toEqual({
        error:
          "This page is too long to publish. Split it into two pages. It has 51 sections, and a page can have up to 50.",
      });
      await expect(heads()).resolves.toEqual(before);
      await expect(visit()).resolves.toEqual(shown);
      expect(longer.layout).toHaveLength(full.length + 1);

      await save("Four", full);
      const recovered = await publish();

      expect(recovered.status).toBe(200);
    }, 120_000);

    it("keeps a new page, a live page, its menu and restored form drafts out of publication until the section is removed", async () => {
      const siteId = randomUUID();

      await s.admin.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Forms Site', false, 'active')",
        [siteId, A],
      );

      await s.site(A, siteId);

      const form = await s.service.serviceCreate(s.payload, {
        collection: "forms",
        data: {
          tenant: A,
          site: siteId,
          title: "Private wording",
          definition: newPublicForm("general_inquiry"),
        },
      });

      s.created.push(["forms", form.id]);
      const layout = [{ blockType: "form", form: form.id }];
      const page = await s.page(A, siteId, { layout });
      const menu = await s.navigation(A, siteId);

      const navigation = {
        docId: menu.id,
        updatedAt: readText(menu.updatedAt),
      };

      const latest = async () => {
        const result = await s.admin.query(
          "select id from cms._pages_v where parent_id=$1 and latest",
          [page.id],
        );

        return readRowId(result.rows[0]);
      };

      const snapshot = async () =>
        (
          await s.admin.query<Record<string, string | null>>(
            `select
         (select count(*) from public.publish_intents where tenant_id=$1) as intents,
         (select count(*) from public.site_releases where tenant_id=$1) as releases,
         (select count(*) from public.site_release_heads where tenant_id=$1) as heads,
         (select json_agg(row_to_json(h) order by h.id)::text from public.site_release_heads h where h.tenant_id=$1) as state,
         (select json_agg(row_to_json(r) order by r.id)::text from public.site_releases r where r.tenant_id=$1) as bytes`,
            [A],
          )
        ).rows;

      const publish = async (paired: boolean) => {
        const target = {
          siteId,
          page: { docId: page.id, versionId: await latest() },
          reach: "listed",
        };

        return await callPublish(paired ? { ...target, navigation } : target);
      };

      const refuse = async () => {
        const before = await snapshot();

        for (const paired of [false, true]) {
          const answer = await publish(paired);
          expect(answer.status).toBe(400);
          expect(readRow(await answer.json()).error).toContain(
            "can't receive messages yet",
          );
          await expect(snapshot()).resolves.toEqual(before);
        }
      };

      const update = async (sections: typeof layout) =>
        await s.service.serviceUpdate(s.payload, {
          collection: "pages",
          id: page.id,
          draft: true,
          data: { layout: sections },
        });

      await refuse();
      await update([]);
      expect((await publish(true)).status).toBe(200);
      await update(layout);
      const withForm = await latest();
      await refuse();
      await update([]);
      await s.payload.restoreVersion({
        collection: "pages",
        id: withForm,
        draft: true,
        user: publisherA,
        overrideAccess: false,
      });
      await refuse();
      await update([]);
      expect((await publish(true)).status).toBe(200);
      expect(JSON.stringify(await snapshot())).not.toContain("Private wording");
    }, 60_000);

    it("reviews a branch from live paths, keeps a child's newer draft private and resolves old links and menu targets on publish", async () => {
      const siteId = randomUUID();

      await s.admin.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Branch Site', false, 'active')",
        [siteId, A],
      );

      await s.site(A, siteId);
      const base = "https://admin.example.org/web-studio/api/web-studio";
      const parent = await s.page(A, siteId, { slug: "north", title: "North" });

      const child = await s.page(A, siteId, {
        slug: "local",
        parentPage: parent.id,
        title: "Public child",
      });

      const selection = async (docId: string) => {
        const {
          rows: [row],
        } = await s.admin.query<{ id: string; saved: Date }>(
          "select id,version_updated_at as saved from cms._pages_v where parent_id=$1 and latest",
          [docId],
        );

        if (!row) {
          throw new Error("No saved draft");
        }

        return {
          docId,
          versionId: row.id,
          versionUpdatedAt: row.saved.toISOString(),
        };
      };

      const publish = async (docId: string) =>
        await callPublish({
          siteId,
          page: await selection(docId),
          reach: "listed",
        });

      const early = await publish(child.id);
      expect(early.status).toBe(400);
      await expect(early.json()).resolves.toMatchObject({
        error: "Publish “North” first.",
      });
      const first = await publish(parent.id);
      expect(first.status).toBe(200);

      const firstRelease = readText(
        readColumn(await first.json(), "pageReleaseId"),
      );

      const save = (id: string, data: JsonBodyObject) =>
        s.service.serviceUpdate(s.payload, {
          collection: "pages",
          draft: true,
          id,
          data,
        });

      await save(parent.id, { slug: "south" });
      const published = await publish(child.id);
      expect(published.status).toBe(200);
      await expect(published.json()).resolves.toMatchObject({
        path: "/north/local",
      });
      await save(child.id, { title: "Private child", slug: "private" });

      const reviewRequest = await publishRequest(
        new Request(
          `${base}/page-branch?siteId=${siteId}&docId=${parent.id}&search=local`,
          { headers: { cookie: "sb-test-user=pub-a" } },
        ),
      );

      const { webStudioPageBranchEndpoint } =
        await import("../../../../apps/admin/src/cms/publish-endpoints");

      const response = await webStudioPageBranchEndpoint.handler(reviewRequest);
      expect(response.status).toBe(200);
      const review = readRow(await response.json());

      expect(review).toMatchObject({
        path: "/south",
        count: 1,
        rows: [
          {
            pageId: child.id,
            title: "Public child",
            oldPath: "/north/local",
            newPath: "/south/local",
          },
        ],
      });

      const choice = {
        siteId,
        page: await selection(parent.id),
        requestKey: randomUUID(),
        expected: { pageReleaseId: firstRelease, navigationReleaseId: null },
        reach: "listed",
        branchDigest: readText(review.digest),
      };

      const moved = await callPublish(choice);
      expect(moved.status).toBe(200);
      await expect(moved.json()).resolves.toMatchObject({ path: "/south" });
      expect(
        (await callPublish({ ...choice, branchDigest: "0".repeat(64) })).status,
      ).toBe(409);

      const live = await s.admin.query(
        "select h.path,r.body->>'title' title from public.site_release_heads h join public.site_releases r on h.release_id=r.id where h.doc_id=$1",
        [child.id],
      );

      expect(live.rows).toEqual([
        { path: "/south/local", title: "Public child" },
      ]);

      const referring = await s.page(A, siteId, {
        slug: "see-us",
        layout: [
          {
            blockType: "call-to-action",
            headline: "Visit",
            buttonLabel: "Go",
            buttonHref: "/north/local?open=yes#map",
          },
        ],
      });

      const links = await publish(referring.id);
      expect(links.status).toBe(200);

      const nav = await s.navigation(A, siteId, [
        { label: "Local", page: child.id },
      ]);

      const menu = await callPublish({
        siteId,
        navigation: { docId: nav.id, updatedAt: readText(nav.updatedAt) },
      });

      expect(menu.status).toBe(200);

      const addresses = await s.admin.query(
        "select coalesce(body#>>'{blocks,0,buttonHref}',body#>>'{items,0,href}') href from public.site_releases where doc_id in ($1,$2) order by doc_kind",
        [nav.id, referring.id],
      );

      expect(addresses.rows).toEqual([
        { href: "/south/local" },
        { href: "/south/local?open=yes#map" },
      ]);

      await s.admin.query(
        "update public.site_release_heads set status='withdrawn',withdrawal_cause='manual',release_id=null,head_revision=head_revision+1 where doc_id=$1",
        [parent.id],
      );

      await save(child.id, { slug: "local", title: "Public revision" });
      const unchanged = await publish(child.id);
      expect(unchanged.status).toBe(200);
      await expect(unchanged.json()).resolves.toMatchObject({
        path: "/south/local",
      });
      const east = await s.page(A, siteId, { slug: "east", title: "East" });
      await save(child.id, { parentPage: east.id });
      const reparented = await publish(child.id);
      expect(reparented.status).toBe(400);
      await expect(reparented.json()).resolves.toMatchObject({
        error: "Publish “East” first.",
      });
      await save(child.id, { parentPage: parent.id, slug: "visiting" });
      const renamed = await publish(child.id);
      expect(renamed.status).toBe(400);
      await expect(renamed.json()).resolves.toMatchObject({
        error: "Publish “North” first.",
      });
    });

    it("AL-1356: a page that moves together with its menu takes the links to its own addresses along each time, and links to Home stay", async () => {
      const siteId = randomUUID();
      const host = `${siteId}.example.org`;

      await s.admin.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Moving Site', false, 'active')",
        [siteId, A],
      );
      await s.admin.query(claimSql({ host, tenant: A, site: siteId }));
      await s.site(A, siteId);

      const publish = async (
        page: { id: string },
        choice: JsonBodyObject = {},
      ) => {
        const { rows } = await s.admin.query<{ id: string; saved: Date }>(
          "select id, version_updated_at as saved from cms._pages_v where parent_id = $1 and latest",
          [page.id],
        );

        const { id, saved } = readRequiredRow(rows[0]);

        const response = await callPublish({
          siteId,
          page: {
            docId: page.id,
            versionId: id,
            versionUpdatedAt: saved.toISOString(),
          },
          reach: "listed",
          ...choice,
        });

        expect(response.status).toBe(200);

        return readRow(await response.json());
      };

      const publishPage = async (title: string, data: JsonBodyObject = {}) => {
        const page = await s.page(A, siteId, {
          title,
          slug: title.toLowerCase(),
          ...data,
        });

        const receipt = await publish(page);

        return { id: page.id, releaseId: readText(receipt.pageReleaseId) };
      };

      await publishPage("Home");
      const camp = await publishPage("Camp");
      const team = await publishPage("Team", { parentPage: camp.id });

      const menu = await s.navigation(A, siteId, [
        { label: "Home", href: `https://${host}/` },
        { label: "Camp", href: `https://${host}/camp?from=menu#dates` },
        { label: "Team", href: `https://${host}/camp/team` },
      ]);

      const { webStudioPageBranchEndpoint } =
        await import("../../../../apps/admin/src/cms/publish-endpoints");

      const layout = [
        {
          blockType: "call-to-action",
          headline: "Map",
          buttonLabel: "Open",
          buttonHref: "/camp#map",
        },
      ];

      let live: JsonBodyObject = {
        pageReleaseId: camp.releaseId,
        navigationReleaseId: null,
      };

      for (const slug of ["summer", "winter"]) {
        await s.service.serviceUpdate(s.payload, {
          collection: "pages",
          draft: true,
          id: camp.id,
          data: { slug, layout },
        });

        const review = await webStudioPageBranchEndpoint.handler(
          await publishRequest(
            new Request(
              `https://admin.example.org/web-studio/api/web-studio/page-branch?siteId=${siteId}&docId=${camp.id}`,
              { headers: { cookie: "sb-test-user=pub-a" } },
            ),
          ),
        );

        const moved = await publish(camp, {
          requestKey: randomUUID(),
          expected: live,
          navigation: { docId: menu.id, updatedAt: readText(menu.updatedAt) },
          branchDigest: readText(readColumn(await review.json(), "digest")),
        });

        live = {
          pageReleaseId: readText(moved.pageReleaseId),
          navigationReleaseId: readText(moved.navigationReleaseId),
        };

        const stored = await s.admin.query(
          `select page.body#>>'{blocks,0,buttonHref}' as button,
                  (select jsonb_agg(jsonb_build_array(link->>'href', link->>'pageId') order by place)
                     from jsonb_array_elements(menu.body->'items') with ordinality as items(link, place)) as links,
                  (select jsonb_agg(link->>'href' order by place)
                     from public.read_public_site($3) as site
                    cross join lateral jsonb_array_elements(site.navigation->'items') with ordinality as items(link, place)) as shown
             from public.site_releases as page, public.site_releases as menu
            where page.id = $1 and menu.id = $2`,
          [live.pageReleaseId, live.navigationReleaseId, host],
        );

        expect(stored.rows).toEqual([
          {
            button: `/${slug}#map`,
            links: [
              [`https://${host}/`, null],
              [`https://${host}/${slug}?from=menu#dates`, camp.id],
              [expect.stringMatching(/\/team$/), team.id],
            ],
            shown: [
              `https://${host}/`,
              `https://${host}/${slug}?from=menu#dates`,
              `https://${host}/${slug}/team`,
            ],
          },
        ]);
      }
    });

    it("AL-1356: a menu and the page's own text follow a page that becomes Home, and another page's text keeps the address that leads there again later", async () => {
      const siteId = randomUUID();
      const host = `${siteId}.example.org`;

      await s.admin.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Home Site', false, 'active')",
        [siteId, A],
      );
      await s.admin.query(claimSql({ host, tenant: A, site: siteId }));
      await s.site(A, siteId);

      const layoutWithLink = (buttonHref: string) => [
        {
          blockType: "call-to-action",
          headline: "Camp",
          buttonLabel: "Dates",
          buttonHref,
        },
      ];

      const camp = await s.page(A, siteId, {
        title: "Camp",
        slug: "camp",
        layout: layoutWithLink("/camp?from=self#dates"),
      });

      const menu = await s.navigation(A, siteId, [
        { label: "Camp", href: `https://${host}/camp?from=menu` },
      ]);

      const publishAt = async (
        page: { id: string },
        slug: string,
        choice: JsonBodyObject = {},
      ) => {
        await s.service.serviceUpdate(s.payload, {
          collection: "pages",
          draft: true,
          id: page.id,
          data: { slug },
        });

        const { rows } = await s.admin.query<{ id: string; saved: Date }>(
          "select id, version_updated_at as saved from cms._pages_v where parent_id = $1 and latest",
          [page.id],
        );

        const { id, saved } = readRequiredRow(rows[0]);

        const response = await callPublish({
          siteId,
          page: {
            docId: page.id,
            versionId: id,
            versionUpdatedAt: saved.toISOString(),
          },
          reach: "listed",
          ...choice,
        });

        expect(response.status, await response.clone().text()).toBe(200);
      };

      const shown = async () =>
        (
          await s.admin.query<{ href: string }>(
            "select navigation #>> '{items,0,href}' as href from public.read_public_site($1)",
            [host],
          )
        ).rows;

      await publishAt(camp, "camp");
      await publishAt(camp, "winter");
      await publishAt(camp, "home", {
        navigation: { docId: menu.id, updatedAt: readText(menu.updatedAt) },
      });
      await expect(shown()).resolves.toEqual([
        { href: `https://${host}/?from=menu` },
      ]);

      const own = await s.admin.query(
        `select r.body #>> '{blocks,0,buttonHref}' as button
           from public.site_release_heads as h
           join public.site_releases as r on r.id = h.release_id
          where h.site_id = $1 and h.doc_id = $2`,
        [siteId, camp.id],
      );

      expect(own.rows).toEqual([{ button: "/?from=self#dates" }]);

      const alone = await callPublish({
        siteId,
        navigation: { docId: menu.id, updatedAt: readText(menu.updatedAt) },
        reach: "listed",
      });

      expect(alone.status, await alone.clone().text()).toBe(200);
      await expect(shown()).resolves.toEqual([
        { href: `https://${host}/?from=menu` },
      ]);

      const { webStudioHeadsEndpoint } =
        await import("../../../../apps/admin/src/cms/publish-endpoints");

      const checked = await webStudioHeadsEndpoint.handler(
        await publishRequest(
          new Request(
            `https://admin.example.org/web-studio/api/web-studio/heads?docKind=navigation&docId=${menu.id}&siteId=${siteId}`,
            { headers: { cookie: "sb-test-user=pub-a" } },
          ),
        ),
      );

      await expect(checked.json()).resolves.toMatchObject({
        missingPagePaths: [],
      });

      const visit = await s.page(A, siteId, {
        title: "Visit",
        layout: layoutWithLink("/camp?day=one#dates"),
      });

      await publishAt(visit, "visit", {
        navigation: { docId: menu.id, updatedAt: readText(menu.updatedAt) },
      });

      const { rows: stored } = await s.admin.query(
        `select r.body #> '{items,0}' as link, r.body #>> '{blocks,0,buttonHref}' as button
           from public.site_release_heads as h
           join public.site_releases as r on r.id = h.release_id
          where h.site_id = $1 and h.doc_id = any($2::uuid[])
          order by h.doc_kind`,
        [siteId, [menu.id, visit.id]],
      );

      expect(stored).toEqual([
        {
          link: {
            label: "Camp",
            href: `https://${host}/?from=menu`,
            openInNewTab: false,
            pageId: camp.id,
          },
          button: null,
        },
        { link: null, button: "/camp?day=one#dates" },
      ]);

      await publishAt(camp, "summer");
      await publishAt(await s.page(A, siteId, { title: "Welcome" }), "home");
      await expect(shown()).resolves.toEqual([
        { href: `https://${host}/summer?from=menu` },
      ]);

      const redirect = await s.admin.query(
        "select path from public.read_public_old_address($1, '/camp')",
        [host],
      );

      expect(redirect.rows).toEqual([{ path: "/summer" }]);
    });

    describe("AL-1355: links to a repaired, replaced or withdrawn address", () => {
      const ask = async (
        selectedWebsite: string,
        method: "GET" | "POST",
        command: string,
        body?: JsonBodyObject,
        status = 200,
      ) => {
        const answer = await s.restAs(
          publisherA,
          method,
          `/web-studio/api/web-studio/${command}`,
          body,
          { selectedWebsite, extraCookie: "sb-test-user=pub-a" },
        );

        expect(answer.status, JSON.stringify(answer.json)).toBe(status);

        return readRow(answer.json);
      };

      const openWebsite = async () => {
        const siteId = randomUUID();
        const host = `${siteId}.example.org`;

        await s.admin.query(
          "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Address Site', false, 'active')",
          [siteId, A],
        );
        await s.admin.query(claimSql({ host, tenant: A, site: siteId }));
        await s.site(A, siteId);

        const liveRelease = async (docId: string) => {
          const { rows } = await s.admin.query<{ release_id: string | null }>(
            "select release_id from public.site_release_heads where site_id=$1 and doc_id=$2",
            [siteId, docId],
          );

          return rows[0]?.release_id ?? null;
        };

        const savedDraft = async (docId: string) => {
          const { rows } = await s.admin.query<{ id: string; saved: Date }>(
            "select id,version_updated_at as saved from cms._pages_v where parent_id=$1 and latest",
            [docId],
          );

          const { id, saved } = readRequiredRow(rows[0]);

          return {
            docId,
            versionId: id,
            versionUpdatedAt: saved.toISOString(),
          };
        };

        const publish = async (
          page: { id: string } | null,
          {
            menu,
            branchDigest,
            reach = "listed",
            status,
          }: {
            menu?: Awaited<ReturnType<CmsStack["navigation"]>>;
            branchDigest?: string;
            reach?: "listed" | "link_only";
            status?: number;
          } = {},
        ) =>
          await ask(
            siteId,
            "POST",
            "publish",
            {
              siteId,
              requestKey: randomUUID(),
              expected: {
                pageReleaseId: page && (await liveRelease(page.id)),
                navigationReleaseId: menu ? await liveRelease(menu.id) : null,
              },
              page: page && (await savedDraft(page.id)),
              navigation: menu && {
                docId: menu.id,
                updatedAt: readText(menu.updatedAt),
              },
              branchDigest,
              reach,
            },
            status,
          );

        const publishPage = async (
          title: string,
          data: JsonBodyObject = {},
        ) => {
          const page = await s.page(A, siteId, {
            title,
            slug: title.toLowerCase(),
            ...data,
          });

          await publish(page);

          return page;
        };

        const asVisitor = async (sql: string, values: string[]) => {
          await s.admin.query("begin");

          try {
            await s.admin.query("set local role anon");

            return readRows((await s.admin.query(sql, values)).rows);
          } finally {
            await s.admin.query("rollback");
          }
        };

        return {
          siteId,
          host,
          publish,
          publishPage,
          withdrawTo: async (page: { id: string }, target?: { id: string }) =>
            await ask(siteId, "POST", "withdraw", {
              siteId,
              docKind: "page",
              docId: page.id,
              reason: "Season ended",
              expectedReleaseId: await liveRelease(page.id),
              replacementReleaseId: target && (await liveRelease(target.id)),
            }),
          repair: async (
            path: string,
            target: { id: string },
            revision: string | null = null,
          ) =>
            await ask(siteId, "POST", "repair-address", {
              siteId,
              path,
              targetReleaseId: await liveRelease(target.id),
              revision,
              requestKey: randomUUID(),
            }),
          moveTo: async (page: { id: string }, slug: string) =>
            await s.service.serviceUpdate(s.payload, {
              collection: "pages",
              draft: true,
              id: page.id,
              data: { slug },
            }),
          checkDraft: async (
            doc: { id: string },
            docKind: "page" | "navigation" = "page",
          ) =>
            await ask(
              siteId,
              "GET",
              `heads?docKind=${docKind}&docId=${doc.id}&siteId=${siteId}`,
            ),
          stored: async (releaseId: unknown) => {
            const { rows } = await s.admin.query(
              "select body, referenced_page_paths as paths from public.site_releases where id=$1",
              [releaseId],
            );

            return {
              body: readRow(readColumn(rows[0], "body")),
              paths: readColumn(rows[0], "paths"),
            };
          },
          visitorMenu: async () =>
            readColumn(
              (
                await asVisitor(
                  "select navigation from public.read_public_site($1)",
                  [host],
                )
              )[0],
              "navigation",
            ),
          follow: async (hrefs: string[]) => {
            const landings: string[] = [];

            for (const href of hrefs) {
              const link = new URL(href, `https://${host}`);
              expect(link.host).toBe(host);

              const pages = await asVisitor(
                `select opened.path, shown.body->>'title' as title
                   from (select $2::text as path
                         union all
                         select path from public.read_public_old_address($1,$2)) as opened
                  cross join lateral public.admit_public_request_v2($1,opened.path) as admitted
                  cross join lateral public.read_public_release($1,opened.path,admitted.release_id) as shown`,
                [host, link.pathname],
              );

              landings.push(
                pages
                  .map(
                    (page) =>
                      `${readText(page.title)} at ${readText(page.path)}${link.search}${link.hash}`,
                  )
                  .join(" and "),
              );
            }

            return landings;
          },
        };
      };

      const linksIn = async (body: unknown) => {
        const { readLinkAddresses } =
          await import("../../../../apps/admin/src/cms/publish-serializer");

        return isJsonBodyRecord(body) ? readLinkAddresses(body) : [];
      };

      const button = (headline: string, buttonHref: string) => ({
        blockType: "call-to-action",
        headline,
        buttonLabel: "Open",
        buttonHref,
      });

      it("AL-1357: withdrawing a page hides it in both menus and restoring a private draft leaves the menus and releases alone", async () => {
        const site = await openWebsite();
        const { siteId } = site;

        const worker = {
          id: randomUUID(),
          party: randomUUID(),
          entity: randomUUID(),
        };

        onTestFinished(async () => {
          for (const [table, id] of [
            ["missionaries", worker.id],
            ["parties", worker.party],
            ["legal_entities", worker.entity],
          ] as const) {
            await s.admin.query(`delete from public.${table} where id=$1`, [
              id,
            ]);
          }
        });

        await s.admin.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $2, 'Letters', 'US', 'usd', 'Letters')",
          [worker.entity, A],
        );
        await s.admin.query(
          "insert into public.parties (id, tenant_id, display_name, security_level, security_level_source) values ($1, $2, 'Letter Writer', 'standard', 'manual')",
          [worker.party, A],
        );
        await s.admin.query(
          "insert into public.missionaries (id, tenant_id, party_id, legal_entity_id) values ($1, $2, $3, $4)",
          [worker.id, A, worker.party, worker.entity],
        );

        const setWorker = async (source: "manual" | "unreviewed_default") =>
          await s.admin.query(
            "update public.parties set security_level_source=$2 where id=$1",
            [worker.party, source],
          );

        await site.publishPage("Home");

        const page = await site.publishPage("Letters", {
          layout: [button("Our writer", `/workers/${worker.id}`)],
        });

        const original = await pageSave(page.id);
        const editor = { ...publisherA, selectedWebsite: siteId };

        const saveMenu = async (
          id: string,
          updatedAt: string,
          label: string,
        ) => {
          const answer = await s.restAs(
            editor,
            "PATCH",
            `/web-studio/api/navigation/${id}?depth=0`,
            { label },
            {
              extraCookie: "sb-test-user=pub-a",
              headers: {
                "x-asym-web-studio-loaded-at": updatedAt,
                "x-asym-web-studio-save-key": randomUUID(),
              },
            },
          );

          expect(answer.status, JSON.stringify(answer.json)).toBe(200);

          return readText(readColumn(answer.json, "doc", "updatedAt"));
        };

        const publishMenu = async (
          purpose: "primary" | "footer",
          label: string,
        ) => {
          const menu = await s.service.serviceCreate(s.payload, {
            collection: "navigation",
            data: {
              tenant: A,
              site: siteId,
              purpose,
              label: purpose,
              items: [
                { label: "Home", sitePath: "/" },
                { label, page: page.id },
              ],
            },
          });

          s.created.push(["navigation", menu.id]);

          const first = await saveMenu(
            menu.id,
            readText(menu.updatedAt),
            `${purpose} first`,
          );

          const updatedAt = await saveMenu(menu.id, first, `${purpose} second`);

          const receipt = await site.publish(null, {
            menu: { ...menu, updatedAt },
          });

          const { body } = await site.stored(receipt.navigationReleaseId);
          expect(body.items).toMatchObject([
            { label: "Home", href: "/" },
            { label, pageId: page.id, href: "/letters" },
          ]);

          return body;
        };

        const primary = await publishMenu("primary", "Latest letters");
        const footer = await publishMenu("footer", "Read our news");

        const caller = createRealPgSupabaseClient(ADMIN_URL, {
          role: "authenticated",
          session: readRequiredRow(SESSION_SPECS.get("pub-a")),
        });

        const menus = async () => {
          const drafts = await s.actor.actorFind(await s.reqFor(editor), {
            collection: "navigation",
            where: { site: { equals: siteId } },
            sort: "purpose",
          });

          const heads = await s.admin.query(
            "select * from public.site_release_heads where site_id=$1 and doc_kind='navigation' order by id",
            [siteId],
          );

          const history = await s.admin.query(
            "select to_jsonb(entry) as entry from cms.menu_checkpoints as entry where site_id=$1 order by menu_id, saved_at, cause, id",
            [siteId],
          );

          return {
            drafts,
            heads: heads.rows,
            history: readRows(history.rows).map((row) =>
              readRow(readColumn(row, "entry")),
            ),
          };
        };

        const preview = async (body: unknown) => {
          const answer = await caller.rpc("web_studio_menu_preview", {
            p_tenant_id: A,
            p_site_id: siteId,
            p_body: body,
          });

          expect(answer.error).toBeNull();

          return readColumn(answer.data, "menu", "items");
        };

        const checkMenus = async (visible: boolean) => {
          const links = (label: string) => [
            { label: "Home", href: "/" },
            ...(visible ? [{ label, href: "/letters" }] : []),
          ];

          const top = links("Latest letters");
          const bottom = links("Read our news");

          await expect(site.visitorMenu()).resolves.toMatchObject({
            items: top,
            footer: { items: bottom },
          });
          await expect(preview(primary)).resolves.toMatchObject(top);
          await expect(preview(footer)).resolves.toMatchObject(bottom);
          await expect(site.follow(["/letters"])).resolves.toEqual([
            visible ? "Letters at /letters" : "",
          ]);
        };

        const saved = await menus();
        expect(saved.drafts).toHaveLength(2);
        expect(saved.heads).toHaveLength(2);

        for (const { id, purpose } of readRows(saved.drafts)) {
          expect(
            saved.history.filter((entry) => entry.menu_id === id),
          ).toMatchObject([
            { actor: null, snapshot: { label: purpose } },
            {
              actor: publisherA.id,
              snapshot: { label: `${readText(purpose)} first` },
            },
            {
              actor: publisherA.id,
              snapshot: { label: `${readText(purpose)} second` },
            },
          ]);
        }

        const live = await releaseState(s.admin, A);
        await checkMenus(true);

        await setWorker("unreviewed_default");
        await checkMenus(false);
        await expect(menus()).resolves.toEqual(saved);
        await expect(releaseState(s.admin, A)).resolves.toEqual(live);

        await setWorker("manual");
        await checkMenus(true);

        await site.withdrawTo(page);
        await checkMenus(false);
        await expect(menus()).resolves.toEqual(saved);
        const offline = await releaseState(s.admin, A);

        expect(readColumn(offline, "releases")).toEqual(
          readColumn(live, "releases"),
        );
        expect(readColumn(offline, "intents")).toEqual(
          readColumn(live, "intents"),
        );

        await s.service.serviceUpdate(s.payload, {
          collection: "pages",
          draft: true,
          id: page.id,
          data: { title: "Working copy" },
        });

        const working = await pageSave(page.id);
        expect(working.title).toBe("Working copy");

        const restored = await s.restAs(
          editor,
          "POST",
          `/web-studio/api/pages/versions/${original.versionId}?draft=true`,
          undefined,
          {
            extraCookie: "sb-test-user=pub-a",
            headers: { "x-asym-web-studio-loaded-at": working.updatedAt },
          },
        );

        expect(restored.status, JSON.stringify(restored.json)).toBe(200);
        const current = await pageSave(page.id);
        expect(current.title).toBe("Letters");
        expect([original.versionId, working.versionId]).not.toContain(
          current.versionId,
        );

        const draft = await s.restAs(
          editor,
          "GET",
          `/web-studio/api/pages/${page.id}?draft=true&depth=0`,
          undefined,
          { extraCookie: "sb-test-user=pub-a" },
        );

        expect(draft.status, JSON.stringify(draft.json)).toBe(200);

        expect(draft.json).toMatchObject({
          id: page.id,
          _status: "draft",
          title: "Letters",
        });

        await checkMenus(false);
        await expect(menus()).resolves.toEqual(saved);
        await expect(releaseState(s.admin, A)).resolves.toEqual(offline);
      });

      it("a page that returns after its replacement keeps its own links and its paired menu, also from the address before its parent moved", async () => {
        const site = await openWebsite();
        await site.publishPage("Home");
        const news = await site.publishPage("News");
        const parent = await site.publishPage("North");
        const camp = await site.publishPage("Camp", { parentPage: parent.id });

        await s.service.serviceUpdate(s.payload, {
          collection: "pages",
          draft: true,
          id: parent.id,
          data: { slug: "south" },
        });

        const review = await ask(
          site.siteId,
          "GET",
          `page-branch?siteId=${site.siteId}&docId=${parent.id}`,
        );

        await site.publish(parent, { branchDigest: readText(review.digest) });

        const menu = await s.navigation(A, site.siteId, [
          {
            label: "Camp",
            href: `https://${site.host}/south/camp?from=menu#dates`,
          },
          {
            label: "Camp map",
            href: `https://${site.host}/north/camp?from=old#map`,
          },
        ]);

        await site.withdrawTo(camp, news);
        await expect(
          site.follow(["/south/camp", "/north/camp"]),
        ).resolves.toEqual(["News at /news", "News at /news"]);

        const alone = await site.publish(null, { menu });

        expect(
          (await site.stored(alone.navigationReleaseId)).body,
        ).toMatchObject({
          items: [
            { href: `https://${site.host}/south/camp?from=menu#dates` },
            { href: `https://${site.host}/north/camp?from=old#map` },
          ],
        });
        await expect(linksIn(await site.visitorMenu())).resolves.toEqual([]);

        await s.service.serviceUpdate(s.payload, {
          collection: "pages",
          draft: true,
          id: camp.id,
          data: {
            layout: [
              button("Dates", "/south/camp?day=one#dates"),
              button("Map", "/north/camp?day=two#map"),
            ],
          },
        });

        const draft = await site.checkDraft(camp);
        expect(draft.plannedPath).toBe("/south/camp");
        expect.soft(draft.missingPagePaths).toEqual([]);

        const returned = await site.publish(camp, { menu });
        expect(returned.path).toBe("/south/camp");
        const page = await site.stored(returned.pageReleaseId);
        const navigation = await site.stored(returned.navigationReleaseId);
        const pageLinks = await linksIn(page.body);
        const menuLinks = readRows([navigation.body.items].flat());

        expect({
          pageLinks,
          menuLinks: menuLinks.map(({ href, pageId }) => ({ href, pageId })),
          fromPage: await site.follow(pageLinks),
          fromMenu: await site.follow(await linksIn(await site.visitorMenu())),
        }).toEqual({
          pageLinks: ["/south/camp?day=one#dates", "/south/camp?day=two#map"],
          menuLinks: [
            {
              href: `https://${site.host}/south/camp?from=menu#dates`,
              pageId: camp.id,
            },
            {
              href: `https://${site.host}/south/camp?from=old#map`,
              pageId: camp.id,
            },
          ],
          fromPage: [
            "Camp at /south/camp?day=one#dates",
            "Camp at /south/camp?day=two#map",
          ],
          fromMenu: [
            "Camp at /south/camp?from=menu#dates",
            "Camp at /south/camp?from=old#map",
          ],
        });
      }, 60_000);

      it.each([
        { moves: "twice", slugs: ["summer", "winter"] },
        { moves: "away from Home", slugs: ["home", "summer"] },
      ])(
        "a page that moves $moves takes links to its former address along and leaves a repaired address as typed",
        async ({ slugs }) => {
          const site = await openWebsite();

          const camp = await site.publishPage("Camp", {
            layout: [
              button("Dates", "/camp?day=one#dates"),
              button("Map", "/cmap?day=two#map"),
            ],
          });

          await site.repair("/cmap", camp);

          const steps = [];

          for (const slug of slugs) {
            await site.moveTo(camp, slug);
            const { missingPagePaths } = await site.checkDraft(camp);
            const moved = await site.publish(camp);
            const release = await site.stored(moved.pageReleaseId);
            const links = await linksIn(release.body);

            steps.push({
              links,
              opens: await site.follow(links),
              warnsAbout: missingPagePaths,
            });
          }

          expect(steps).toEqual(
            slugs.map((slug) =>
              slug === "home"
                ? {
                    links: ["/?day=one#dates", "/cmap?day=two#map"],
                    opens: ["Camp at /?day=one#dates", ""],
                    warnsAbout: ["/cmap"],
                  }
                : {
                    links: [`/${slug}?day=one#dates`, "/cmap?day=two#map"],
                    opens: [
                      `Camp at /${slug}?day=one#dates`,
                      `Camp at /${slug}?day=two#map`,
                    ],
                    warnsAbout: [],
                  },
            ),
          );
        },
        60_000,
      );

      it("Cards on another page open a repaired address and a replaced page like any other button, in the draft check and once published", async () => {
        const site = await openWebsite();
        const guide = await site.publishPage("Guide");
        const camp = await site.publishPage("Camp");
        await site.repair("/fixed", guide);
        await site.withdrawTo(camp, guide);
        await expect(site.follow(["/fixed", "/camp"])).resolves.toEqual([
          "Guide at /guide",
          "Guide at /guide",
        ]);

        const page = await s.page(A, site.siteId, {
          title: "Visit",
          slug: "visit",
          layout: [
            {
              blockType: "cards",
              items: [
                {
                  title: "Reading",
                  text: "Help at the library",
                  buttonLabel: "Read",
                  buttonHref: "/fixed?view=full#dates",
                },
                {
                  title: "Camp",
                  text: "A week outside",
                  buttonLabel: "Join",
                  buttonHref: "/camp?day=one#map",
                },
              ],
            },
            button("Reading", "/fixed?from=button#top"),
          ],
        });

        const draft = await site.checkDraft(page);
        const published = await site.publish(page);
        const release = await site.stored(published.pageReleaseId);
        const links = await linksIn(release.body);

        expect({
          missing: draft.missingPagePaths,
          links,
          referenced: release.paths,
          opens: await site.follow(links),
        }).toEqual({
          missing: [],
          links: [
            "/fixed?view=full#dates",
            "/camp?day=one#map",
            "/fixed?from=button#top",
          ],
          referenced: ["/camp", "/fixed"],
          opens: [
            "Guide at /guide?view=full#dates",
            "Guide at /guide?day=one#map",
            "Guide at /guide?from=button#top",
          ],
        });
      }, 60_000);

      it("a card and a menu published while a page was replaced open that page again once it is back", async () => {
        const site = await openWebsite();
        await site.publishPage("Home");
        const guide = await site.publishPage("Guide");
        const camp = await site.publishPage("Camp");
        await site.withdrawTo(camp, guide);

        const page = await s.page(A, site.siteId, {
          title: "Visit",
          slug: "visit",
          layout: [button("Camp", "/camp?day=one#map")],
        });

        const visit = await site.publish(page);

        const menu = await s.navigation(A, site.siteId, [
          { label: "Camp", href: `https://${site.host}/camp` },
          { label: "Guide", href: `https://${site.host}/guide` },
        ]);

        await expect(
          site.checkDraft(menu, "navigation"),
        ).resolves.toMatchObject({
          missingPagePaths: [],
          replacedMenuPaths: ["/camp"],
        });
        await expect(site.checkDraft(page)).resolves.toMatchObject({
          missingPagePaths: [],
          replacedMenuPaths: [],
        });
        await site.publish(null, { menu });
        const { body } = await site.stored(visit.pageReleaseId);

        const opened = async () => ({
          card: await site.follow(await linksIn(body)),
          menu: await site.follow(await linksIn(await site.visitorMenu())),
        });

        await expect(opened()).resolves.toEqual({
          card: ["Guide at /guide?day=one#map"],
          menu: ["Guide at /guide"],
        });

        await site.publish(camp);
        await expect(
          site.checkDraft(menu, "navigation"),
        ).resolves.toMatchObject({
          missingPagePaths: [],
          replacedMenuPaths: [],
        });
        await expect(opened()).resolves.toEqual({
          card: ["Camp at /camp?day=one#map"],
          menu: ["Camp at /camp", "Guide at /guide"],
        });
      }, 60_000);

      it("a menu keeps a repaired address as typed and follows it to the page behind it, also once that is another page", async () => {
        const site = await openWebsite();
        await site.publishPage("Home");
        const guide = await site.publishPage("Guide");
        const camp = await site.publishPage("Camp");
        const { revision } = await site.repair("/cmap", camp);
        const map = `https://${site.host}/cmap?from=menu#map`;

        const menu = await s.navigation(A, site.siteId, [
          { label: "Map", href: map },
          { label: "Guide", href: `https://${site.host}/guide` },
        ]);

        const seen = async () => ({
          opens: await site.follow(await linksIn(await site.visitorMenu())),
          warnsAbout: (await site.checkDraft(menu, "navigation"))
            .missingPagePaths,
        });

        const published = await site.publish(null, { menu });
        const { body } = await site.stored(published.navigationReleaseId);

        expect(readRows([body.items].flat())[0]).toEqual({
          label: "Map",
          href: map,
          openInNewTab: false,
        });
        await expect(seen()).resolves.toEqual({
          opens: ["Camp at /camp?from=menu#map", "Guide at /guide"],
          warnsAbout: [],
        });

        await site.publish(camp, { menu, reach: "link_only" });
        await expect(seen()).resolves.toEqual({
          opens: ["Guide at /guide"],
          warnsAbout: ["/cmap"],
        });

        await site.repair("/cmap", guide, readText(revision));
        await expect(seen()).resolves.toEqual({
          opens: ["Guide at /guide?from=menu#map", "Guide at /guide"],
          warnsAbout: [],
        });
      }, 60_000);

      it("a page that returns together with a menu stays behind its repaired and former addresses there, also as the new Home page", async () => {
        const site = await openWebsite();
        const home = await site.publishPage("Home");
        const camp = await site.publishPage("Camp");
        await site.repair("/cmap", camp);

        const menu = await s.navigation(A, site.siteId, [
          { label: "Map", href: `https://${site.host}/cmap?from=menu#map` },
          { label: "Camp", href: `https://${site.host}/camp?from=menu` },
        ]);

        const opened = async () =>
          await site.follow(await linksIn(await site.visitorMenu()));

        await site.withdrawTo(camp);
        await site.publish(null, { menu });
        await expect(opened()).resolves.toEqual([]);

        const refused = await site.publish(camp, {
          menu,
          reach: "link_only",
          status: 400,
        });

        expect(refused.error).toBe(
          "The page at /camp is Shared by link. Remove its link from the menu or publish the page as Listed.",
        );

        await site.publish(camp, { menu });
        await expect(opened()).resolves.toEqual([
          "Camp at /camp?from=menu#map",
          "Camp at /camp?from=menu",
        ]);
        await site.withdrawTo(camp);
        await expect(opened()).resolves.toEqual([]);

        await site.moveTo(home, "welcome");
        await site.publish(home);
        await site.moveTo(camp, "home");

        for (const page of [camp, null]) {
          await site.publish(page, { menu });
          await expect(opened()).resolves.toEqual([
            "Camp at /?from=menu#map",
            "Camp at /?from=menu",
          ]);
        }

        await expect(
          site.checkDraft(menu, "navigation"),
        ).resolves.toMatchObject({ missingPagePaths: [] });

        await site.moveTo(camp, "summer");
        await site.publish(camp);
        await site.moveTo(home, "home");
        await site.publish(home);
        await expect(opened()).resolves.toEqual([
          "Camp at /summer?from=menu#map",
          "Camp at /summer?from=menu",
        ]);
      }, 60_000);
    });

    it("refuses a menu linking to a Shared by link page published together or already live, then publishes both as Listed", async () => {
      const siteId = randomUUID();
      await s.admin.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Menu Site', false, 'active')",
        [siteId, A],
      );
      await s.site(A, siteId);
      const doc = await s.page(A, siteId, { slug: "letters" });

      const version = await s.admin.query(
        "select id from cms._pages_v where parent_id = $1 and latest",
        [doc.id],
      );

      const page = { docId: doc.id, versionId: readRowId(version.rows[0]) };

      const menu = await s.navigation(A, siteId, [
        { label: "Partner", href: "https://partner.example/letters" },
        { label: "Letters", page: doc.id },
      ]);

      const navigation = {
        docId: menu.id,
        updatedAt: readText(menu.updatedAt),
      };

      const expectRefusal = async (response: Response) => {
        expect(response.status).toBe(400);
        const { error } = readRow(await response.json());
        expect(error).toContain("/letters");
        expect(error).toMatch(/shared by link/i);
        expect(error).toMatch(/remove.*menu/i);
      };

      const shared = { siteId, page, reach: "link_only" };
      await expectRefusal(await callPublish({ ...shared, navigation }));
      const live = await callPublish(shared);
      expect(live.status).toBe(200);
      await expectRefusal(await callPublish({ siteId, navigation }));

      const listed = await callPublish({
        siteId,
        navigation,
        page,
        reach: "listed",
      });

      expect(listed.status).toBe(200);

      const release = await s.admin.query(
        "select body from public.site_releases where id = $1",
        [readRow(await listed.json()).navigationReleaseId],
      );

      expect(readColumn(release.rows[0], "body")).toMatchObject({
        items: [
          { label: "Partner", href: "https://partner.example/letters" },
          { label: "Letters", href: "/letters" },
        ],
      });
    });

    it("B1: resolves linked page addresses from live heads rather than renamed drafts and refuses links to non-live pages naming the link", async () => {
      const siteB1 = randomUUID();
      await s.admin.query(
        `insert into public.sites (id, tenant_id, name, is_default, status)
         values ($1, $2, 'B1 Site', false, 'active')`,
        [siteB1, A],
      );
      await s.site(A, siteB1);

      const aboutSlug = `about-live-${randomUUID().slice(0, 8)}`;
      const renamedSlug = `our-story-draft-${randomUUID().slice(0, 8)}`;

      const aboutPage = await s.page(A, siteB1, {
        title: "About",
        slug: aboutSlug,
      });

      const draftOnlyPage = await s.page(A, siteB1, {
        title: "Unpublished Draft",
        slug: `draft-only-${randomUUID().slice(0, 8)}`,
      });

      const aboutVer = readRowId(
        (
          await s.admin.query(
            "select id from cms._pages_v where parent_id = $1 and latest = true order by updated_at desc limit 1",
            [aboutPage.id],
          )
        ).rows[0],
      );

      const pubAbout = await callPublish({
        siteId: siteB1,
        page: { docId: aboutPage.id, versionId: aboutVer },
        reach: "listed",
      });

      expect(pubAbout.status).toBe(200);

      await s.service.serviceUpdate(s.payload, {
        collection: "pages",
        id: aboutPage.id,
        data: { slug: renamedSlug },
        draft: true,
      });

      const navLiveTarget = await s.navigation(A, siteB1, [
        { label: "About Us", page: aboutPage.id, openInNewTab: false },
      ]);

      const pubNavLive = await callPublish({
        siteId: siteB1,
        navigation: {
          docId: navLiveTarget.id,
          updatedAt: readText(navLiveTarget.updatedAt),
        },
        reach: "listed",
      });

      expect(pubNavLive.status).toBe(200);

      const navLiveJson = readRow(await pubNavLive.json());

      const navRelease = await s.admin.query(
        "select body from public.site_releases where id = $1",
        [navLiveJson.navigationReleaseId],
      );

      expect(readColumn(navRelease.rows[0], "body")).toMatchObject({
        items: [
          { label: "About Us", href: `/${aboutSlug}`, pageId: aboutPage.id },
        ],
      });

      const navDraftTarget = await s.service.serviceUpdate(s.payload, {
        collection: "navigation",
        id: navLiveTarget.id,
        data: {
          items: [
            {
              label: "Unpublished Item",
              page: draftOnlyPage.id,
              openInNewTab: false,
            },
          ],
        },
      });

      const pubNavDraft = await callPublish({
        siteId: siteB1,
        navigation: {
          docId: navDraftTarget.id,
          updatedAt: readText(navDraftTarget.updatedAt),
        },
        reach: "listed",
      });

      expect(pubNavDraft.status).toBe(400);
      const draftErr = readRow(await pubNavDraft.json());
      expect(draftErr.error).toContain('Navigation item "Unpublished Item"');
    });

    it("A5 and B2: a publication without a live head (first publish or republish after withdrawal) and a delete of the same document cannot both succeed in either order", async () => {
      const { webStudioPublishEndpoint } =
        await import("../../../../apps/admin/src/cms/publish-endpoints");

      const pg = (await import("pg")).default;

      const makePublishReq = (pageDocId: string, versionId: string) =>
        publishRequest(
          new Request(
            "https://admin.example.org/web-studio/api/web-studio/publish",
            {
              method: "POST",
              headers: {
                cookie: "sb-test-user=pub-a",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                siteId: SITE_A,
                page: { docId: pageDocId, versionId },
                reach: "listed",
              }),
            },
          ),
        );

      const latestVersionOf = async (pageId: string) =>
        readRowId(
          (
            await s.admin.query(
              "select id from cms._pages_v where parent_id = $1 and latest = true order by updated_at desc limit 1",
              [pageId],
            )
          ).rows[0],
        );

      const deleteAsActor = async (pageId: string) =>
        await s.settle(
          s.payload.delete({
            collection: "pages",
            id: pageId,
            overrideAccess: false,
            user: publisherA,
            req: await s.reqFor(
              publisherA,
              new Headers({ cookie: "sb-test-user=pub-a" }),
            ),
          }),
        );

      type PublishMode = "first" | "after_withdrawal";

      const liveReleaseId = async (pageId: string) => {
        const result = await s.admin.query(
          "select release_id::text as release_id from public.site_release_heads where tenant_id = $1 and site_id = $2 and doc_kind = 'page' and doc_id = $3 and locale = 'en' and status = 'live'",
          [A, SITE_A, pageId],
        );

        const releaseId = readOptionalColumn(result.rows[0], "release_id");

        return releaseId === null || releaseId === undefined
          ? releaseId
          : readText(releaseId);
      };

      const preparePage = async (
        mode: PublishMode,
        pageId: string,
        versionId: string,
        reason: string,
      ) => {
        const withdraw = mode === "after_withdrawal";

        const initialPub = withdraw
          ? await webStudioPublishEndpoint.handler(
              await makePublishReq(pageId, versionId),
            )
          : undefined;

        expect(initialPub?.status).toBe(withdraw ? 200 : undefined);

        const caller = withdraw
          ? createRealPgSupabaseClient(ADMIN_URL, {
              role: "authenticated",
              session: readRequiredRow(SESSION_SPECS.get("pub-a")),
            })
          : undefined;

        const wd = await caller?.rpc("withdraw_site_release", {
          p_tenant_id: A,
          p_site_id: SITE_A,
          p_doc_kind: "page",
          p_doc_id: pageId,
          p_locale: "en",
          p_reason: reason,
          p_expected_release_id: await liveReleaseId(pageId),
        });

        expect(wd?.error).toBe(withdraw ? null : undefined);
      };

      const runBothOrders = async (mode: PublishMode) => {
        const pageOrder1 = await s.page(A, SITE_A, {
          title: `A5 ${mode} Order 1`,
          slug: `a5-${mode.replace("_", "-")}-o1-${randomUUID().slice(0, 8)}`,
        });

        const verOrder1 = await latestVersionOf(pageOrder1.id);

        await preparePage(
          mode,
          pageOrder1.id,
          verOrder1,
          "Withdraw before B2 race",
        );

        const deletions: Awaited<ReturnType<typeof deleteAsActor>>[] = [];

        beforeFulfil = async () => {
          deletions.push(await deleteAsActor(pageOrder1.id));
        };

        const pubRes1 = await webStudioPublishEndpoint.handler(
          await makePublishReq(pageOrder1.id, verOrder1),
        );

        expect(pubRes1.status, `${mode} order 1 publish`).toBe(200);
        expect(deletions.at(-1)?.ok, `${mode} order 1 delete refused`).toBe(
          false,
        );
        expect(deletions.at(-1)?.status, `${mode} order 1 delete status`).toBe(
          409,
        );

        const survivingSource1 = await s.admin.query(
          "select id from cms.pages where id = $1",
          [pageOrder1.id],
        );

        expect(survivingSource1.rows).toHaveLength(1);

        const liveHead1 = await s.admin.query(
          "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2",
          [A, pageOrder1.id],
        );

        expect(readOptionalColumn(liveHead1.rows[0], "status")).toBe("live");

        const pageOrder2 = await s.page(A, SITE_A, {
          title: `A5 ${mode} Order 2`,
          slug: `a5-${mode.replace("_", "-")}-o2-${randomUUID().slice(0, 8)}`,
        });

        const verOrder2 = await latestVersionOf(pageOrder2.id);

        await preparePage(
          mode,
          pageOrder2.id,
          verOrder2,
          "Withdraw before B2 order 2",
        );

        const deleter = new pg.Client({ connectionString: ADMIN_URL });
        await deleter.connect();

        try {
          await deleter.query("begin");

          const deleterPid = Number(
            readColumn(
              (await deleter.query("select pg_catalog.pg_backend_pid() as pid"))
                .rows[0],
              "pid",
            ),
          );

          await deleter.query("delete from cms.pages where id = $1", [
            pageOrder2.id,
          ]);

          const publication = { settled: false };

          const publishPromise = Promise.resolve(
            webStudioPublishEndpoint.handler(
              await makePublishReq(pageOrder2.id, verOrder2),
            ),
          ).finally(() => {
            publication.settled = true;
          });

          const deadline = Date.now() + 5000;
          let sawPending = false;

          while (!publication.settled && Date.now() < deadline) {
            const pending = await s.admin.query(
              "select id from public.publish_intents where tenant_id = $1 and page_doc_id = $2 and status = 'pending'",
              [A, pageOrder2.id],
            );

            if (pending.rows.length > 0) {
              sawPending = true;
              break;
            }

            await new Promise((resolve) => {
              setTimeout(resolve, 25);
            });
          }

          expect(
            sawPending,
            `${mode} order 2: the publish opened its intent before the deletion committed`,
          ).toBe(true);
          let sawWait = false;
          const waitDeadline = Date.now() + 10_000;

          while (!publication.settled && Date.now() < waitDeadline) {
            const waiting = await s.admin.query(
              "select 1 from pg_catalog.pg_stat_activity where $1::int = any(pg_catalog.pg_blocking_pids(pid))",
              [deleterPid],
            );

            if (waiting.rows.length > 0) {
              sawWait = true;
              break;
            }

            await new Promise((resolve) => {
              setTimeout(resolve, 25);
            });
          }

          expect(
            sawWait,
            `${mode} order 2: the publish waited for the deletion`,
          ).toBe(true);
          await deleter.query("commit");

          const pubRes2 = await publishPromise;
          expect(pubRes2.status, `${mode} order 2 publish refused`).toBe(404);
        } finally {
          await deleter.query("rollback").catch(() => undefined);
          await deleter.end().catch(() => undefined);
        }

        const liveHead2 = await s.admin.query(
          "select status from public.site_release_heads where tenant_id = $1 and doc_id = $2 and status = 'live'",
          [A, pageOrder2.id],
        );

        expect(liveHead2.rows, `${mode} order 2 zero live heads`).toHaveLength(
          0,
        );
      };

      await runBothOrders("first");
      await runBothOrders("after_withdrawal");
    }, 60_000);

    describe("AL-2671: a page is published from the exact save the person had open", () => {
      const autosavedPage = async () => {
        const page = await s.page(A, SITE_A, {
          title: "Opened",
          slug: `exact-${randomUUID().slice(0, 8)}`,
        });

        const newest = () => pageSave(page.id);

        const autosave = async (title: string) => {
          await s.payload.update({
            collection: "pages",
            id: page.id,
            data: { title },
            autosave: true,
            draft: true,
            overrideAccess: false,
            user: publisherA,
          });

          return await newest();
        };

        const seen = await autosave("What the publisher saw");

        return { page, seen, newest, autosave };
      };

      const publishPage = async (
        docId: number | string,
        version: { versionId: string; updatedAt?: number | string },
      ) => {
        const { webStudioPublishEndpoint } =
          await import("../../../../apps/admin/src/cms/publish-endpoints");

        const req = await publishRequest(
          new Request(
            "https://admin.example.org/web-studio/api/web-studio/publish",
            {
              method: "POST",
              headers: {
                cookie: "sb-test-user=pub-a",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                siteId: SITE_A,
                page: {
                  docId,
                  versionId: version.versionId,
                  versionUpdatedAt: version.updatedAt,
                },
                reach: "listed",
              }),
            },
          ),
        );

        const response = await webStudioPublishEndpoint.handler(req);

        return {
          status: response.status,
          body: readRow(await response.json()),
        };
      };

      it("keeps the serving build and budget for every interrupted, completed and repeated publication", async () => {
        const { page, seen } = await autosavedPage();
        const originalVersion = CAPACITY_PROFILE.version;
        const previousBuild = process.env.VERCEL_GIT_COMMIT_SHA;
        const oldBuild = "a".repeat(40);
        const newBuild = "b".repeat(40);

        const body = {
          siteId: SITE_A,
          requestKey: randomUUID(),
          expected: { pageReleaseId: null, navigationReleaseId: null },
          page: {
            docId: page.id,
            versionId: seen.versionId,
            versionUpdatedAt: seen.updatedAt,
          },
          reach: "listed",
        };

        const attempts = async () =>
          readRows(
            (
              await s.admin.query(
                `select attempt, phase, intent_id, build, app_profile, database_profile from cms.publish_capacity_audit
           where tenant=$1 and site_id=$2 and actor=$3 and request_key=$4 and page_id=$5 order by recorded_at`,
                [A, SITE_A, publisherA.id, body.requestKey, page.id],
              )
            ).rows,
          );

        const old = {
          build: oldBuild,
          app_profile: originalVersion - 1,
          database_profile: originalVersion,
        };

        const current = {
          build: newBuild,
          app_profile: originalVersion,
          database_profile: originalVersion,
        };

        try {
          vi.stubEnv("VERCEL_GIT_COMMIT_SHA", oldBuild);
          Object.assign(CAPACITY_PROFILE, { version: originalVersion - 1 });
          let interrupted: unknown;

          beforeFulfil = async () => {
            interrupted = await attempts();
          };

          failNextFulfil = true;
          expect((await callPublish(body)).status).toBe(503);
          expect(interrupted).toMatchObject([
            { phase: "started", ...old },
            { phase: "intent", ...old },
          ]);

          vi.stubEnv("VERCEL_GIT_COMMIT_SHA", newBuild);
          Object.assign(CAPACITY_PROFILE, { version: originalVersion });
          const finished = await callPublish(body);
          expect(finished.status).toBe(200);
          const receipt = readRow(await finished.json());
          const intent = readText(receipt.intentId);
          const replay = await callPublish(body);
          await expect(replay.json()).resolves.toMatchObject({
            code: "replay",
            intentId: intent,
          });

          const events = await attempts();
          expect(events).toMatchObject([
            { phase: "started", ...old },
            { phase: "intent", intent_id: intent, ...old },
            { phase: "unknown", intent_id: intent, ...old },
            { phase: "started", ...current },
            { phase: "intent", intent_id: intent, ...current },
            { phase: "published", intent_id: intent, ...current },
            { phase: "started", ...current },
            { phase: "replay", intent_id: intent, ...current },
          ]);
          expect(new Set(events.map((event) => event.attempt)).size).toBe(3);

          const releases = await s.admin.query(
            "select capacity_profile from public.site_releases where tenant_id=$1 and intent_id=$2",
            [A, intent],
          );

          expect(releases.rows).toEqual([
            { capacity_profile: originalVersion },
          ]);
        } finally {
          beforeFulfil = null;
          failNextFulfil = false;
          Object.assign(CAPACITY_PROFILE, { version: originalVersion });
          vi.stubEnv("VERCEL_GIT_COMMIT_SHA", previousBuild);
        }
      });

      it("waits for a committing publish after the draft changes and returns its receipt", async () => {
        const { page, seen, autosave } = await autosavedPage();

        const body = {
          siteId: SITE_A,
          requestKey: randomUUID(),
          expected: { pageReleaseId: null, navigationReleaseId: null },
          page: {
            docId: page.id,
            versionId: seen.versionId,
            versionUpdatedAt: seen.updatedAt,
          },
          reach: "listed",
        };

        let returned = false;

        const waitForWriter = async (reader: boolean) => {
          await vi.waitFor(
            async () => {
              const waiting = await s.admin.query(
                `select 1 from pg_locks w
               where not w.granted and pg_backend_pid() = any(pg_blocking_pids(w.pid))
                 and (not $1::boolean or exists (
                   select 1 from pg_locks r where not r.granted and r.locktype = 'advisory'
                     and w.pid = any(pg_blocking_pids(r.pid))))`,
                [reader],
              );

              expect(returned || waiting.rows.length > 0).toBe(true);
            },
            { timeout: 10_000 },
          );
        };

        await s.admin.query("begin");

        beforeFulfil = async () => {
          await s.admin.query(
            "select id from public.publish_intents where tenant_id=$1 and request_key=$2 for update",
            [A, body.requestKey],
          );
        };

        const first = callPublish(body);
        let repeat: Promise<Response>;

        try {
          await waitForWriter(false);
          await autosave("New wording during publication");
          repeat = callPublish(body).finally(() => {
            returned = true;
          });
          await waitForWriter(true);
        } finally {
          await s.admin.query("commit");
        }

        const original = await first;
        expect(original.status).toBe(200);
        const answer = await repeat;
        expect(answer.status).toBe(200);
        await expect(answer.json()).resolves.toEqual({
          ...readRow(await original.json()),
          code: "replay",
          alreadyFulfilled: true,
        });
        await expect(releasesOf(page.id)).resolves.toHaveLength(1);
      });

      it("names the owner on a refused return and publishes a corrected address immediately", async () => {
        const { page, seen, newest } = await autosavedPage();
        const original = readText(page.slug);

        const { webStudioHeadsEndpoint } =
          await import("../../../../apps/admin/src/cms/publish-endpoints");

        const changing = async () => {
          const req = await publishRequest(
            new Request(
              `https://admin.example.org/web-studio/api/web-studio/heads?docKind=page&docId=${page.id}&siteId=${SITE_A}`,
              { headers: { cookie: "sb-test-user=pub-a" } },
            ),
          );

          const response = await webStudioHeadsEndpoint.handler(req);
          expect(response.status).toBe(200);

          return readRow(await response.json()).addressChanging;
        };

        const rename = async (slug: string) => {
          await s.payload.update({
            collection: "pages",
            id: page.id,
            data: { slug },
            draft: true,
            overrideAccess: false,
            user: publisherA,
          });

          return await newest();
        };

        expect((await publishPage(page.id, seen)).status).toBe(200);
        await expect(changing()).resolves.toBeFalsy();
        const next = await rename(`${original}-now`);
        await expect(changing()).resolves.toBe(true);
        expect((await publishPage(page.id, next)).status).toBe(200);
        await expect(changing()).resolves.toBeFalsy();
        const again = await rename(original);
        await expect(publishPage(page.id, again)).resolves.toEqual({
          status: 409,
          body: {
            code: "address_reserved",
            error: `“/${original}” is an old address of the page “${next.title}”. It can't be used again.`,
          },
        });
        await expect(releasesOf(page.id)).resolves.toHaveLength(2);
        const corrected = await rename(`${original}-corrected`);
        expect((await publishPage(page.id, corrected)).status).toBe(200);
        await expect(releasesOf(page.id)).resolves.toHaveLength(3);
      });

      it("keeps one result for ten concurrent requests, a changed save and a deleted draft", async () => {
        const { page, seen, autosave } = await autosavedPage();
        const requestKey = randomUUID();

        const body = {
          siteId: SITE_A,
          requestKey,
          expected: { pageReleaseId: null, navigationReleaseId: null },
          page: {
            docId: page.id,
            versionId: seen.versionId,
            versionUpdatedAt: seen.updatedAt,
          },
          reach: "listed",
        };

        const replies = await Promise.all(
          Array.from({ length: 10 }, () => callPublish(body)),
        );

        const answers = await Promise.all(
          replies.map(async (r) => readRow(await r.json())),
        );

        expect(
          replies.map((r) => r.status),
          JSON.stringify(answers),
        ).toEqual(Array.from({ length: 10 }, () => 200));
        const original = answers.find((r) => r.alreadyFulfilled === false);
        expect(original).toBeDefined();
        expect(
          answers.filter((r) => r.alreadyFulfilled === false),
        ).toHaveLength(1);
        expect(original?.code).toBe("published");
        const replay = { ...original, code: "replay", alreadyFulfilled: true };
        expect(answers.filter((r) => r.alreadyFulfilled === true)).toEqual(
          Array.from({ length: 9 }, () => replay),
        );
        await autosave("New wording");
        await expect((await callPublish(body)).json()).resolves.toEqual(replay);
        const conflict = await callPublish({ ...body, reach: "link_only" });
        expect(conflict.status).toBe(409);
        await expect(conflict.json()).resolves.toMatchObject({
          code: "request_key_used",
        });
        await s.admin.query("delete from cms.pages where id=$1", [page.id]);
        await expect((await callPublish(body)).json()).resolves.toEqual(replay);

        const totals = await s.admin.query(
          `select count(*)::int as intents, count(r.id)::int as releases, max(h.head_revision)::int as revision,
           (select count(*)::int from public.audit_logs where tenant_id=$1 and details->>'intent_id'=$3) as audits,
           (select count(*)::int from public.media_uses where release_id=$4) as uses
           from public.publish_intents i left join public.site_releases r on i.id=r.intent_id
           left join public.site_release_heads h on h.release_id=r.id where i.tenant_id=$1 and i.page_doc_id=$2`,
          [A, page.id, original?.intentId, original?.pageReleaseId],
        );

        expect(totals.rows).toEqual([
          { intents: 1, releases: 1, revision: 1, audits: 1, uses: 0 },
        ]);
      });

      it("returns one withdrawal for ten requests and leaves a later release alone", async () => {
        const { webStudioWithdrawEndpoint } =
          await import("../../../../apps/admin/src/cms/publish-endpoints");

        const { page, seen } = await autosavedPage();
        const original = await publishPage(page.id, seen);
        expect(original.status).toBe(200);
        const release = readText(original.body.pageReleaseId);

        const withdraw = async () => {
          const request = await publishRequest(
            new Request(
              "https://admin.example.org/web-studio/api/web-studio/withdraw",
              {
                method: "POST",
                headers: {
                  cookie: "sb-test-user=pub-a",
                  "content-type": "application/json",
                },
                body: JSON.stringify({
                  siteId: SITE_A,
                  docKind: "page",
                  docId: page.id,
                  locale: "en",
                  reason: "Season ended",
                  expectedReleaseId: release,
                }),
              },
            ),
          );

          const reply = await webStudioWithdrawEndpoint.handler(request);
          expect(reply.status).toBe(200);

          return readRow(await reply.json());
        };

        const replies = await Promise.all(Array.from({ length: 10 }, withdraw));

        const originals = replies.filter(
          (reply) => reply.alreadyWithdrawn === undefined,
        );

        expect(originals).toHaveLength(1);
        expect(originals[0]).toMatchObject({
          withdrawnReleaseId: release,
          status: "withdrawn",
          headRevision: 2,
        });
        const replay = { ...originals[0], alreadyWithdrawn: true };
        expect(
          replies.filter((reply) => reply.alreadyWithdrawn === true),
        ).toEqual(Array.from({ length: 9 }, () => replay));
        const successor = await publishPage(page.id, seen);
        expect(successor.status).toBe(200);
        await expect(withdraw()).resolves.toEqual(replay);

        const totals = await s.admin.query(
          `select h.head_revision::int as revision, h.release_id as current,
            (select count(*)::int from public.publish_intents where tenant_id=$1 and page_doc_id=$2) intents,
            (select count(*)::int from public.site_releases where tenant_id=$1 and doc_id=$2) releases,
            (select count(*)::int from public.media_uses where release_id in ($3,h.release_id)) uses,
            (select count(*)::int from public.audit_logs where tenant_id=$1 and action='site_release.withdrawn'
               and details->>'withdrawn_release_id'=$3::uuid::text) withdrawals
           from public.site_release_heads h where tenant_id=$1 and doc_id=$2`,
          [A, page.id, release],
        );

        expect(totals.rows).toEqual([
          {
            revision: 3,
            current: successor.body.pageReleaseId,
            intents: 2,
            releases: 2,
            uses: 0,
            withdrawals: 1,
          },
        ]);
      });

      it("conflicting confirmations have one winner, even if both opened before fulfilment", async () => {
        const { page, seen } = await autosavedPage();

        const send = () =>
          callPublish({
            siteId: SITE_A,
            requestKey: randomUUID(),
            expected: { pageReleaseId: null, navigationReleaseId: null },
            page: {
              docId: page.id,
              versionId: seen.versionId,
              versionUpdatedAt: seen.updatedAt,
            },
            reach: "listed",
          });

        const replies = await Promise.all([send(), send()]);
        expect(replies.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([
          200, 409,
        ]);
        const refused = replies.find((r) => r.status === 409);
        await expect(refused?.json()).resolves.toMatchObject({
          code: "live_release_changed",
        });
        await expect(releasesOf(page.id)).resolves.toHaveLength(1);
      });

      const readHeads = async (docId: number | string) => {
        const { webStudioHeadsEndpoint } =
          await import("../../../../apps/admin/src/cms/publish-endpoints");

        const req = await publishRequest(
          new Request(
            `https://admin.example.org/web-studio/api/web-studio/heads?docKind=page&docId=${docId}&siteId=${SITE_A}`,
            { headers: { cookie: "sb-test-user=pub-a" } },
          ),
        );

        const response = await webStudioHeadsEndpoint.handler(req);
        expect(response.status).toBe(200);

        return readRow(await response.json());
      };

      it("refuses the save the person had open once an autosave replaced its text under the same version id", async () => {
        const { page, seen, autosave } = await autosavedPage();
        const replaced = await autosave("Typed by somebody else since");

        expect(replaced.versionId).toBe(seen.versionId);
        expect(replaced.updatedAt).not.toBe(seen.updatedAt);

        const refused = await publishPage(page.id, seen);

        expect(refused.status, JSON.stringify(refused.body)).toBe(409);
        expect(refused.body.code).toBe("stale");
        expect(refused.body.error).toMatch(/changed since you opened it/);
        await expect(releasesOf(page.id)).resolves.toEqual([]);

        const published = await publishPage(page.id, replaced);

        expect(published.status, JSON.stringify(published.body)).toBe(200);
        await expect(releasesOf(page.id)).resolves.toEqual([
          {
            doc_version_id: replaced.versionId,
            doc_updated_at: new Date(replaced.updatedAt),
            title: "Typed by somebody else since",
            page_version_updated_at: new Date(replaced.updatedAt),
          },
        ]);
      });

      it.each([
        ["names the save it had open", true],
        ["is a build that names the version id alone", false],
      ])(
        "refuses when a new autosave arrives after the intent opened and the caller %s",
        async (_case, namesSave) => {
          const { page, seen, autosave } = await autosavedPage();

          afterIntent = async () => {
            await autosave("Typed while publishing");
          };

          const refused = await publishPage(
            page.id,
            namesSave ? seen : { versionId: seen.versionId },
          );

          expect(afterIntent).toBeNull();
          expect(refused.status, JSON.stringify(refused.body)).toBe(409);
          await expectLaterAutosave(page.id, seen, "Typed while publishing");
          await expect(releasesOf(page.id)).resolves.toEqual([]);
        },
      );

      it("reports the published save and the newest save apart after a later autosave", async () => {
        const { page, seen, autosave } = await autosavedPage();
        const published = await publishPage(page.id, seen);

        const seenInstant: unknown = expect.toSatisfy(
          (value) => Date.parse(String(value)) === Date.parse(seen.updatedAt),
        );

        expect(published.status, JSON.stringify(published.body)).toBe(200);
        await expect(readHeads(page.id)).resolves.toMatchObject({
          latestVersionId: seen.versionId,
          latestVersionUpdatedAt: seen.updatedAt,
          head: {
            sourceVersionId: seen.versionId,
            sourceUpdatedAt: seenInstant,
          },
        });

        await autosave("Typed after publishing");

        const later = await expectLaterAutosave(
          page.id,
          seen,
          "Typed after publishing",
        );

        await expect(releasesOf(page.id)).resolves.toEqual([
          {
            doc_version_id: seen.versionId,
            doc_updated_at: new Date(seen.updatedAt),
            title: "What the publisher saw",
            page_version_updated_at: new Date(seen.updatedAt),
          },
        ]);
        const heads = await readHeads(page.id);

        expect(heads).toMatchObject({
          latestVersionId: later.versionId,
          latestVersionUpdatedAt: later.updatedAt,
          head: { sourceVersionId: seen.versionId },
        });
        expect(
          Date.parse(String(readColumn(heads, "head", "sourceUpdatedAt"))),
        ).toBe(Date.parse(seen.updatedAt));
      });

      it.each(["", "yesterday", 5])(
        "refuses a save time of %j before it reads or opens anything",
        async (updatedAt) => {
          const { page, seen } = await autosavedPage();

          const refused = await publishPage(page.id, {
            versionId: seen.versionId,
            updatedAt,
          });

          expect(refused.status).toBe(400);
          await expect(releasesOf(page.id)).resolves.toEqual([]);
        },
      );
    });
  });
});
