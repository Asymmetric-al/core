import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  bootCmsStack,
  type CmsStack,
} from "../issue-2679/cms-harness";

const SESSION_USERS = vi.hoisted(() => new Map<string, string>());
const LIVE_HEADS = vi.hoisted(() => new Set<string>());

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
      const userId = token ? (SESSION_USERS.get(token) ?? null) : null;
      return {
        auth: {
          getSession: async () => ({
            data: { session: userId ? { user: { id: userId } } : null },
          }),
        },
        from: (table: string) => {
          const filters: Record<string, string> = {};
          const chain = {
            select: () => chain,
            eq: (col: string, val: string) => {
              filters[col] = val;
              return chain;
            },
            limit: async () => {
              if (table !== "site_release_heads") {
                return { data: [], error: null };
              }
              const key = `${filters.tenant_id}:${filters.doc_kind}:${filters.doc_id}`;
              return {
                data: LIVE_HEADS.has(key) ? [{ id: randomUUID() }] : [],
                error: null,
              };
            },
          };
          return chain;
        },
      };
    },
  ),
}));

const A = randomUUID();
const SITE_A = randomUUID();

describe("AL-2680 WP7 PR 3: restore-as-draft (#2839 #2) and live-head delete refusal (real stack)", () => {
  it.skipIf(!IN_MIGRATE_JOB)("migrate supplies its database", () => {
    expect(ADMIN_URL).not.toBe("");
  });

  describe.skipIf(!ADMIN_URL)("against Payload and Postgres", () => {
    let s: CmsStack;
    let editorA: Awaited<ReturnType<CmsStack["person"]>>;

    beforeAll(async () => {
      s = await bootCmsStack();
      editorA = await s.person(A, "development");
      SESSION_USERS.set("editor-a", editorA.id);
      await s.site(A, SITE_A);
    }, 120_000);

    afterAll(async () => {
      SESSION_USERS.clear();
      LIVE_HEADS.clear();
      await s?.cleanup();
    });

    it("#2839 #2: restoring a published version restores as draft while published version and Core release stay unchanged", async () => {
      const page = await s.service.serviceCreate(s.payload as never, {
        collection: "pages",
        data: {
          tenant: A,
          site: SITE_A,
          title: "Published Title",
          slug: `restore-draft-${randomUUID().slice(0, 8)}`,
          _status: "published",
        },
        draft: false,
      });

      const publishedVersions = await s.admin.query(
        "select id, version__status from cms._pages_v where parent_id = $1 and version__status = 'published'",
        [page.id],
      );
      expect(publishedVersions.rows).toHaveLength(1);
      const publishedVersionId = publishedVersions.rows[0].id as string;

      await s.payload.update({
        collection: "pages",
        id: page.id,
        data: { title: "Newer Draft Title" },
        draft: true,
        overrideAccess: false,
        user: editorA,
        req: await s.reqFor(
          editorA,
          new Headers({ cookie: "sb-test-user=editor-a" }),
        ),
      });

      await new Promise((resolve) => setTimeout(resolve, 10));

      const restored = await s.payload.restoreVersion({
        collection: "pages",
        id: publishedVersionId,
        draft: true,
        overrideAccess: false,
        user: editorA,
        req: await s.reqFor(
          editorA,
          new Headers({ cookie: "sb-test-user=editor-a" }),
        ),
      });
      expect(restored._status).toBe("draft");
      expect(restored.title).toBe("Published Title");

      const stillPublished = await s.admin.query(
        "select id, version_title, version__status from cms._pages_v where id = $1",
        [publishedVersionId],
      );
      expect(stillPublished.rows[0].version__status).toBe("published");
      expect(stillPublished.rows[0].version_title).toBe("Published Title");

      const latestVersion = await s.admin.query(
        "select id, version__status, version_title from cms._pages_v where parent_id = $1 and latest = true order by updated_at desc",
        [page.id],
      );
      expect(latestVersion.rows).toHaveLength(1);
      expect(latestVersion.rows[0].version__status).toBe("draft");
      expect(latestVersion.rows[0].version_title).toBe("Published Title");

      const restoredReadable = await s.service.readPublishDocuments(
        s.payload as never,
        {
          tenantId: A,
          siteId: SITE_A,
          page: {
            docId: String(page.id),
            versionId: String(latestVersion.rows[0].id),
          },
          navigation: null,
        },
      );
      expect(restoredReadable.ok).toBe(true);

      await s.service.serviceDelete(s.payload as never, {
        collection: "pages",
        id: page.id,
      });
    });

    it("refuses deleting live-head pages and navigation on single and bulk actor delete, and allows delete after withdrawal", async () => {
      const livePage = await s.page(A, SITE_A, { title: "Live Page" });
      const liveNav = await s.navigation(A, SITE_A);
      const pageKey = `${A}:page:${livePage.id}`;
      const navKey = `${A}:navigation:${liveNav.id}`;
      LIVE_HEADS.add(pageKey);
      LIVE_HEADS.add(navKey);

      const withCookie = () =>
        s.reqFor(editorA, new Headers({ cookie: "sb-test-user=editor-a" }));

      const singlePage = await s.settle(
        s.payload.delete({
          collection: "pages",
          id: livePage.id,
          overrideAccess: false,
          user: editorA,
          req: await withCookie(),
        }),
      );
      expect(singlePage.ok).toBe(false);
      expect(singlePage.status).toBe(409);

      const bulkPage = await s.payload.delete({
        collection: "pages",
        where: { id: { equals: livePage.id } },
        overrideAccess: false,
        user: editorA,
        req: await withCookie(),
      });
      expect(bulkPage.docs).toHaveLength(0);
      expect(bulkPage.errors?.length).toBeGreaterThan(0);

      const singleNav = await s.settle(
        s.payload.delete({
          collection: "navigation",
          id: liveNav.id,
          overrideAccess: false,
          user: editorA,
          req: await withCookie(),
        }),
      );
      expect(singleNav.ok).toBe(false);
      expect(singleNav.status).toBe(409);

      const noSession = await s.settle(
        s.payload.delete({
          collection: "pages",
          id: livePage.id,
          overrideAccess: false,
          user: editorA,
          req: await s.reqFor(editorA),
        }),
      );
      expect(noSession.ok).toBe(false);

      LIVE_HEADS.delete(pageKey);
      LIVE_HEADS.delete(navKey);

      const afterWithdrawPage = await s.settle(
        s.payload.delete({
          collection: "pages",
          id: livePage.id,
          overrideAccess: false,
          user: editorA,
          req: await withCookie(),
        }),
      );
      expect(afterWithdrawPage.ok).toBe(true);

      const afterWithdrawNav = await s.settle(
        s.payload.delete({
          collection: "navigation",
          id: liveNav.id,
          overrideAccess: false,
          user: editorA,
          req: await withCookie(),
        }),
      );
      expect(afterWithdrawNav.ok).toBe(true);
    });

    it("readPublishDocuments reads exact page version and nav updatedAt and refuses moved ones", async () => {
      const page = await s.page(A, SITE_A, { title: "V1", slug: "v1-page" });
      const nav = await s.navigation(A, SITE_A);
      const versions1 = await s.admin.query(
        "select id from cms._pages_v where parent_id = $1 order by updated_at desc, id desc limit 1",
        [page.id],
      );
      const v1 = versions1.rows[0].id as string;

      const okRead = await s.service.readPublishDocuments(s.payload as never, {
        tenantId: A,
        siteId: SITE_A,
        page: { docId: page.id, versionId: v1 },
        navigation: { docId: nav.id, updatedAt: String(nav.updatedAt) },
      });
      expect(okRead.ok).toBe(true);

      await s.service.serviceUpdate(s.payload as never, {
        collection: "pages",
        id: page.id,
        data: { title: "V2" },
        draft: true,
      });
      const movedPage = await s.service.readPublishDocuments(
        s.payload as never,
        {
          tenantId: A,
          siteId: SITE_A,
          page: { docId: page.id, versionId: v1 },
        },
      );
      expect(movedPage).toEqual({ ok: false, reason: "page_version_moved" });

      const movedNav = await s.service.readPublishDocuments(
        s.payload as never,
        {
          tenantId: A,
          siteId: SITE_A,
          navigation: { docId: nav.id, updatedAt: "2020-01-01T00:00:00.000Z" },
        },
      );
      expect(movedNav).toEqual({ ok: false, reason: "navigation_moved" });

      await s.service.serviceDelete(s.payload as never, {
        collection: "pages",
        id: page.id,
      });
      await s.service.serviceDelete(s.payload as never, {
        collection: "navigation",
        id: nav.id,
      });
    });
  });
});
