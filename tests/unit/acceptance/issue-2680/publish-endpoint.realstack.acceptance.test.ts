import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  bootCmsStack,
  type CmsStack,
} from "../issue-2679/cms-harness";
import {
  createRealPgSupabaseClient,
  type RealPgSessionSpec,
} from "./pg-supabase-adapter";

const SESSION_SPECS = vi.hoisted(() => new Map<string, RealPgSessionSpec>());
const SERVICE_CLIENT_STATE = vi.hoisted(() => ({
  failNextFulfil: false,
}));

vi.mock(
  "@payload-config",
  () => import("../../../../apps/admin/payload.config"),
);

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(
    (
      _url: string,
      _key: string,
      options: {
        cookies?: { getAll: () => Array<{ name: string; value: string }> };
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
      return createRealPgSupabaseClient(ADMIN_URL, {
        role: "authenticated",
        session: spec,
      });
    },
  ),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => {
    if (!ADMIN_URL) {
      return { client: null, error: new Error("missing ADMIN_URL") };
    }
    const real = createRealPgSupabaseClient(ADMIN_URL, {
      role: "service_role",
    });
    return {
      error: null,
      client: {
        ...real,
        rpc: async (name: string, params: Record<string, unknown>) => {
          if (
            name === "fulfil_site_publish" &&
            SERVICE_CLIENT_STATE.failNextFulfil
          ) {
            SERVICE_CLIENT_STATE.failNextFulfil = false;
            return {
              data: null,
              error: {
                code: "08006",
                message: "simulated fulfil interruption",
              },
            };
          }
          return real.rpc(name, params);
        },
      },
    };
  },
}));

const A = randomUUID();
const SITE_A = randomUUID();

describe("AL-2680 R2: Web Studio publish endpoint against real request_site_publish and fulfil_site_publish (real stack)", () => {
  it.skipIf(!IN_MIGRATE_JOB)("migrate supplies its database", () => {
    expect(ADMIN_URL).not.toBe("");
  });

  describe.skipIf(!ADMIN_URL)("against Payload and real Postgres RPCs", () => {
    let s: CmsStack;
    let publisherA: Awaited<ReturnType<CmsStack["person"]>>;

    beforeAll(async () => {
      s = await bootCmsStack();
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
        tenantId: A,
        assignmentId: publisherA.assignmentId,
      });
      await s.site(A, SITE_A);
    }, 120_000);

    afterAll(async () => {
      SESSION_SPECS.clear();
      SERVICE_CLIENT_STATE.failNextFulfil = false;
      if (s?.admin) {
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
    });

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
      const versionId = versions.rows[0].id as string;
      const navUpdatedAt = String(nav.updatedAt);

      const postPublish = async () => {
        const req = Object.assign(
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
          {
            user: publisherA,
            payload: s.payload,
            context: {},
            t: (key: string) => key,
          },
        );
        return webStudioPublishEndpoint.handler(req as never);
      };

      SERVICE_CLIENT_STATE.failNextFulfil = true;
      const failedRes = await postPublish();
      expect(failedRes.status).toBe(503);

      const pendingIntents = await s.admin.query(
        "select id, status, expires_at from public.publish_intents where tenant_id = $1 and page_doc_id = $2 order by created_at asc",
        [A, page.id],
      );
      expect(pendingIntents.rows).toHaveLength(1);
      expect(pendingIntents.rows[0].status).toBe("pending");
      const failedIntentId = pendingIntents.rows[0].id as string;

      const headsBeforeRetry = await s.admin.query(
        "select id from public.site_release_heads where tenant_id = $1 and doc_id in ($2, $3)",
        [A, page.id, nav.id],
      );
      expect(headsBeforeRetry.rows).toHaveLength(0);

      const retryRes = await postPublish();
      expect(retryRes.status).toBe(200);
      const retryBody = (await retryRes.json()) as {
        intentId: string;
        pageReleaseId: string | null;
        navigationReleaseId: string | null;
        reach: string;
        path: string | null;
      };
      expect(retryBody.intentId).not.toBe(failedIntentId);
      expect(retryBody.pageReleaseId).toBeTruthy();
      expect(retryBody.navigationReleaseId).toBeTruthy();
      expect(retryBody.reach).toBe("listed");
      expect(retryBody.path).toBe(`/${String(page.slug)}`);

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
      const serviceClient = createRealPgSupabaseClient(ADMIN_URL!, {
        role: "service_role",
      });
      const expiredFulfil = await serviceClient.rpc("fulfil_site_publish", {
        p_intent_id: failedIntentId,
        p_page_doc_id: page.id,
        p_page_version_id: versionId,
        p_page_slug: String(page.slug),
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
      expect(stillPending.rows[0].status).toBe("pending");
    });

    it("B1: resolves linked page addresses from live heads rather than renamed drafts and refuses links to non-live pages naming the link", async () => {
      const { webStudioPublishEndpoint } =
        await import("../../../../apps/admin/src/cms/publish-endpoints");

      const aboutSlug = `about-live-${randomUUID().slice(0, 8)}`;
      const renamedSlug = `our-story-draft-${randomUUID().slice(0, 8)}`;
      const aboutPage = await s.page(A, SITE_A, {
        title: "About",
        slug: aboutSlug,
      });
      const draftOnlyPage = await s.page(A, SITE_A, {
        title: "Unpublished Draft",
        slug: `draft-only-${randomUUID().slice(0, 8)}`,
      });
      const aboutVer = (
        await s.admin.query(
          "select id from cms._pages_v where parent_id = $1 and latest = true order by updated_at desc limit 1",
          [aboutPage.id],
        )
      ).rows[0].id as string;

      const callPublish = (payloadBody: Record<string, unknown>) => {
        const req = Object.assign(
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
          {
            user: publisherA,
            payload: s.payload,
            context: {},
            t: (key: string) => key,
          },
        );
        return webStudioPublishEndpoint.handler(req as never);
      };

      const pubAbout = await callPublish({
        siteId: SITE_A,
        page: { docId: aboutPage.id, versionId: aboutVer },
        reach: "listed",
      });
      expect(pubAbout.status).toBe(200);

      await s.service.serviceUpdate(s.payload as never, {
        collection: "pages",
        id: aboutPage.id,
        data: { slug: renamedSlug },
        draft: true,
      });

      const navLiveTarget = await s.navigation(A, SITE_A, {
        label: "Live Nav",
        items: [{ label: "About Us", page: aboutPage.id, openInNewTab: false }],
      });
      const pubNavLive = await callPublish({
        siteId: SITE_A,
        navigation: {
          docId: navLiveTarget.id,
          updatedAt: String(navLiveTarget.updatedAt),
        },
        reach: "listed",
      });
      expect(pubNavLive.status).toBe(200);
      const navLiveJson = (await pubNavLive.json()) as {
        navigationReleaseId: string;
      };
      const navRelease = await s.admin.query(
        "select body from public.site_releases where id = $1",
        [navLiveJson.navigationReleaseId],
      );
      expect(navRelease.rows[0].body).toMatchObject({
        items: [{ label: "About Us", href: `/${aboutSlug}` }],
      });

      const navDraftTarget = await s.navigation(A, SITE_A, {
        label: "Draft Nav",
        items: [
          {
            label: "Unpublished Item",
            page: draftOnlyPage.id,
            openInNewTab: false,
          },
        ],
      });
      const pubNavDraft = await callPublish({
        siteId: SITE_A,
        navigation: {
          docId: navDraftTarget.id,
          updatedAt: String(navDraftTarget.updatedAt),
        },
        reach: "listed",
      });
      expect(pubNavDraft.status).toBe(400);
      const draftErr = (await pubNavDraft.json()) as { error: string };
      expect(draftErr.error).toContain('Navigation item "Unpublished Item"');
    });
  });
});
