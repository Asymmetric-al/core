import type { Where } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { createProviderSession } from "../shared/provider-session";
import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  bootCmsStack,
} from "../issue-2679/cms-harness";
import type { CmsStack } from "../issue-2679/cms-harness";
import { createRealPgSupabaseClient } from "./pg-supabase-adapter";
import type { RealPgSessionSpec } from "./pg-supabase-adapter";
import {
  readColumn,
  readInteger,
  readOptionalColumn,
  readRequiredRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";

const SESSION_SPECS = vi.hoisted(() => new Map<string, RealPgSessionSpec>());

const SESSION_HOOKS = vi.hoisted(
  () =>
    new Map<
      string,
      {
        calls: number;
        onAfterBeforeDelete?: () => Promise<void>;
        onBeforeAfterDelete?: () => Promise<void>;
      }
    >(),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The delete race needs two cookie-scoped Postgres sessions with lock probes between calls. A live Supabase Auth session cannot run those probes.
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
          auth: {
            getUser: async () => ({ data: { user: null } }),
            getSession: async () => ({ data: { session: null } }),
          },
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

      const hook = token ? SESSION_HOOKS.get(token) : undefined;

      if (!hook) {
        return {
          ...client,
          rpc: (name: string, params: unknown) =>
            name === "tenant_member_directory"
              ? client.from(name, readText(readColumn(params, "p_tenant_id")))
              : client.rpc(name, params),
          auth: {
            ...client.auth,
            getUser: async () => ({ data: { user: null } }),
          },
        };
      }

      hook.calls += 1;
      const callIndex = hook.calls;

      if (callIndex === 1 && hook.onAfterBeforeDelete) {
        const afterBefore = hook.onAfterBeforeDelete;
        const origRpc = client.rpc.bind(client);

        return {
          ...client,
          rpc: async (...args: Parameters<typeof origRpc>) => {
            const [fn] = args;
            const res = await origRpc(...args);

            if (fn === "web_studio_publish_hold") {
              await afterBefore();
            }

            return res;
          },
        };
      }

      if (callIndex === 2 && hook.onBeforeAfterDelete) {
        const beforeAfter = hook.onBeforeAfterDelete;
        const origGetSession = client.auth.getSession.bind(client.auth);

        return {
          ...client,
          auth: {
            ...client.auth,
            getSession: async () => {
              await beforeAfter();

              return await origGetSession();
            },
          },
        };
      }

      return client;
    },
  ),
}));

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const A = randomUUID();
const B = randomUUID();
const SITE_A = randomUUID();
const SITE_B = randomUUID();

type AdminQuery = {
  query: (
    sql: string,
    params: unknown[],
  ) => Promise<{ rows: { release_id: string | null }[] }>;
};

async function liveReleaseId(
  admin: AdminQuery,
  tenantId: string,
  siteId: string,
  docKind: "page" | "navigation",
  docId: string,
): Promise<string | null> {
  const res = await admin.query(
    `select release_id::text as release_id from public.site_release_heads
      where tenant_id = $1 and site_id = $2 and doc_kind = $3 and doc_id = $4 and locale = 'en' and status = 'live'`,
    [tenantId, siteId, docKind, docId],
  );

  return res.rows[0]?.release_id ?? null;
}

function readHistoryEntries(result: unknown): unknown[] {
  const entries: unknown = readColumn(result, "entries");

  if (!Array.isArray(entries)) {
    throw new TypeError("Expected history entries");
  }

  return entries;
}

describe("AL-2680 WP7 PR 3: restore-as-draft (#2839 #2) and real-session RLS live-head delete refusal (real stack)", () => {
  it.skipIf(!IN_MIGRATE_JOB)("migrate supplies its database", () => {
    expect(ADMIN_URL).not.toBe("");
  });

  describe.skipIf(!ADMIN_URL)("against Payload and Postgres RLS", () => {
    let s: CmsStack;
    let publisherA: Awaited<ReturnType<CmsStack["person"]>>;
    let editorNoPublishA: Awaited<ReturnType<CmsStack["person"]>>;
    let staffB: Awaited<ReturnType<CmsStack["person"]>>;

    const seedCoreMembership = async (
      tenantId: string,
      person: Awaited<ReturnType<CmsStack["person"]>>,
      staffRole: string,
      token: string,
    ) => {
      const email = `cpr-${person.id.slice(0, 8)}@example.test`;
      await s.admin.query(
        "insert into auth.users (id, email) values ($1, $2)",
        [person.id, email],
      );
      await s.admin.query(
        `insert into public.profiles (id, email, full_name, role, tenant_id)
         values ($1, $2, $3, 'admin', $4)
         on conflict (id) do update
           set email = excluded.email,
               full_name = excluded.full_name,
               role = excluded.role,
               tenant_id = excluded.tenant_id`,
        [person.id, email, `Staff ${token}`, tenantId],
      );
      await s.admin.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, revoked_at)
         values ($1, $2, $3, 'staff', $4, true, null)`,
        [person.assignmentId, person.id, tenantId, staffRole],
      );
      SESSION_SPECS.set(token, {
        userId: person.id,
        sessionId: await createProviderSession(s.admin, person.id),
        tenantId,
        assignmentId: person.assignmentId,
      });
    };

    const publishRealHead = async (opts: {
      sessionToken: string;
      tenantId: string;
      siteId: string;
      page?: {
        docId: string;
        versionId: string;
        slug: string;
        versionUpdatedAt?: string;
      };
      navigation?: { docId: string; updatedAt: string };
    }) => {
      const spec = readRequiredRow(SESSION_SPECS.get(opts.sessionToken));

      const caller = createRealPgSupabaseClient(ADMIN_URL, {
        role: "authenticated",
        session: spec,
      });

      const service = createRealPgSupabaseClient(ADMIN_URL, {
        role: "service_role",
      });

      const reqRes = await caller.rpc("request_site_publish", {
        p_tenant_id: opts.tenantId,
        p_site_id: opts.siteId,
        p_page_doc_id: opts.page?.docId ?? null,
        p_page_version_id: opts.page?.versionId ?? null,
        p_page_version_updated_at: opts.page?.versionUpdatedAt ?? null,
        p_page_slug: opts.page?.slug ?? null,
        p_subject_kind: opts.page ? "standard" : null,
        p_ministry_assignment_id: null,
        p_fund_id: null,
        p_referenced_worker_ids: [],
        p_referenced_fund_ids: [],
        p_navigation_doc_id: opts.navigation?.docId ?? null,
        p_navigation_updated_at: opts.navigation?.updatedAt ?? null,
        p_reach: "listed",
        p_locale: "en",
        p_navigation_referenced_worker_ids: [],
        p_navigation_referenced_fund_ids: [],
      });

      expect(reqRes.error, JSON.stringify(reqRes.error)).toBeNull();
      const intentId = readText(readColumn(reqRes.data, "intent_id"));

      const fulRes = await service.rpc("fulfil_site_publish", {
        p_intent_id: intentId,
        p_page_doc_id: opts.page?.docId ?? null,
        p_page_version_id: opts.page?.versionId ?? null,
        p_page_version_updated_at: opts.page?.versionUpdatedAt ?? null,
        p_page_slug: opts.page?.slug ?? null,
        p_page_body: opts.page ? { title: "Live", blocks: [] } : null,
        p_page_media_asset_ids: [],
        p_page_referenced_worker_ids: [],
        p_page_referenced_fund_ids: [],
        p_navigation_doc_id: opts.navigation?.docId ?? null,
        p_navigation_updated_at: opts.navigation?.updatedAt ?? null,
        p_navigation_body: opts.navigation
          ? { label: "Menu", items: [] }
          : null,
        p_content_digest: sha256(`cpr-${intentId}`),
        p_navigation_referenced_worker_ids: [],
        p_navigation_referenced_fund_ids: [],
      });

      expect(fulRes.error, JSON.stringify(fulRes.error)).toBeNull();
    };

    beforeAll(async () => {
      s = await bootCmsStack();
      publisherA = {
        ...(await s.person(A, "development")),
        selectedWebsite: SITE_A,
      };
      editorNoPublishA = {
        ...(await s.person(A, "finance")),
        selectedWebsite: SITE_A,
      };
      staffB = await s.person(B, "development");

      await s.admin.query(
        `insert into public.tenants (id, name, slug, status) values
         ($1, 'CPR Org A', $2, 'active'),
         ($3, 'CPR Org B', $4, 'active')`,
        [A, `cpr-a-${A.slice(0, 8)}`, B, `cpr-b-${B.slice(0, 8)}`],
      );
      await s.admin.query(
        `insert into public.sites (id, tenant_id, name, is_default, status) values
         ($1, $2, 'Site A', true, 'active'),
         ($3, $4, 'Site B', true, 'active')`,
        [SITE_A, A, SITE_B, B],
      );

      await seedCoreMembership(A, publisherA, "development", "pub-a");
      await seedCoreMembership(A, editorNoPublishA, "finance", "fin-a");
      await seedCoreMembership(B, staffB, "development", "pub-b");

      await s.site(A, SITE_A);
      await s.site(B, SITE_B);
    }, 120_000);

    afterAll(async () => {
      SESSION_SPECS.clear();

      if (s?.admin !== undefined) {
        for (const tenantId of [A, B]) {
          await s.admin
            .query("delete from public.audit_logs where tenant_id = $1", [
              tenantId,
            ])
            .catch(() => undefined);
          await s.admin
            .query(
              "delete from public.site_release_heads where tenant_id = $1",
              [tenantId],
            )
            .catch(() => undefined);
          await s.admin
            .query("delete from public.site_releases where tenant_id = $1", [
              tenantId,
            ])
            .catch(() => undefined);
          await s.admin
            .query("delete from public.publish_intents where tenant_id = $1", [
              tenantId,
            ])
            .catch(() => undefined);
          await s.admin
            .query("delete from authz.memberships where tenant_id = $1", [
              tenantId,
            ])
            .catch(() => undefined);
          await s.admin
            .query("delete from public.sites where tenant_id = $1", [tenantId])
            .catch(() => undefined);
          await s.admin
            .query("delete from public.profiles where tenant_id = $1", [
              tenantId,
            ])
            .catch(() => undefined);
          await s.admin
            .query("delete from public.tenants where id = $1", [tenantId])
            .catch(() => undefined);
        }

        for (const p of [publisherA, editorNoPublishA, staffB]) {
          if (p !== undefined) {
            await s.admin
              .query("delete from auth.users where id = $1", [p.id])
              .catch(() => undefined);
          }
        }
      }

      await s?.cleanup();
    });

    it("never labels later text as live when an older publisher left the autosave rolling", async () => {
      const page = await s.page(A, SITE_A);
      const cookie = { extraCookie: "sb-test-user=pub-a" };
      const url = `/web-studio/api/pages/${page.id}?draft=true&autosave=true&depth=0`;

      async function autosave(title: string, loadedAt: string) {
        const response = await s.restAs(
          publisherA,
          "PATCH",
          url,
          { title },
          {
            ...cookie,
            headers: {
              "x-asym-web-studio-loaded-at": loadedAt,
              "x-asym-web-studio-save-key": randomUUID(),
            },
          },
        );

        expect(response.status, JSON.stringify(response.json)).toBe(200);

        return readText(readColumn(response.json, "doc", "updatedAt"));
      }

      async function latestId() {
        const result = await s.admin.query(
          "select id from cms._pages_v where parent_id=$1 and autosave and latest",
          [page.id],
        );

        expect(result.rows).toHaveLength(1);

        return readRowId(result.rows[0]);
      }

      async function history() {
        const response = await s.restAs(
          publisherA,
          "GET",
          `/web-studio/api/web-studio/page-history?page=${page.id}`,
          undefined,
          cookie,
        );

        expect(response.status, JSON.stringify(response.json)).toBe(200);
        expect(readColumn(response.json, "publicationKnown")).toBe(true);

        return response.json;
      }

      const versionUpdatedAt = await autosave("Live", readText(page.updatedAt));
      const versionId = await latestId();

      await publishRealHead({
        sessionToken: "pub-a",
        tenantId: A,
        siteId: SITE_A,
        page: {
          docId: page.id,
          slug: readText(page.slug),
          versionId,
          versionUpdatedAt,
        },
      });
      expect(readColumn(await history(), "entries")).toContainEqual(
        expect.objectContaining({
          id: versionId,
          title: "Live",
          published: true,
          live: true,
        }),
      );
      await autosave("Only in the editor", versionUpdatedAt);
      await expect(latestId()).resolves.toBe(versionId);
      const changed = await history();

      expect(readColumn(changed, "current", "title")).toBe(
        "Only in the editor",
      );
      expect(readColumn(changed, "entries")).not.toContainEqual(
        expect.objectContaining({ id: versionId }),
      );
    });

    it("keeps the live source and takeover across interrupted pruning and a private restore", async () => {
      const page = await s.page(A, SITE_A);
      const pageId = page.id;
      const cookie = "sb-test-user=pub-a";
      const url = `/web-studio/api/pages/${pageId}?draft=true&depth=0`;
      let stamp = readText(page.updatedAt);

      async function save(
        title: string,
        autosave = false,
        colleague = false,
        signedIn = true,
      ) {
        const selected = colleague ? "sb-test-user=fin-a" : cookie;

        const reply = await s.restAs(
          colleague ? editorNoPublishA : publisherA,
          "PATCH",
          `${url}&autosave=${autosave}`,
          { title },
          {
            extraCookie: signedIn ? selected : undefined,
            headers: {
              "x-asym-web-studio-loaded-at": stamp,
              "x-asym-web-studio-save-key": randomUUID(),
            },
          },
        );

        expect(reply.status, JSON.stringify(reply.json)).toBe(200);
        stamp = readText(readColumn(reply.json, "doc", "updatedAt"));
      }

      const versions = async () =>
        (
          await s.admin.query<{
            id: string;
            version_title: string;
            autosave: boolean;
            latest: boolean;
          }>(
            "select id,version_title,autosave,latest from cms._pages_v where parent_id=$1 order by updated_at desc",
            [pageId],
          )
        ).rows;

      await save("Live", true);
      const versionId = readRowId((await versions())[0]);

      const selection = await s.service.readPublishDocuments(s.payload, {
        tenantId: A,
        siteId: SITE_A,
        page: { docId: pageId, versionId, versionUpdatedAt: stamp },
      });

      expect(selection.ok).toBe(true);
      expect((await versions())[0]?.autosave).toBe(false);

      await publishRealHead({
        sessionToken: "pub-a",
        tenantId: A,
        siteId: SITE_A,
        page: { docId: pageId, versionId, slug: readText(page.slug) },
      });

      const snapshot = async () =>
        (
          await s.admin.query<{
            version: unknown;
            release: unknown;
            head: unknown;
          }>(
            `select to_jsonb(v) as version, to_jsonb(r) as release, to_jsonb(h) as head
           from cms._pages_v v join public.site_releases r on r.doc_version_id=v.id
           join public.site_release_heads h on h.release_id=r.id where v.id=$1`,
            [versionId],
          )
        ).rows;

      await save("Before the handover", true);
      await save("After the handover", true, true);
      const before = await snapshot();
      expect(before).toHaveLength(1);

      for (let index = 1; index <= 125; index += 1) {
        if (index % 16 === 0) {
          await save("Working", true);
        }

        await save(`Save ${index}`, false, false, index < 110);
      }

      const interrupted = await versions();
      expect(
        interrupted.filter((row) => row.version_title.startsWith("Save ")),
      ).toHaveLength(125);
      const savedIds = interrupted.map((row) => row.id);

      await save("Working again", true);
      expect((await versions()).map((row) => row.id)).toEqual(
        expect.arrayContaining(savedIds),
      );

      const hideRelease = `hide_release_${randomUUID().replaceAll("-", "")}`;

      await s.admin.query(
        `create policy ${hideRelease} on public.site_releases as restrictive for select
         to authenticated using (doc_id <> '${pageId}'::uuid)`,
      );

      try {
        await save("Save 126");
        expect((await versions()).map((row) => row.id)).toEqual(
          expect.arrayContaining(savedIds),
        );
      } finally {
        await s.admin.query(
          `drop policy ${hideRelease} on public.site_releases`,
        );
      }

      const hold = `cms.history_hold_${randomUUID().replaceAll("-", "")}`;

      await s.admin.query(
        `create table ${hold}(version_id uuid references cms._pages_v(id) on delete restrict)`,
      );

      try {
        await s.admin.query(
          `insert into ${hold} select id from cms._pages_v where parent_id=$1 and version_title='Save 1'`,
          [pageId],
        );

        await save("Save 127");
        const blocked = await versions();
        expect(blocked[0]?.version_title).toBe("Save 127");
        expect(blocked.some((row) => row.version_title === "Save 1")).toBe(
          true,
        );
      } finally {
        await s.admin.query(`drop table ${hold}`);
      }

      await save("Next");
      const after = await versions();
      expect(
        after.filter((row) => row.version_title.startsWith("Save ")),
      ).toHaveLength(100);
      expect(
        after.some((row) => row.version_title === "Before the handover"),
      ).toBe(true);
      expect(after.some((row) => row.id === versionId)).toBe(true);
      expect(after.some((row) => row.version_title === "Save 27")).toBe(false);
      expect(after.some((row) => row.version_title === "Save 28")).toBe(true);

      async function allEntries() {
        const entries: unknown[] = [];
        const ids = new Set<string>();
        let cursorQuery = "";

        do {
          const history = await s.restAs(
            publisherA,
            "GET",
            `/web-studio/api/web-studio/page-history?page=${pageId}${cursorQuery}`,
            undefined,
            { extraCookie: cookie },
          );

          expect(history.status).toBe(200);
          const batch = readHistoryEntries(history.json);
          expect(batch.length).toBeLessThanOrEqual(20);
          entries.push(...batch);

          for (const item of batch) {
            ids.add(readRowId(item));
          }

          expect(ids.size).toBe(entries.length);
          const cursor = readColumn(history.json, "before");

          if (cursor === null) {
            break;
          }

          expect(readText(cursor).split(",")[1]).toBe(readRowId(batch.at(-1)));
          cursorQuery = `&before=${encodeURIComponent(readText(cursor))}`;
        } while (entries.length <= after.length);

        expect(entries.length).toBeGreaterThan(100);
        expect(entries.length).toBeLessThanOrEqual(after.length);

        return entries;
      }

      await expect(allEntries()).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: versionId,
            published: true,
            live: true,
          }),
          expect.objectContaining({
            title: "Before the handover",
            cause: "Before Staff fin-a took over",
          }),
        ]),
      );

      await s.admin.query(
        "update authz.memberships set is_active=false, revoked_at=now() where id=$1",
        [editorNoPublishA.assignmentId],
      );

      try {
        const former = JSON.stringify(await allEntries());
        expect(former).toContain("Before a former colleague took over");
        expect(former).not.toContain("Staff fin-a");
      } finally {
        await s.admin.query(
          "update authz.memberships set is_active=true, revoked_at=null where id=$1",
          [editorNoPublishA.assignmentId],
        );
      }

      const result = await s.restAs(
        publisherA,
        "POST",
        `/web-studio/api/pages/versions/${versionId}?draft=true`,
        undefined,
        {
          extraCookie: cookie,
          headers: {
            "x-asym-web-studio-loaded-at": stamp,
            "x-asym-web-studio-save-key": randomUUID(),
          },
        },
      );

      expect(result.status, JSON.stringify(result.json)).toBe(200);
      expect((await versions())[0]).toMatchObject({
        version_title: "Live",
        latest: true,
      });
      await expect(snapshot()).resolves.toEqual(before);
    }, 180_000);

    it("#2839 #2: restoring a published version restores as draft while published version and Core release stay unchanged", async () => {
      const pageSlug = `restore-draft-${randomUUID().slice(0, 8)}`;

      const page = await s.service.serviceCreate(s.payload, {
        collection: "pages",
        data: {
          tenant: A,
          site: SITE_A,
          title: "Published Title",
          slug: pageSlug,
          _status: "published",
        },
        draft: false,
      });

      s.created.push(["pages", page.id]);

      const publishedVersions = await s.admin.query(
        "select id, version__status from cms._pages_v where parent_id = $1 and version__status = 'published'",
        [page.id],
      );

      expect(publishedVersions.rows).toHaveLength(1);
      const publishedVersionId = readRowId(publishedVersions.rows[0]);

      await publishRealHead({
        sessionToken: "pub-a",
        tenantId: A,
        siteId: SITE_A,
        page: {
          docId: page.id,
          versionId: publishedVersionId,
          slug: pageSlug,
        },
      });

      const headBefore = readRequiredRow(
        (
          await s.admin.query<{
            status: string;
            release_id: string | null;
            head_revision: string;
          }>(
            "select status, release_id, head_revision from public.site_release_heads where tenant_id = $1 and site_id = $2 and doc_kind = 'page' and doc_id = $3 and locale = 'en'",
            [A, SITE_A, page.id],
          )
        ).rows[0],
      );

      expect(headBefore.status).toBe("live");
      expect(headBefore.release_id).toBeTruthy();

      await s.payload.update({
        collection: "pages",
        id: page.id,
        data: { title: "Newer Draft Title" },
        draft: true,
        overrideAccess: false,
        user: publisherA,
        req: await s.reqFor(
          publisherA,
          new Headers({ cookie: "sb-test-user=pub-a" }),
        ),
      });

      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });

      const restored = await s.payload.restoreVersion({
        collection: "pages",
        id: publishedVersionId,
        draft: true,
        overrideAccess: false,
        user: publisherA,
        req: await s.reqFor(
          publisherA,
          new Headers({ cookie: "sb-test-user=pub-a" }),
        ),
      });

      expect(restored._status).toBe("draft");
      expect(restored.title).toBe("Published Title");

      const stillPublished = await s.admin.query(
        "select id, version_title, version__status from cms._pages_v where id = $1",
        [publishedVersionId],
      );

      expect(readColumn(stillPublished.rows[0], "version__status")).toBe(
        "published",
      );
      expect(readColumn(stillPublished.rows[0], "version_title")).toBe(
        "Published Title",
      );

      const latestVersion = await s.admin.query(
        "select id, version__status, version_title from cms._pages_v where parent_id = $1 and latest = true order by updated_at desc",
        [page.id],
      );

      expect(latestVersion.rows).toHaveLength(1);
      expect(readColumn(latestVersion.rows[0], "version__status")).toBe(
        "draft",
      );
      expect(readColumn(latestVersion.rows[0], "version_title")).toBe(
        "Published Title",
      );

      const headAfter = (
        await s.admin.query<{
          status: string;
          release_id: string | null;
          head_revision: string;
        }>(
          "select status, release_id, head_revision from public.site_release_heads where tenant_id = $1 and site_id = $2 and doc_kind = 'page' and doc_id = $3 and locale = 'en'",
          [A, SITE_A, page.id],
        )
      ).rows[0];

      expect(headAfter).toEqual(headBefore);
    });

    it.each([
      { original: "Old", draft: "News", matches: true },
      { original: "News", draft: "Old", matches: false },
    ])(
      "filtered bulk delete checks the latest draft after a rename from $original to $draft",
      async ({ original, draft, matches }) => {
        const page = await s.page(A, SITE_A, { title: original });
        const secondSite = await s.site(A);
        const otherSite = await s.page(A, secondSite.id, { title: "News" });
        const otherOrg = await s.page(B, SITE_B, { title: "News" });
        const unselected = await s.page(A, SITE_A, { title: "News" });
        const selected = [page.id, otherSite.id, otherOrg.id];
        const user = { ...publisherA, siteId: SITE_A };

        const actor = {
          collection: "pages",
          user,
          overrideAccess: false,
        } as const;

        await s.payload.update({
          ...actor,
          id: page.id,
          draft: true,
          data: { title: draft },
        });

        const where: Where = {
          and: [{ id: { in: selected } }, { title: { equals: "News" } }],
        };

        const expected = matches ? [page.id] : [];

        const listed = await s.payload.find({ ...actor, where, draft: true });

        expect(listed.docs.map(({ id }) => id)).toEqual(expected);

        const removed = await s.payload.delete({
          ...actor,
          where,
          req: await s.reqFor(
            user,
            new Headers({ cookie: "sb-test-user=pub-a" }),
          ),
        });

        expect(removed.errors).toEqual([]);
        expect(removed.docs.map(({ id }) => id)).toEqual(expected);

        const left = await s.admin.query(
          "select id::text as id from cms.pages where id::text = any($1)",
          [[...selected, unselected.id]],
        );

        expect(left.rows.map(readRowId).toSorted()).toEqual(
          [
            otherSite.id,
            otherOrg.id,
            unselected.id,
            ...(matches ? [] : [page.id]),
          ].toSorted(),
        );
      },
    );

    it.each(["and", "or"] as const)(
      "a delete of several pages removes only the one that matches every group of the filter (%s first)",
      async (first) => {
        const title = `Old page, ${first} first`;
        const match = await s.page(A, SITE_A, { title });
        const sameTitle = await s.page(A, SITE_A, { title });
        const sameList = await s.page(A, SITE_A, { title: "Listed" });
        const and = [{ title: { equals: title } }];

        const or = [match, sameList].map(({ id }) => ({ id: { equals: id } }));

        const removed = await s.payload.delete({
          collection: "pages",
          where: first === "and" ? { and, or } : { or, and },
          overrideAccess: false,
          user: publisherA,
          req: await s.reqFor(
            publisherA,
            new Headers({ cookie: "sb-test-user=pub-a" }),
          ),
        });

        expect(removed.errors).toEqual([]);
        expect(removed.docs.map(({ id }) => id)).toEqual([match.id]);

        const left = await s.admin.query(
          "select id::text as id from cms.pages where id::text = any($1)",
          [[match.id, sameTitle.id, sameList.id]],
        );

        expect(left.rows.map(readRowId).toSorted()).toEqual(
          [sameTitle.id, sameList.id].toSorted(),
        );
      },
    );

    it("R4: enforces live-head delete refusal via real site_release_heads RLS across publisher of A, non-publisher of A, and staff of B", async () => {
      const { hasLiveSiteHead, openCoreSession } =
        await import("../../../../apps/admin/src/cms/tenancy/core-session");

      const livePageA = await s.page(A, SITE_A, {
        title: "Live Page A",
        slug: `live-page-a-${randomUUID().slice(0, 8)}`,
      });

      const liveNavA = await s.navigation(A, SITE_A);

      const livePageB = await s.page(B, SITE_B, {
        title: "Live Page B",
        slug: `live-page-b-${randomUUID().slice(0, 8)}`,
      });

      const vA = readRowId(
        (
          await s.admin.query(
            "select id from cms._pages_v where parent_id = $1 and latest = true limit 1",
            [livePageA.id],
          )
        ).rows[0],
      );

      const vB = readRowId(
        (
          await s.admin.query(
            "select id from cms._pages_v where parent_id = $1 and latest = true limit 1",
            [livePageB.id],
          )
        ).rows[0],
      );

      await publishRealHead({
        sessionToken: "pub-a",
        tenantId: A,
        siteId: SITE_A,
        page: {
          docId: livePageA.id,
          versionId: vA,
          slug: readText(livePageA.slug),
        },
        navigation: {
          docId: liveNavA.id,
          updatedAt: readText(liveNavA.updatedAt),
        },
      });
      await publishRealHead({
        sessionToken: "pub-b",
        tenantId: B,
        siteId: SITE_B,
        page: {
          docId: livePageB.id,
          versionId: vB,
          slug: readText(livePageB.slug),
        },
      });

      const menuRelease = async () =>
        await s.admin.query(
          `select h.release_id,h.head_revision,to_jsonb(r) as release from public.site_release_heads h join public.site_releases r on h.release_id=r.id
         where h.tenant_id=$1 and h.site_id=$2 and h.doc_kind='navigation' and h.doc_id=$3 and h.status='live'`,
          [A, SITE_A, liveNavA.id],
        );

      const publicMenu = await menuRelease();
      expect(publicMenu.rows).toHaveLength(1);

      const privateMenu = async (data: Record<string, string>, time: string) =>
        await s.restAs(
          publisherA,
          "PATCH",
          `/web-studio/api/navigation/${liveNavA.id}?depth=0`,
          data,
          {
            extraCookie: "sb-test-user=pub-a",
            headers: {
              "x-asym-web-studio-loaded-at": time,
              "x-asym-web-studio-save-key": randomUUID(),
            },
          },
        );

      const draft = await privateMenu(
        { label: "Private menu" },
        readText(liveNavA.updatedAt),
      );

      expect(draft.status).toBe(200);

      const history = await s.restAs(
        publisherA,
        "GET",
        `/web-studio/api/web-studio/menu-history?menu=${liveNavA.id}`,
        undefined,
        { extraCookie: "sb-test-user=pub-a" },
      );

      expect(history.status).toBe(200);

      const earlier = readText(
        readColumn(readHistoryEntries(history.json)[1], "id"),
      );

      expect(readColumn(readHistoryEntries(history.json)[1], "live")).toBe(
        true,
      );

      const restoredMenu = await privateMenu(
        { restoreVersion: earlier },
        readText(readColumn(draft.json, "doc", "updatedAt")),
      );

      expect(restoredMenu.status).toBe(200);
      expect((await menuRelease()).rows).toEqual(publicMenu.rows);
      expect(history.json).toMatchObject({ liveBeforeHistory: false });
      await s.admin.query(
        "delete from cms.menu_checkpoints where menu_id=$1 and saved_at=$2",
        [liveNavA.id, liveNavA.updatedAt],
      );

      const afterRollout = await s.restAs(
        publisherA,
        "GET",
        `/web-studio/api/web-studio/menu-history?menu=${liveNavA.id}`,
        undefined,
        { extraCookie: "sb-test-user=pub-a" },
      );

      expect(afterRollout.json).toMatchObject({ liveBeforeHistory: true });

      const reqPubA = () =>
        s.reqFor(publisherA, new Headers({ cookie: "sb-test-user=pub-a" }));

      const reqFinA = () =>
        s.reqFor(
          editorNoPublishA,
          new Headers({ cookie: "sb-test-user=fin-a" }),
        );

      const reqPubB = () =>
        s.reqFor(staffB, new Headers({ cookie: "sb-test-user=pub-b" }));

      const singlePagePubA = await s.settle(
        s.payload.delete({
          collection: "pages",
          id: livePageA.id,
          overrideAccess: false,
          user: publisherA,
          req: await reqPubA(),
        }),
      );

      expect(singlePagePubA.ok).toBe(false);
      expect(singlePagePubA.status).toBe(409);

      const bulkPagePubA = await s.payload.delete({
        collection: "pages",
        where: { id: { equals: livePageA.id } },
        overrideAccess: false,
        user: publisherA,
        req: await reqPubA(),
      });

      expect(bulkPagePubA.docs).toHaveLength(0);
      expect(bulkPagePubA.errors?.length).toBeGreaterThan(0);

      const singleNavPubA = await s.settle(
        s.payload.delete({
          collection: "navigation",
          id: liveNavA.id,
          overrideAccess: false,
          user: publisherA,
          req: await reqPubA(),
        }),
      );

      expect(singleNavPubA.ok).toBe(false);
      expect(singleNavPubA.status).toBe(409);

      const singlePageNoPubA = await s.settle(
        s.payload.delete({
          collection: "pages",
          id: livePageA.id,
          overrideAccess: false,
          user: editorNoPublishA,
          req: await reqFinA(),
        }),
      );

      expect(singlePageNoPubA.ok).toBe(false);
      expect(singlePageNoPubA.status).toBe(409);

      const singleNavNoPubA = await s.settle(
        s.payload.delete({
          collection: "navigation",
          id: liveNavA.id,
          overrideAccess: false,
          user: editorNoPublishA,
          req: await reqFinA(),
        }),
      );

      expect(singleNavNoPubA.ok).toBe(false);
      expect(singleNavNoPubA.status).toBe(409);

      const bSession = await openCoreSession(await reqPubB());

      if (!bSession) {
        throw new Error("Missing publisher B session");
      }

      expect(bSession.tenantId).toBe(
        readRequiredRow(SESSION_SPECS.get("pub-b")).tenantId,
      );

      const bSessionReadingA = await hasLiveSiteHead(
        {
          client: bSession.client,
          tenantId: A,
        },
        "page",
        livePageA.id,
      );

      expect(bSessionReadingA).toBe("unreadable");

      const crossOrgDelete = await s.settle(
        s.payload.delete({
          collection: "pages",
          id: livePageA.id,
          overrideAccess: false,
          user: staffB,
          req: await reqPubB(),
        }),
      );

      expect(crossOrgDelete.ok).toBe(false);

      const ownOrgLiveB = await s.settle(
        s.payload.delete({
          collection: "pages",
          id: livePageB.id,
          overrideAccess: false,
          user: staffB,
          req: await reqPubB(),
        }),
      );

      expect(ownOrgLiveB.ok).toBe(false);
      expect(ownOrgLiveB.status).toBe(409);

      const noSession = await s.settle(
        s.payload.delete({
          collection: "pages",
          id: livePageA.id,
          overrideAccess: false,
          user: publisherA,
          req: await s.reqFor(publisherA),
        }),
      );

      expect(noSession.ok).toBe(false);

      const callerA = createRealPgSupabaseClient(ADMIN_URL, {
        role: "authenticated",
        session: readRequiredRow(SESSION_SPECS.get("pub-a")),
      });

      const wPage = await callerA.rpc("withdraw_site_release", {
        p_tenant_id: A,
        p_site_id: SITE_A,
        p_doc_kind: "page",
        p_doc_id: livePageA.id,
        p_locale: "en",
        p_reason: "Retire page",
        p_expected_release_id: await liveReleaseId(
          s.admin,
          A,
          SITE_A,
          "page",
          livePageA.id,
        ),
      });

      expect(wPage.error).toBeNull();

      const wNav = await callerA.rpc("withdraw_site_release", {
        p_tenant_id: A,
        p_site_id: SITE_A,
        p_doc_kind: "navigation",
        p_doc_id: liveNavA.id,
        p_locale: "en",
        p_reason: "Retire nav",
        p_expected_release_id: await liveReleaseId(
          s.admin,
          A,
          SITE_A,
          "navigation",
          liveNavA.id,
        ),
      });

      expect(wNav.error).toBeNull();

      const afterWithdrawPageByNonPublisher = await s.settle(
        s.payload.delete({
          collection: "pages",
          id: livePageA.id,
          overrideAccess: false,
          user: editorNoPublishA,
          req: await reqFinA(),
        }),
      );

      expect(afterWithdrawPageByNonPublisher.ok).toBe(true);

      const afterWithdrawNavByPublisher = await s.settle(
        s.payload.delete({
          collection: "navigation",
          id: liveNavA.id,
          overrideAccess: false,
          user: publisherA,
          req: await reqPubA(),
        }),
      );

      expect(afterWithdrawNavByPublisher.ok).toBe(true);

      const callerB = createRealPgSupabaseClient(ADMIN_URL, {
        role: "authenticated",
        session: readRequiredRow(SESSION_SPECS.get("pub-b")),
      });

      const wPageB = await callerB.rpc("withdraw_site_release", {
        p_tenant_id: B,
        p_site_id: SITE_B,
        p_doc_kind: "page",
        p_doc_id: livePageB.id,
        p_locale: "en",
        p_reason: "Retire B page",
        p_expected_release_id: await liveReleaseId(
          s.admin,
          B,
          SITE_B,
          "page",
          livePageB.id,
        ),
      });

      expect(wPageB.error).toBeNull();

      const afterWithdrawPageB = await s.settle(
        s.payload.delete({
          collection: "pages",
          id: livePageB.id,
          overrideAccess: false,
          user: staffB,
          req: await reqPubB(),
        }),
      );

      expect(afterWithdrawPageB.ok).toBe(true);
    });

    it("readPublishDocuments reads exact page version and nav updatedAt and refuses moved ones", async () => {
      const page = await s.page(A, SITE_A, { title: "V1", slug: "v1-page" });
      const nav = await s.navigation(A, SITE_A);

      const versions1 = await s.admin.query(
        "select id from cms._pages_v where parent_id = $1 order by updated_at desc, id desc limit 1",
        [page.id],
      );

      const v1 = readRowId(versions1.rows[0]);

      const okRead = await s.service.readPublishDocuments(s.payload, {
        tenantId: A,
        siteId: SITE_A,
        page: { docId: page.id, versionId: v1 },
        navigation: { docId: nav.id, updatedAt: readText(nav.updatedAt) },
      });

      expect(okRead.ok).toBe(true);

      await s.service.serviceUpdate(s.payload, {
        collection: "pages",
        id: page.id,
        data: { title: "V2" },
        draft: true,
      });

      const movedPage = await s.service.readPublishDocuments(s.payload, {
        tenantId: A,
        siteId: SITE_A,
        page: { docId: page.id, versionId: v1 },
      });

      expect(movedPage).toEqual({ ok: false, reason: "page_version_moved" });

      const movedNav = await s.service.readPublishDocuments(s.payload, {
        tenantId: A,
        siteId: SITE_A,
        navigation: { docId: nav.id, updatedAt: "2020-01-01T00:00:00.000Z" },
      });

      expect(movedNav).toEqual({ ok: false, reason: "navigation_moved" });

      await s.service.serviceDelete(s.payload, {
        collection: "pages",
        id: page.id,
      });
      await s.service.serviceDelete(s.payload, {
        collection: "navigation",
        id: nav.id,
      });
    });

    it("keeps the page when the final publication check takes over five seconds", async () => {
      const page = await s.page(A, SITE_A);
      const token = randomUUID();
      const { promise, resolve } = Promise.withResolvers<undefined>();
      let timer: ReturnType<typeof setTimeout> | undefined;
      SESSION_SPECS.set(token, readRequiredRow(SESSION_SPECS.get("pub-a")));
      SESSION_HOOKS.set(token, {
        calls: 0,
        onBeforeAfterDelete: async () => {
          timer = setTimeout(() => resolve(undefined), 7000);
          await promise;
        },
      });

      try {
        const req = await s.reqFor(
          publisherA,
          new Headers({ cookie: `sb-test-user=${token}` }),
        );

        await expect(
          s.payload.delete({
            collection: "pages",
            id: page.id,
            user: publisherA,
            req,
            overrideAccess: false,
          }),
        ).rejects.toMatchObject({ status: 503 });
        expect(
          (
            await s.admin.query("select id from cms.pages where id=$1", [
              page.id,
            ])
          ).rows,
        ).toHaveLength(1);
      } finally {
        clearTimeout(timer);
        resolve(undefined);
        SESSION_HOOKS.delete(token);
        SESSION_SPECS.delete(token);
      }
    }, 20_000);

    it("N6: bulk delete racing first publish and withdrawn-head republish rolls back in both orders", async () => {
      const countPageRows = async (pageId: string): Promise<number> => {
        const res = await s.admin.query(
          "select count(*)::int as n from cms.pages where id = $1",
          [pageId],
        );

        return readInteger(readColumn(res.rows[0], "n"));
      };

      const readHeadState = async (pageId: string): Promise<string | null> => {
        const res = await s.admin.query<{ status: string }>(
          `select status from public.site_release_heads
            where tenant_id = $1 and site_id = $2 and doc_kind = 'page' and doc_id = $3 and locale = 'en'`,
          [A, SITE_A, pageId],
        );

        return res.rows[0]?.status ?? null;
      };

      const waitForBlockedShareLock = async (deadlineMs: number) => {
        const start = Date.now();

        while (Date.now() - start < deadlineMs) {
          const res = await s.admin.query(
            `select count(*)::int as n
               from pg_stat_activity
              where state = 'active'
                and wait_event_type = 'Lock'
                and query ilike '%from cms.pages%'`,
          );

          if (readInteger(readColumn(res.rows[0], "n")) > 0) {
            return;
          }

          await new Promise((resolve) => {
            setTimeout(resolve, 25);
          });
        }

        throw new Error(
          "Timed out waiting for publish FOR SHARE probe to block on bulk delete",
        );
      };

      const pageOrderA = await s.page(A, SITE_A, {
        title: "N6 Order A",
        slug: `n6-order-a-${randomUUID().slice(0, 8)}`,
      });

      const vOrderA = readRowId(
        (
          await s.admin.query(
            "select id from cms._pages_v where parent_id = $1 and latest = true limit 1",
            [pageOrderA.id],
          )
        ).rows[0],
      );

      const tokenA = `n6-a-${randomUUID().slice(0, 8)}`;
      SESSION_SPECS.set(tokenA, readRequiredRow(SESSION_SPECS.get("pub-a")));
      SESSION_HOOKS.set(tokenA, {
        calls: 0,
        onAfterBeforeDelete: async () => {
          const verify = await s.service.readPublishDocuments(s.payload, {
            tenantId: A,
            siteId: SITE_A,
            page: { docId: pageOrderA.id, versionId: vOrderA },
            verifySourceLock: true,
          });

          expect(verify.ok).toBe(true);
          await publishRealHead({
            sessionToken: "pub-a",
            tenantId: A,
            siteId: SITE_A,
            page: {
              docId: pageOrderA.id,
              versionId: vOrderA,
              slug: readText(pageOrderA.slug),
            },
          });
        },
      });

      try {
        const bulkResA = await s.settle(
          s.payload.delete({
            collection: "pages",
            where: { id: { equals: pageOrderA.id } },
            overrideAccess: false,
            user: publisherA,
            req: await s.reqFor(
              publisherA,
              new Headers({ cookie: `sb-test-user=${tokenA}` }),
            ),
          }),
        );

        await expect(readHeadState(pageOrderA.id)).resolves.toBe("live");
        await expect(countPageRows(pageOrderA.id)).resolves.toBe(1);
        expect(bulkResA.ok).toBe(false);
        expect(bulkResA.status).toBe(409);
      } finally {
        SESSION_HOOKS.delete(tokenA);
        SESSION_SPECS.delete(tokenA);
      }

      const pageOrderB = await s.page(A, SITE_A, {
        title: "N6 Order B",
        slug: `n6-order-b-${randomUUID().slice(0, 8)}`,
      });

      const vOrderB = readRowId(
        (
          await s.admin.query(
            "select id from cms._pages_v where parent_id = $1 and latest = true limit 1",
            [pageOrderB.id],
          )
        ).rows[0],
      );

      const tokenB = `n6-b-${randomUUID().slice(0, 8)}`;
      SESSION_SPECS.set(tokenB, readRequiredRow(SESSION_SPECS.get("pub-a")));

      const callerA = createRealPgSupabaseClient(ADMIN_URL, {
        role: "authenticated",
        session: readRequiredRow(SESSION_SPECS.get("pub-a")),
      });

      const serviceClient = createRealPgSupabaseClient(ADMIN_URL, {
        role: "service_role",
      });

      let probePromise: Promise<{ ok: boolean }> | null = null;
      let openedIntentId = "";
      SESSION_HOOKS.set(tokenB, {
        calls: 0,
        onBeforeAfterDelete: async () => {
          const reqRes = await callerA.rpc("request_site_publish", {
            p_tenant_id: A,
            p_site_id: SITE_A,
            p_page_doc_id: pageOrderB.id,
            p_page_version_id: vOrderB,
            p_page_slug: readText(pageOrderB.slug),
            p_subject_kind: "standard",
            p_ministry_assignment_id: null,
            p_fund_id: null,
            p_referenced_worker_ids: [],
            p_referenced_fund_ids: [],
            p_navigation_doc_id: null,
            p_navigation_updated_at: null,
            p_reach: "listed",
            p_locale: "en",
            p_navigation_referenced_worker_ids: [],
            p_navigation_referenced_fund_ids: [],
          });

          expect(reqRes.error, JSON.stringify(reqRes.error)).toBeNull();
          openedIntentId = readText(readColumn(reqRes.data, "intent_id"));
          probePromise = s.service.readPublishDocuments(s.payload, {
            tenantId: A,
            siteId: SITE_A,
            page: { docId: pageOrderB.id, versionId: vOrderB },
            verifySourceLock: true,
          });
          await waitForBlockedShareLock(5000);
        },
      });

      try {
        const bulkResB = await s.settle(
          s.payload.delete({
            collection: "pages",
            where: { id: { equals: pageOrderB.id } },
            overrideAccess: false,
            user: publisherA,
            req: await s.reqFor(
              publisherA,
              new Headers({ cookie: `sb-test-user=${tokenB}` }),
            ),
          }),
        );

        expect(bulkResB.ok).toBe(false);
        expect(bulkResB.status).toBe(409);
        expect(probePromise).not.toBeNull();
        await expect(probePromise).resolves.toMatchObject({ ok: true });

        const fulfilRes = await serviceClient.rpc("fulfil_site_publish", {
          p_intent_id: openedIntentId,
          p_page_doc_id: pageOrderB.id,
          p_page_version_id: vOrderB,
          p_page_slug: readText(pageOrderB.slug),
          p_page_body: { title: "N6 Order B", blocks: [] },
          p_page_media_asset_ids: [],
          p_page_referenced_worker_ids: [],
          p_page_referenced_fund_ids: [],
          p_navigation_doc_id: null,
          p_navigation_updated_at: null,
          p_navigation_body: null,
          p_content_digest: sha256(`cpr-${openedIntentId}`),
          p_navigation_referenced_worker_ids: [],
          p_navigation_referenced_fund_ids: [],
        });

        expect(fulfilRes.error, JSON.stringify(fulfilRes.error)).toBeNull();
        await expect(readHeadState(pageOrderB.id)).resolves.toBe("live");
        await expect(countPageRows(pageOrderB.id)).resolves.toBe(1);
      } finally {
        SESSION_HOOKS.delete(tokenB);
        SESSION_SPECS.delete(tokenB);
      }

      const wOrderA = await callerA.rpc("withdraw_site_release", {
        p_tenant_id: A,
        p_site_id: SITE_A,
        p_doc_kind: "page",
        p_doc_id: pageOrderA.id,
        p_locale: "en",
        p_reason: "Prepare withdrawn-head republish bulk delete race",
        p_expected_release_id: await liveReleaseId(
          s.admin,
          A,
          SITE_A,
          "page",
          pageOrderA.id,
        ),
      });

      expect(wOrderA.error).toBeNull();
      await expect(readHeadState(pageOrderA.id)).resolves.toBe("withdrawn");

      const tokenW = `n6-w-${randomUUID().slice(0, 8)}`;
      SESSION_SPECS.set(tokenW, readRequiredRow(SESSION_SPECS.get("pub-a")));
      SESSION_HOOKS.set(tokenW, {
        calls: 0,
        onAfterBeforeDelete: async () => {
          await publishRealHead({
            sessionToken: "pub-a",
            tenantId: A,
            siteId: SITE_A,
            page: {
              docId: pageOrderA.id,
              versionId: vOrderA,
              slug: readText(pageOrderA.slug),
            },
          });
        },
      });

      try {
        const bulkResW = await s.settle(
          s.payload.delete({
            collection: "pages",
            where: { id: { equals: pageOrderA.id } },
            overrideAccess: false,
            user: publisherA,
            req: await s.reqFor(
              publisherA,
              new Headers({ cookie: `sb-test-user=${tokenW}` }),
            ),
          }),
        );

        expect(bulkResW.ok).toBe(false);
        expect(bulkResW.status).toBe(409);
        await expect(readHeadState(pageOrderA.id)).resolves.toBe("live");
        await expect(countPageRows(pageOrderA.id)).resolves.toBe(1);
      } finally {
        SESSION_HOOKS.delete(tokenW);
        SESSION_SPECS.delete(tokenW);
      }

      const liveOrderB = await s.admin.query(
        `select release_id from public.site_release_heads
          where tenant_id = $1 and site_id = $2 and doc_kind = 'page' and doc_id = $3 and locale = 'en' and status = 'live'`,
        [A, SITE_A, pageOrderB.id],
      );

      const wOrderB = await callerA.rpc("withdraw_site_release", {
        p_tenant_id: A,
        p_site_id: SITE_A,
        p_doc_kind: "page",
        p_doc_id: pageOrderB.id,
        p_locale: "en",
        p_reason: "Prepare withdrawn-head republish bulk delete race, order B",
        p_expected_release_id:
          readOptionalColumn(liveOrderB.rows[0], "release_id") ?? null,
      });

      expect(wOrderB.error, JSON.stringify(wOrderB.error)).toBeNull();
      await expect(readHeadState(pageOrderB.id)).resolves.toBe("withdrawn");

      const tokenWB = `n6-wb-${randomUUID().slice(0, 8)}`;
      SESSION_SPECS.set(tokenWB, readRequiredRow(SESSION_SPECS.get("pub-a")));
      let republishProbe: Promise<{ ok: boolean }> | null = null;
      let republishIntentId = "";
      SESSION_HOOKS.set(tokenWB, {
        calls: 0,
        onBeforeAfterDelete: async () => {
          const reqRes = await callerA.rpc("request_site_publish", {
            p_tenant_id: A,
            p_site_id: SITE_A,
            p_page_doc_id: pageOrderB.id,
            p_page_version_id: vOrderB,
            p_page_slug: readText(pageOrderB.slug),
            p_subject_kind: "standard",
            p_ministry_assignment_id: null,
            p_fund_id: null,
            p_referenced_worker_ids: [],
            p_referenced_fund_ids: [],
            p_navigation_doc_id: null,
            p_navigation_updated_at: null,
            p_reach: "listed",
            p_locale: "en",
            p_navigation_referenced_worker_ids: [],
            p_navigation_referenced_fund_ids: [],
          });

          expect(reqRes.error, JSON.stringify(reqRes.error)).toBeNull();
          republishIntentId = readText(readColumn(reqRes.data, "intent_id"));
          republishProbe = s.service.readPublishDocuments(s.payload, {
            tenantId: A,
            siteId: SITE_A,
            page: { docId: pageOrderB.id, versionId: vOrderB },
            verifySourceLock: true,
          });
          await waitForBlockedShareLock(5000);
        },
      });

      try {
        const bulkResWB = await s.settle(
          s.payload.delete({
            collection: "pages",
            where: { id: { equals: pageOrderB.id } },
            overrideAccess: false,
            user: publisherA,
            req: await s.reqFor(
              publisherA,
              new Headers({ cookie: `sb-test-user=${tokenWB}` }),
            ),
          }),
        );

        expect(bulkResWB.ok).toBe(false);
        expect(bulkResWB.status).toBe(409);
        expect(republishProbe).not.toBeNull();
        await expect(republishProbe).resolves.toMatchObject({ ok: true });

        const republished = await serviceClient.rpc("fulfil_site_publish", {
          p_intent_id: republishIntentId,
          p_page_doc_id: pageOrderB.id,
          p_page_version_id: vOrderB,
          p_page_slug: readText(pageOrderB.slug),
          p_page_body: { title: "N6 Order B", blocks: [] },
          p_page_media_asset_ids: [],
          p_page_referenced_worker_ids: [],
          p_page_referenced_fund_ids: [],
          p_navigation_doc_id: null,
          p_navigation_updated_at: null,
          p_navigation_body: null,
          p_content_digest: sha256(`cpr-${republishIntentId}`),
          p_navigation_referenced_worker_ids: [],
          p_navigation_referenced_fund_ids: [],
        });

        expect(republished.error, JSON.stringify(republished.error)).toBeNull();
        await expect(readHeadState(pageOrderB.id)).resolves.toBe("live");
        await expect(countPageRows(pageOrderB.id)).resolves.toBe(1);
      } finally {
        SESSION_HOOKS.delete(tokenWB);
        SESSION_SPECS.delete(tokenWB);
      }

      for (const pageId of [pageOrderA.id, pageOrderB.id]) {
        await callerA.rpc("withdraw_site_release", {
          p_tenant_id: A,
          p_site_id: SITE_A,
          p_doc_kind: "page",
          p_doc_id: pageId,
          p_locale: "en",
          p_reason: "Cleanup N6 test page",
          p_expected_release_id: await liveReleaseId(
            s.admin,
            A,
            SITE_A,
            "page",
            pageId,
          ),
        });
        await s.service.serviceDelete(s.payload, {
          collection: "pages",
          id: pageId,
        });
      }
    });
  });
});
