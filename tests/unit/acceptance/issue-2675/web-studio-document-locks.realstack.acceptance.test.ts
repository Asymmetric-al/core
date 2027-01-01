/**
 * AL-2675 real-stack acceptance (WP2b, first release, slice C; council C3
 * and round 2 CR2): document locks work inside one organization and never
 * across two.
 *
 * In Payload 4.0.0-beta.9 the `form-state` server function checks only admin
 * access, then, asked for a document's lock status, writes a row to
 * `payload-locked-documents` with `req.payload.db.create`, for any document
 * id (`@payloadcms/ui/dist/utilities/handleFormStateLocking.js`). The lock
 * collection itself grants create, read, update and delete to any signed-in
 * user (`payload/dist/locked-documents/config.js`), so a REST create does the
 * same. Run against Payload's own `form-state` handler before the C3 fix,
 * both paths wrote a lock row on the other organization's document.
 *
 * Round 2 restores locks inside the organization, because they are the only
 * protection against two editors overwriting each other: Web Studio's
 * `form-state` asks for lock status only for a document the person can read
 * in the organization they selected, and the lock collection admits no
 * create and shows, takes over or releases only that organization's locks
 * (`apps/admin/src/cms/document-locks.ts`). The first two cases are C3's
 * and stay as they were. Round 3 (CR6) adds a super administrator, whom read
 * access lets see every organization: the lock still stays in the one they
 * selected.
 *
 * Runs Payload on TENANT_GUARD_IT_ADMIN_DATABASE_URL, which in CI's `migrate`
 * job carries Payload's migrations: skips without it, except in that job,
 * where it fails. Its documents have fresh slugs and are deleted afterwards.
 */
import { z } from "zod";
import { isObjectValue } from "../../../../packages/auth/guards";
import type { ServiceWrite } from "../../../../apps/admin/src/cms/ports/fixture-port";
import type { PrincipalLinkRow } from "../../../../apps/admin/src/cms/ports/service-port";
import { readRequiredRow } from "../../../fixtures/pg-results";
import { readRow, readText } from "../issue-2681/postgres-result";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import { OVERRIDE_LOCK_WRITE_MESSAGE } from "../../../../apps/admin/src/cms/web-studio-api-route";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Doc = { id: string };

type PayloadModule =
  typeof import("../../../../apps/admin/node_modules/payload/dist/index.js");

type Editor = Pick<PrincipalLinkRow, "id"> & {
  collection: "principal-links";
  tenantId: string;
  assignmentId: string;
  staffRole: "development";
  isTenantAdmin: boolean;
};

type FormStateHandler =
  (typeof import("../../../../apps/admin/src/cms/web-studio-server-functions").webStudioServerFunctions)["form-state"];

type RouteHandler = (
  request: Request,
  args: { params: Promise<{ slug: string[] }> },
) => Promise<Response>;

const LOCKS = "payload-locked-documents";
const ORIGIN = "https://admin.example.org";

const idOf = (value: unknown) =>
  isObjectValue(value) && "id" in value ? String(value.id) : String(value);

describe.skipIf(!ADMIN_URL)(
  "AL-2675 document locks stay inside the organization (real stack; D-18: WP6 part 2b signs Web Studio in as principal-links, keys tenants by UUID and puts every menu on a Site presentation)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const stamp = randomUUID().slice(0, 8);
    let payload: Awaited<ReturnType<PayloadModule["getPayload"]>>;
    let webStudioFormState: FormStateHandler;
    let createPayloadRequest: PayloadModule["createPayloadRequest"];

    const created: [ServiceWrite["collection"], Doc][] = [];
    let user: Editor;
    let documentOfB: Doc;
    // Round 2: two editors of A, an editor of B, and a document of A.
    let editorA1: Editor;
    let editorA2: Editor;
    let editorB: Editor;
    // Round 3 (CR6): an administrator whose selected organization is A.
    let adminOfA: Editor;
    let documentOfA: Doc;
    let firstWebsite: Doc;
    let otherWebsite: Doc;
    let provider: (request: Request) => Promise<Response>;
    let rest: Record<"GET" | "POST" | "PATCH" | "DELETE", RouteHandler>;
    let createE2EAuthCookieValue: typeof import("../../../../packages/auth/e2e-auth").createE2EAuthCookieValue;
    let e2eCookieName: string;

    let webStudioTenantCookie: (selection: {
      tenantId: string;
      assignmentId: string;
    }) => Promise<{ name: string; value: string }>;

    let service: typeof import("../../../../apps/admin/src/cms/ports/service-port") &
      typeof import("../../../../apps/admin/src/cms/ports/fixture-port");

    const HOME = { label: "Home", href: "https://example.org/" };

    beforeAll(async () => {
      vi.stubEnv("PAYLOAD_DATABASE_URI", ADMIN_URL);
      vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
      vi.stubEnv("RESEND_API_KEY", undefined);
      // The REST and GraphQL cases sign a person of another organization in
      // through Payload's strategy, with a signed E2E bypass identity.
      vi.stubEnv("E2E_AUTH_BYPASS", "true");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "example-anon-key");
      vi.stubEnv(
        "PAYLOAD_SECRET",
        process.env.PAYLOAD_SECRET || "realstack-payload-secret",
      );
      await db.connect();

      const payloadModule =
        await import("../../../../apps/admin/node_modules/payload/dist/index.js");

      ({ createPayloadRequest } = payloadModule);

      // The form-state function the Payload layout dispatches.
      const { webStudioServerFunctions } =
        await import("../../../../apps/admin/src/cms/web-studio-server-functions");

      webStudioFormState = webStudioServerFunctions["form-state"];

      const { default: config } =
        await import("../../../../apps/admin/payload.config");

      // The navigation form renders no custom component, so an empty import
      // map serves; the full one pulls Payload's stylesheets into Node.
      payload = await payloadModule.getPayload({ config, importMap: {} });
      provider = (request) =>
        payloadModule.handleEndpoints({ config, request });

      service = {
        ...(await import("../../../../apps/admin/src/cms/ports/service-port")),
        ...(await import("../../../../apps/admin/src/cms/ports/fixture-port")),
      };

      const make = async (
        collection: ServiceWrite["collection"],
        data: ServiceWrite["data"],
      ) => {
        const doc = await service.serviceCreate(payload, {
          collection,
          data,
        });

        created.push([collection, doc]);

        return doc;
      };

      const tenantA = randomUUID();
      const tenantB = randomUUID();

      const presentation = async (tenantId: string) => {
        const doc = await service.createSitePresentation(payload, {
          siteId: randomUUID(),
          tenantId,
        });

        created.push(["site-presentations", doc]);

        return doc;
      };

      firstWebsite = await presentation(tenantA);
      otherWebsite = await presentation(tenantA);
      const siteB = await presentation(tenantB);
      documentOfB = await make("navigation", {
        tenant: tenantB,
        site: siteB.id,
        label: `Locks ${stamp}`,
        items: [HOME],
      });

      const signedIn = async (
        key: string,
        tenantId: string,
        isTenantAdmin = false,
      ): Promise<Editor> => {
        const row = await service.ensurePrincipalLink(payload, {
          userId: randomUUID(),
          email: `locks-${key}-${stamp}@example.org`,
        });

        created.push(["principal-links", row]);

        return {
          ...row,
          collection: "principal-links",
          tenantId,
          assignmentId: randomUUID(),
          staffRole: "development",
          isTenantAdmin,
        };
      };

      user = await signedIn("first", tenantA);

      documentOfA = await make("navigation", {
        tenant: tenantA,
        site: firstWebsite.id,
        label: `Locks A ${stamp}`,
        items: [HOME],
      });
      editorA1 = await signedIn("a1", tenantA);
      editorA2 = await signedIn("a2", tenantA);
      editorB = await signedIn("b", tenantB);
      adminOfA = await signedIn("admin", tenantA, true);

      rest =
        await import("../../../../apps/admin/app/(payload)/web-studio/api/[...slug]/route");
      const e2e = await import("../../../../packages/auth/e2e-auth");
      createE2EAuthCookieValue = e2e.createE2EAuthCookieValue;
      e2eCookieName = readText(e2e.e2eAuthCookieNamesToRead(null)[0]);
      ({ webStudioTenantCookie } =
        await import("../../../../apps/admin/src/cms/web-studio-tenant-cookie"));
    }, 120_000);

    afterAll(async () => {
      await db
        .query(
          "delete from cms.payload_locked_documents where id in (select parent_id from cms.payload_locked_documents_rels where navigation_id = any($1))",
          [[documentOfB?.id ?? randomUUID(), documentOfA?.id ?? randomUUID()]],
        )
        .catch(() => undefined);

      for (const [collection, doc] of created.reverse()) {
        await service
          ?.serviceDelete(payload, {
            collection,
            id: doc.id,
          })
          .catch(() => undefined);
      }

      await payload?.destroy().catch(() => undefined);
      await db.end();
      vi.unstubAllEnvs();
    }, 120_000);

    const locksOnDocumentOfB = async () =>
      Number(
        readRow(
          (
            await db.query(
              "select count(*) from cms.payload_locked_documents_rels where navigation_id = $1",
              [documentOfB.id],
            )
          ).rows[0],
        ).count,
      );

    it("the form-state server function writes no lock row for the other organization's document", async () => {
      const req = await createPayloadRequest({
        payload,
        req: { headers: new Headers(), user },
      });

      await webStudioFormState({
        req,
        user,
        importMap: {},
        cookies: new Map(),
        permissions: {},
        docPermissions: undefined,
        collectionSlug: "navigation",
        id: documentOfB.id,
        schemaPath: "navigation",
        operation: "update",
        formState: {},
        docPreferences: { fields: {} },
        returnLockStatus: true,
        updateLastEdited: true,
      });
      await expect(locksOnDocumentOfB()).resolves.toBe(0);
    });

    it("the lock collection refuses a create through the API, as REST and GraphQL make it", async () => {
      const req = await createPayloadRequest({
        payload,
        req: { headers: new Headers(), user },
      });

      const attempt = await payload
        .create({
          collection: "payload-locked-documents",
          data: {
            document: { relationTo: "navigation", value: documentOfB.id },
            user: { relationTo: "principal-links", value: user.id },
          },
          overrideAccess: false,
          req,
          user,
        })
        .then(() => "created")
        .catch(() => "refused");

      await expect(locksOnDocumentOfB()).resolves.toBe(0);
      expect(attempt).toBe("refused");
      // The schema keeps the collection: removing it needs a Payload migration.
      expect(payload.collections["payload-locked-documents"]).toBeDefined();
    });

    // Round 2 (CR2): Payload's own locking, inside the organization. The
    // cases run in order, as two editors of A and one of B would act.

    const locksOn = async (doc: Doc) =>
      (
        await db.query<{ id: string; user_id: string | null }>(
          "select l.id, r.principal_links_id as user_id from cms.payload_locked_documents l join cms.payload_locked_documents_rels d on d.parent_id = l.id and d.navigation_id = $1 left join cms.payload_locked_documents_rels r on r.parent_id = l.id and r.path = 'user' order by l.id",
          [doc.id],
        )
      ).rows;

    const formStateArgs = (person: Editor, doc: Doc) => ({
      user: person,
      importMap: {},
      cookies: new Map(),
      permissions: {},
      docPermissions: undefined,
      collectionSlug: "navigation",
      id: doc.id,
      schemaPath: "navigation",
      operation: "update" as const,
      formState: {},
      docPreferences: { fields: {} },
      returnLockStatus: true,
      updateLastEdited: true,
    });

    const formStateAs = async (person: Editor, doc: Doc) =>
      await webStudioFormState({
        ...formStateArgs(person, doc),
        req: await createPayloadRequest({
          payload,
          req: { headers: new Headers(), user: person },
        }),
      });

    /** The lock rows a person finds, as Payload's edit view asks for them. */
    const locksSeenBy = async (person: Editor, doc: Doc) =>
      (
        await payload.find({
          collection: LOCKS,
          depth: 0,
          overrideAccess: false,
          user: person,
          where: {
            "document.relationTo": { equals: "navigation" },
            "document.value": { equals: doc.id },
          },
        })
      ).docs;

    async function settled(attempt: Promise<unknown>) {
      try {
        await attempt;

        return "done";
      } catch (error) {
        return isObjectValue(error) && "name" in error
          ? readText(error.name ?? "refused")
          : "refused";
      }
    }

    it("an editor's form-state locks a document of their own organization", async () => {
      await formStateAs(editorA1, documentOfA);
      const rows = await locksOn(documentOfA);
      expect(rows).toHaveLength(1);
      expect(String(readRequiredRow(rows[0]).user_id)).toBe(idOf(editorA1.id));
    });

    it.each(["the person who holds the lock", "a second editor"])(
      "a check by %s writes no second lock and names no holder in its answer",
      async (who) => {
        const person = who === "a second editor" ? editorA2 : editorA1;
        const held = await locksOn(documentOfA);
        const result = await formStateAs(person, documentOfA);
        expect(result.state).toBeDefined();
        expect(result.lockedState).toBeUndefined();
        expect(held).toHaveLength(1);
        await expect(locksOn(documentOfA)).resolves.toEqual(held);
        await expect(locksSeenBy(person, documentOfA)).resolves.toHaveLength(1);
      },
    );

    it("shows a lock to the check while typing, the list and the browser, not to the editor that Payload opens", async () => {
      const { getIsLocked } =
        await import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/getIsLocked.js");

      const held = await locksOn(documentOfA);
      const { id } = documentOfA;
      const { config: collectionConfig } = payload.collections.navigation;

      const browser = async (payloadAPI: "local" | "REST" = "local") =>
        await createPayloadRequest({
          payload,
          req: {
            headers: new Headers({ cookie: "session=second-editor" }),
            payloadAPI,
            user: editorA2,
          },
        });

      await expect(
        getIsLocked({
          id,
          collectionConfig,
          isEditing: true,
          req: await browser(),
        }),
      ).resolves.toEqual({ isLocked: false });

      await webStudioFormState({
        ...formStateArgs(editorA2, documentOfA),
        req: await browser(),
      });
      await expect(locksOn(documentOfA)).resolves.toEqual(held);

      const list = await payload.find({
        collection: "navigation",
        depth: 0,
        includeLockStatus: true,
        overrideAccess: false,
        req: await browser(),
        where: { id: { equals: id } },
      });

      expect(list.docs).toMatchObject([
        { _isLocked: true, _userEditing: editorA1.id },
      ]);

      await expect(
        payload.find({
          collection: LOCKS,
          depth: 0,
          overrideAccess: false,
          req: await browser("REST"),
          where: {
            and: [
              { "document.relationTo": { equals: "navigation" } },
              { "document.value": { equals: id } },
            ],
          },
        }),
      ).resolves.toMatchObject({
        docs: [{ id: readRequiredRow(held[0]).id }],
      });
    });

    it("an editor releases only the lock they hold", async () => {
      const held = await locksOn(documentOfA);

      await expect(
        settled(
          payload.delete({
            collection: LOCKS,
            id: readRequiredRow(held[0]).id,
            overrideAccess: false,
            user: editorA2,
          }),
        ),
      ).resolves.toBe("Forbidden");
      await expect(locksOn(documentOfA)).resolves.toEqual(held);
    });

    it("shows the current website's locks only, even with the same person and organization", async () => {
      const here = { ...editorA2, siteId: firstWebsite.id };
      const elsewhere = { ...editorA2, siteId: otherWebsite.id };

      await expect(locksSeenBy(here, documentOfA)).resolves.toHaveLength(1);
      await expect(locksSeenBy(elsewhere, documentOfA)).resolves.toEqual([]);
      await expect(locksOn(documentOfA)).resolves.toHaveLength(1);
    });

    it("opens empty lists and home without a website while a menu remains locked", async () => {
      const { loadWebStudioDashboardData } =
        await import("../../../../apps/admin/src/cms-ui/web-studio/dashboard/load-dashboard-data");

      const noWebsite = { ...editorA2, siteId: null };

      const req = await createPayloadRequest({
        payload,
        req: { headers: new Headers(), user: noWebsite },
      });

      await expect(locksSeenBy(noWebsite, documentOfA)).resolves.toEqual([]);

      const home = await loadWebStudioDashboardData({
        payload,
        req,
        permissions: undefined,
      });

      expect(home.recentFailedCollections).toBe(0);
      expect(home.recent).toEqual([]);
      expect(home.pagesToCheck).toEqual({
        items: [],
        more: 0,
        unchecked: "none",
      });
      expect(home.takenDown).toEqual({ items: [], more: 0, failed: false });

      const counts = home.groups.flatMap((group) => group.collections);

      for (const collection of ["pages", "navigation", "forms"] as const) {
        const list = await payload.find({
          collection,
          req,
          overrideAccess: false,
          depth: 0,
        });

        expect(list.docs).toEqual([]);
        expect(list.totalDocs).toBe(0);
        expect(counts.find(({ slug }) => slug === collection)?.total).toBe(0);
      }

      await expect(locksOn(documentOfA)).resolves.toHaveLength(1);
    });

    it("a save against another person's live lock is refused, as Payload's REST save makes it", async () => {
      const outcome = await settled(
        payload.update({
          collection: "navigation",
          id: documentOfA.id,
          data: { label: `Overwritten ${stamp}` },
          overrideAccess: false,
          overrideLock: false,
          user: editorA2,
        }),
      );

      expect(outcome).toBe("Locked");

      const label = readRow(
        (
          await db.query("select label from cms.navigation where id = $1", [
            documentOfA.id,
          ])
        ).rows[0],
      ).label;

      expect(label).toBe(`Locks A ${stamp}`);
    });

    it("another organization neither sees, takes over nor releases the lock", async () => {
      const [lock] = await locksOn(documentOfA);
      await expect(locksSeenBy(editorB, documentOfA)).resolves.toEqual([]);
      await expect(
        settled(
          payload.update({
            collection: LOCKS,
            id: readRequiredRow(lock).id,
            data: {
              user: { relationTo: "principal-links", value: editorB.id },
            },
            overrideAccess: false,
            user: editorB,
          }),
        ),
      ).resolves.not.toBe("done");
      await expect(
        settled(
          payload.delete({
            collection: LOCKS,
            id: readRequiredRow(lock).id,
            overrideAccess: false,
            user: editorB,
          }),
        ),
      ).resolves.not.toBe("done");
      const rows = await locksOn(documentOfA);
      expect(rows).toHaveLength(1);
      expect(String(readRequiredRow(rows[0]).user_id)).toBe(idOf(editorA1.id));
    });

    it("a take-over inside the organization hands the lock to the person taking over, and never moves it to another document", async () => {
      const [lock] = await locksSeenBy(editorA2, documentOfA);
      // Payload's take-over sends the person's own user; here the body also
      // names someone else and another organization's document.
      await payload.update({
        collection: LOCKS,
        id: readRequiredRow(lock).id,
        data: {
          user: { relationTo: "principal-links", value: editorB.id },
          document: { relationTo: "navigation", value: documentOfB.id },
        },
        overrideAccess: false,
        user: editorA2,
      });
      const rows = await locksOn(documentOfA);
      expect(rows).toHaveLength(1);
      expect(String(readRequiredRow(rows[0]).user_id)).toBe(idOf(editorA2.id));
      await expect(locksOnDocumentOfB()).resolves.toBe(0);
    });

    it("leaving the document releases the lock, as Payload's edit view does on unmount", async () => {
      const [lock] = await locksSeenBy(editorA2, documentOfA);
      await payload.delete({
        collection: LOCKS,
        id: readRequiredRow(lock).id,
        overrideAccess: false,
        user: editorA2,
      });
      await expect(locksOn(documentOfA)).resolves.toEqual([]);
    });

    it("a release on leaving takes the person's own lock on that document and no one else's (FR-183)", async () => {
      const leaveAs = async (person: Editor) =>
        await payload.delete({
          collection: LOCKS,
          overrideAccess: false,
          user: person,
          where: {
            "document.relationTo": { equals: "navigation" },
            "document.value": { equals: documentOfA.id },
            "user.value": { equals: person.id },
          },
        });

      await formStateAs(editorA1, documentOfA);
      const held = await locksOn(documentOfA);
      expect(held).toHaveLength(1);

      await leaveAs(editorA2);
      await expect(locksOn(documentOfA)).resolves.toEqual(held);

      await leaveAs(editorA1);
      await expect(locksOn(documentOfA)).resolves.toEqual([]);
    });

    const editorRequests =
      (person: Editor, page: string) =>
      async (name: "call" | "left", order: number) =>
        await createPayloadRequest({
          payload,
          req: {
            headers: new Headers({
              [`x-asym-web-studio-editor-${name}`]: `${page}:${order}`,
            }),
            user: person,
          },
        });

    it("a late tab close with an or group leaves the reopened document locked", async () => {
      const page = randomUUID();
      const request = editorRequests(editorA2, page);

      const open = async (order: number) =>
        await webStudioFormState({
          ...formStateArgs(editorA2, documentOfA),
          req: await request("call", order),
        });

      const close = async (order: number) =>
        await payload.delete({
          collection: LOCKS,
          overrideAccess: false,
          req: await request("left", order),
          where: {
            "document.relationTo": { equals: "navigation" },
            "document.value": { equals: documentOfA.id },
            or: [{ "user.value": { equals: editorA2.id } }],
          },
        });

      await open(1);
      await open(3);
      const reopened = await locksOn(documentOfA);
      expect(reopened.map((row) => row.user_id)).toEqual([editorA2.id]);
      await close(2);
      await expect(locksOn(documentOfA)).resolves.toEqual(reopened);
      await close(4);
      await expect(locksOn(documentOfA)).resolves.toEqual([]);
      await payload.kv.delete(
        `left-editor:${editorA2.id}:navigation:${documentOfA.id}:${page}`,
      );
    });

    it("a check still under way when its tab is closed leaves no lock behind, and stops nobody else's (FR-183)", async () => {
      const { withOrganizationLocks } =
        await import("../../../../apps/admin/src/cms/document-locks");

      const { buildFormStateHandler } =
        await import("../../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/buildFormState.js");

      const page = randomUUID();
      const requestOf = editorRequests(editorA2, page);

      const closeTab = async (nth: number) =>
        await payload.delete({
          collection: LOCKS,
          overrideAccess: false,
          req: await requestOf("left", nth),
          where: {
            "document.relationTo": { equals: "navigation" },
            "document.value": { equals: documentOfA.id },
            "user.value": { equals: editorA2.id },
          },
        });

      const check = async (nth: number, meanwhile = async () => {}) => {
        const args = {
          ...formStateArgs(editorA2, documentOfA),
          req: await requestOf("call", nth),
        };

        await withOrganizationLocks(async (asked: typeof args) => {
          await meanwhile();

          return await buildFormStateHandler(asked);
        })(args);
      };

      await formStateAs(editorA1, documentOfA);
      const [taken] = await locksSeenBy(editorA2, documentOfA);
      await payload.update({
        collection: LOCKS,
        id: readRequiredRow(taken).id,
        data: { user: { relationTo: "principal-links", value: editorA2.id } },
        overrideAccess: false,
        user: editorA2,
      });

      const stale = `left-editor:${editorA2.id}:old-${page}`;
      const fresh = `left-editor:${editorA2.id}:active-${page}`;
      const unrelated = `other:${page}`;
      const old = { at: Date.now() - 20 * 60_000, order: 2 };
      await payload.kv.set(stale, old);
      await payload.kv.set(fresh, { at: Date.now(), order: 2 });
      await payload.kv.set(unrelated, old);

      try {
        await check(1, async () => {
          await closeTab(2);
        });
        await expect(payload.kv.has(stale)).resolves.toBe(false);
        await expect(payload.kv.has(fresh)).resolves.toBe(true);
        await expect(payload.kv.get(unrelated)).resolves.toEqual(old);
      } finally {
        await payload.kv.delete(unrelated);
        await payload.kv.delete(stale);
        await payload.kv.delete(fresh);
      }

      await expect(locksOn(documentOfA)).resolves.toEqual([]);

      await check(1);
      await expect(locksOn(documentOfA)).resolves.toEqual([]);

      await check(3, async () => {
        await closeTab(4);
        await check(5);
      });
      await closeTab(2);
      const reopened = await locksOn(documentOfA);
      expect(reopened.map((row) => row.user_id)).toEqual([editorA2.id]);
      await closeTab(6);
      await closeTab(4);
      await check(5);
      await expect(locksOn(documentOfA)).resolves.toEqual([]);

      await check(5, async () => {
        await formStateAs(editorA1, documentOfA);
      });
      const others = await locksOn(documentOfA);
      expect(others.map((row) => row.user_id)).toEqual([editorA1.id]);

      await payload.delete({
        collection: LOCKS,
        id: readRequiredRow(others[0]).id,
        overrideAccess: false,
        user: editorA1,
      });
      await db.query("delete from cms.payload_kv where key like $1", [
        `left-editor:${editorA2.id}:%`,
      ]);
    });

    // Round 3 (CR6): an administrator of A. Reads and the lock stay in the
    // organization they selected, by the tenant clause in `documentsInOrganization`.

    it("an administrator of A writes no lock on a document of B (D-18: WP6 part 2b reads only in the selected organization, so the super administrator's case is the organization administrator's)", async () => {
      try {
        await formStateAs(adminOfA, documentOfB);
        await expect(locksOnDocumentOfB()).resolves.toBe(0);
      } finally {
        // The next case starts from no lock, whatever happened here.
        await db.query(
          "delete from cms.payload_locked_documents where id in (select parent_id from cms.payload_locked_documents_rels where navigation_id = $1)",
          [documentOfB.id],
        );
      }
    });

    it("an administrator of A neither sees, takes over nor releases the lock B's editor holds (D-18: WP6 part 2b, as above)", async () => {
      await formStateAs(editorB, documentOfB);
      const held = await locksOn(documentOfB);
      expect(held).toHaveLength(1);
      expect(String(readRequiredRow(held[0]).user_id)).toBe(idOf(editorB.id));

      const seen = await locksSeenBy(adminOfA, documentOfB);

      const takeOver = await settled(
        payload.update({
          collection: LOCKS,
          id: readRequiredRow(held[0]).id,
          data: { user: { relationTo: "principal-links", value: adminOfA.id } },
          overrideAccess: false,
          user: adminOfA,
        }),
      );

      const release = await settled(
        payload.delete({
          collection: LOCKS,
          id: readRequiredRow(held[0]).id,
          overrideAccess: false,
          user: adminOfA,
        }),
      );

      const refused: unknown = expect.not.stringMatching(/^done$/);
      expect({ seen, takeOver, release }).toEqual({
        seen: [],
        takeOver: refused,
        release: refused,
      });
      await expect(locksOn(documentOfB)).resolves.toEqual(held);

      // B's editor still releases their own lock.
      await payload.delete({
        collection: LOCKS,
        id: readRequiredRow(held[0]).id,
        overrideAccess: false,
        user: editorB,
      });
      await expect(locksOnDocumentOfB()).resolves.toBe(0);
    });

    describe("through the real routes, as a person of another organization", () => {
      const person = randomUUID();
      const tenant = randomUUID();
      const assignment = randomUUID();

      /** A same-origin request from organization B's Web Studio document. */
      async function fromOtherOrganization(
        method: string,
        path: string,
        body?: unknown,
      ) {
        const identity = await createE2EAuthCookieValue({
          userId: person,
          role: "staff",
          tenantId: tenant,
          memberships: [
            {
              id: assignment,
              tenantId: tenant,
              role: "staff",
              staffRole: "development",
              isTenantAdmin: false,
            },
          ],
        });

        const selection = await webStudioTenantCookie({
          tenantId: tenant,
          assignmentId: assignment,
        });

        const init = {
          method,
          headers: {
            origin: ORIGIN,
            host: new URL(ORIGIN).host,
            cookie: `${e2eCookieName}=${identity}; ${selection.name}=${selection.value}`,
            "x-asym-tenant": tenant,
            "x-asym-assignment": assignment,
            "content-type": "application/json",
          },
        };

        return new Request(
          `${ORIGIN}${path}`,
          body === undefined ? init : { ...init, body: JSON.stringify(body) },
        );
      }

      afterAll(async () => {
        await service
          ?.serviceDelete(payload, {
            collection: "principal-links",
            id: person,
          })
          .catch(() => undefined);
      });

      it("the REST route signs the person in, in their own organization", async () => {
        const me = await rest.GET(
          await fromOtherOrganization(
            "GET",
            "/web-studio/api/principal-links/me",
          ),
          { params: Promise.resolve({ slug: ["principal-links", "me"] }) },
        );

        expect(me.status).toBe(200);
        expect(readRow(readRow(await me.json()).user).email).toBe(
          `${person}@e2e.asym.local`,
        );
      });

      it("the REST route refuses a lock on organization A's document", async () => {
        await formStateAs(editorA1, documentOfA);
        const before = await locksOn(documentOfA);
        expect(before).toHaveLength(1);

        const create = await fromOtherOrganization(
          "POST",
          "/web-studio/api/payload-locked-documents",
          {
            document: { relationTo: "navigation", value: documentOfA.id },
            user: { relationTo: "principal-links", value: editorA1.id },
          },
        );

        const createResponse = await rest.POST(create.clone(), {
          params: Promise.resolve({ slug: [LOCKS] }),
        });

        expect(createResponse.status).toBe(404);
        await expect(provider(create)).resolves.toMatchObject({ status: 403 });

        const listed = await rest.GET(
          await fromOtherOrganization(
            "GET",
            `/web-studio/api/payload-locked-documents?where[document.value][equals]=${documentOfA.id}`,
          ),
          { params: Promise.resolve({ slug: [LOCKS] }) },
        );

        expect(readRow(await listed.json()).docs).toEqual([]);

        for (const method of ["PATCH", "DELETE"] as const) {
          const response = await rest[method](
            await fromOtherOrganization(
              method,
              `/web-studio/api/payload-locked-documents/${readRequiredRow(before[0]).id}`,
              method === "PATCH"
                ? { user: { relationTo: "principal-links", value: editorB.id } }
                : undefined,
            ),
            {
              params: Promise.resolve({
                slug: [LOCKS, readRequiredRow(before[0]).id],
              }),
            },
          );

          expect(response.status, method).toBeGreaterThanOrEqual(400);
        }

        await expect(locksOn(documentOfA)).resolves.toEqual(before);
      });

      it("POST and GET to /web-studio/api/graphql through the REST catch-all answer 404 Route not found and touch no lock after WP6 part 2a retires GraphQL", async () => {
        const before = await locksOn(documentOfA);

        const postResponse = await rest.POST(
          await fromOtherOrganization("POST", "/web-studio/api/graphql", {
            query:
              "mutation ($user: PayloadLockedDocument_UserRelationshipInput!, $document: PayloadLockedDocument_DocumentRelationshipInput) { createPayloadLockedDocument(data: { user: $user, document: $document }) { id } }",
            variables: {
              user: { relationTo: "principal_links", value: editorA1.id },
              document: { relationTo: "navigation", value: documentOfA.id },
            },
          }),
          { params: Promise.resolve({ slug: ["graphql"] }) },
        );

        expect(postResponse.status).toBe(404);
        await expect(postResponse.json()).resolves.toEqual({
          message: "Route not found",
        });

        const getResponse = await rest.GET(
          await fromOtherOrganization("GET", "/web-studio/api/graphql"),
          { params: Promise.resolve({ slug: ["graphql"] }) },
        );

        expect(getResponse.status).toBe(404);
        await expect(getResponse.json()).resolves.toEqual({
          message: "Route not found",
        });
        await expect(locksOn(documentOfA)).resolves.toEqual(before);
      });

      it("a second editor's same-origin PATCH and DELETE with ?overrideLock=true or ?[overrideLock]=true on a locked document get 403 and leave the stored row and lock unchanged", async () => {
        const sharedOrg = randomUUID();
        const firstPerson = randomUUID();
        const secondPerson = randomUUID();
        const firstAssignment = randomUUID();
        const secondAssignment = randomUUID();
        const originalLabel = `Override Lock Guard ${stamp}`;

        async function asSharedEditor(
          personId: string,
          assignmentId: string,
          method: string,
          path: string,
          body?: unknown,
        ) {
          const identity = await createE2EAuthCookieValue({
            userId: personId,
            role: "staff",
            tenantId: sharedOrg,
            memberships: [
              {
                id: assignmentId,
                tenantId: sharedOrg,
                role: "staff",
                staffRole: "development",
                isTenantAdmin: false,
              },
            ],
          });

          const selection = await webStudioTenantCookie({
            tenantId: sharedOrg,
            assignmentId,
          });

          const init = {
            method,
            headers: {
              origin: ORIGIN,
              host: new URL(ORIGIN).host,
              cookie: `${e2eCookieName}=${identity}; ${selection.name}=${selection.value}`,
              "x-asym-tenant": sharedOrg,
              "x-asym-web-studio-site": sharedSite.id,
              "x-asym-assignment": assignmentId,
              "content-type": "application/json",
            },
          };

          return new Request(
            `${ORIGIN}${path}`,
            body === undefined ? init : { ...init, body: JSON.stringify(body) },
          );
        }

        let lockedDocId: string | null = null;

        const sharedSite = await service.createSitePresentation(payload, {
          siteId: randomUUID(),
          tenantId: sharedOrg,
        });

        try {
          const meOne = await rest.GET(
            await asSharedEditor(
              firstPerson,
              firstAssignment,
              "GET",
              "/web-studio/api/principal-links/me",
            ),
            { params: Promise.resolve({ slug: ["principal-links", "me"] }) },
          );

          expect(meOne.status).toBe(200);

          const userOne = z
            .looseObject({ id: z.string() })
            .parse(readRow(await meOne.json()).user);

          expect(userOne?.id).toBeTruthy();

          const meTwo = await rest.GET(
            await asSharedEditor(
              secondPerson,
              secondAssignment,
              "GET",
              "/web-studio/api/principal-links/me",
            ),
            { params: Promise.resolve({ slug: ["principal-links", "me"] }) },
          );

          expect(meTwo.status).toBe(200);

          const createdNav = await rest.POST(
            await asSharedEditor(
              firstPerson,
              firstAssignment,
              "POST",
              "/web-studio/api/navigation",
              {
                site: sharedSite.id,
                label: originalLabel,
                items: [HOME],
              },
            ),
            { params: Promise.resolve({ slug: ["navigation"] }) },
          );

          expect(createdNav.status).toBe(201);

          const lockedDoc = z
            .looseObject({ id: z.string() })
            .parse(readRow(await createdNav.json()).doc);

          lockedDocId = lockedDoc.id;

          await formStateAs(
            {
              ...userOne,
              collection: "principal-links",
              tenantId: sharedOrg,
              assignmentId: firstAssignment,
              staffRole: "development",
              isTenantAdmin: false,
            },
            lockedDoc,
          );
          const locksBefore = await locksOn(lockedDoc);
          expect(locksBefore).toHaveLength(1);

          for (const query of ["?overrideLock=true", "?[overrideLock]=true"]) {
            const patchRes = await rest.PATCH(
              await asSharedEditor(
                secondPerson,
                secondAssignment,
                "PATCH",
                `/web-studio/api/navigation/${lockedDoc.id}${query}`,
                { label: `Overridden ${stamp}` },
              ),
              {
                params: Promise.resolve({
                  slug: ["navigation", lockedDoc.id],
                }),
              },
            );

            expect(patchRes.status, `PATCH ${query}`).toBe(403);
            expect(
              patchRes.headers.get("cache-control"),
              `PATCH ${query}`,
            ).toBe("no-store");
            await expect(patchRes.json(), `PATCH ${query}`).resolves.toEqual({
              errors: [{ message: OVERRIDE_LOCK_WRITE_MESSAGE }],
            });

            const deleteRes = await rest.DELETE(
              await asSharedEditor(
                secondPerson,
                secondAssignment,
                "DELETE",
                `/web-studio/api/navigation/${lockedDoc.id}${query}`,
              ),
              {
                params: Promise.resolve({
                  slug: ["navigation", lockedDoc.id],
                }),
              },
            );

            expect(deleteRes.status, `DELETE ${query}`).toBe(403);
            expect(
              deleteRes.headers.get("cache-control"),
              `DELETE ${query}`,
            ).toBe("no-store");
            await expect(deleteRes.json(), `DELETE ${query}`).resolves.toEqual({
              errors: [{ message: OVERRIDE_LOCK_WRITE_MESSAGE }],
            });
          }

          const stored = await payload.find({
            collection: "navigation",
            where: { id: { equals: lockedDoc.id } },
            overrideAccess: true,
          });

          expect(stored.docs).toHaveLength(1);
          expect(stored.docs[0]?.label).toBe(originalLabel);
          await expect(locksOn(lockedDoc)).resolves.toEqual(locksBefore);
        } finally {
          if (lockedDocId !== null) {
            await db
              .query(
                "delete from cms.payload_locked_documents where id in (select parent_id from cms.payload_locked_documents_rels where navigation_id = $1)",
                [lockedDocId],
              )
              .catch(() => undefined);
            await payload
              .delete({
                collection: "navigation",
                id: lockedDocId,
                overrideAccess: true,
              })
              .catch(() => undefined);
          }

          for (const id of [firstPerson, secondPerson]) {
            await service
              .serviceDelete(payload, {
                collection: "principal-links",
                id,
              })
              .catch(() => undefined);
          }

          await service
            .serviceDelete(payload, {
              collection: "site-presentations",
              id: sharedSite.id,
            })
            .catch(() => undefined);
        }
      });
    });
  },
);
