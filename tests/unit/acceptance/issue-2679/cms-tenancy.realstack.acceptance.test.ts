import {
  existingPageText,
  pageVideo,
} from "../../../fixtures/existing-page-text";
import { serializePageForPublish } from "../../../../apps/admin/src/cms/publish-serializer";
import {
  sectionRule,
  unsupportedSection,
} from "../../../../apps/admin/src/cms/section-rules";
import { isCallable } from "../../../../apps/admin/lib/value-guards";
import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { randomUUID } from "node:crypto";

import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  bootCmsStack,
  internalLink,
  lexical,
  relationshipNode,
  textNode,
  uploadNode,
} from "./cms-harness";
import type { CmsStack, Doc, Person } from "./cms-harness";
import {
  readColumn,
  readOptionalColumn,
  readRequiredRow,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const pageFields = z.record(z.string(), z.json());

function readDocs(value: unknown) {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected CMS documents");
  }

  return readRows(value);
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2679 WP6 part 2b: the CMS keeps every document inside its organization (real stack, as cms_runtime)",
  { timeout: 120_000 },
  () => {
    let s: CmsStack;
    const A = randomUUID();
    const B = randomUUID();
    let siteA: Doc;
    let siteA2: Doc;
    let siteB: Doc;
    let mediaA: Doc;
    let mediaB: Doc;
    let pageA: Doc;
    let pageA2: Doc;
    let pageB: Doc;
    let navA: Doc;
    let navB: Doc;
    let editorA: Person;
    let viewerA: Person;
    let editorB: Person;

    beforeAll(async () => {
      s = await bootCmsStack();
      siteA = await s.site(A);
      siteA2 = await s.site(A);
      siteB = await s.site(B);
      mediaA = await s.media(A);
      mediaB = await s.media(B);
      pageA = await s.page(A, siteA.id);
      pageA2 = await s.page(A, siteA2.id);
      pageB = await s.page(B, siteB.id);
      navA = await s.navigation(A, siteA.id);
      navB = await s.navigation(B, siteB.id);
      editorA = { ...(await s.person(A)), selectedWebsite: siteA.id };
      viewerA = { ...(await s.person(A, null)), selectedWebsite: siteA.id };
      editorB = { ...(await s.person(B)), selectedWebsite: siteB.id };
    }, 180_000);

    afterAll(async () => {
      await s?.cleanup();
    }, 120_000);

    const asA = <T extends object>(extra: T) => ({
      overrideAccess: false,
      user: editorA,
      ...extra,
    });

    const versionsOf = async (id: string) =>
      Number(
        readColumn(
          (
            await s.admin.query(
              "select count(*) from cms._pages_v where parent_id = $1",
              [id],
            )
          ).rows[0],
          "count",
        ),
      );

    const row = async (table: string, id: string) =>
      readRows(
        (await s.admin.query(`select * from cms.${table} where id = $1`, [id]))
          .rows,
      )[0];

    describe("test 1: isolation and write limits", () => {
      const others = () =>
        [
          ["site-presentations", siteB],
          ["pages", pageB],
          ["navigation", navB],
          ["media", mediaB],
        ] as const;

      it("staff of A cannot read or list B's presentation, page, navigation or media (actor port and Local API)", async () => {
        for (const [collection, doc] of others()) {
          const read = await s.settle(
            s.payload.findByID(asA({ collection, id: doc.id, draft: true })),
          );

          expect(read.ok, collection).toBe(false);

          const listed = await s.payload.find(
            asA({ collection, draft: true, limit: 0, pagination: false }),
          );

          expect(
            listed.docs.every((item) => item.tenant === A),
            collection,
          ).toBe(true);
          expect(listed.docs.map((item) => item.id)).not.toContain(doc.id);

          const viaPort = await s.actor.actorFind(await s.reqFor(editorA), {
            collection,
            where: { id: { equals: doc.id } },
          });

          expect(viaPort, collection).toEqual([]);
        }
      });

      it("staff of A cannot update or delete B's page, navigation or media, and B's rows do not change", async () => {
        for (const [collection, doc] of others()) {
          const before = await row(collection.replace("-", "_"), doc.id);

          const updated = await s.settle(
            s.payload.update(
              asA({
                collection,
                id: doc.id,
                data: { title: "x", label: "x", alt: "x" },
              }),
            ),
          );

          expect(updated.ok, collection).toBe(false);

          const deleted = await s.settle(
            s.payload.delete(asA({ collection, id: doc.id })),
          );

          expect(deleted.ok, collection).toBe(false);
          await expect(
            row(collection.replace("-", "_"), doc.id),
          ).resolves.toEqual(before);
        }
      });

      it("staff of A cannot list or read B's page versions, nor restore one, over the Local API and REST", async () => {
        const versionsB = await s.service.serviceFind(s.payload, {
          collection: "pages",
          where: {},
        });

        expect(versionsB.length).toBeGreaterThan(0);

        const bVersion = readRowId(
          (
            await s.admin.query(
              "select id from cms._pages_v where parent_id = $1 limit 1",
              [pageB.id],
            )
          ).rows[0],
        );

        const listed = await s.payload.findVersions(
          asA({ collection: "pages", limit: 0, pagination: false }),
        );

        expect(listed.docs.map((doc) => doc.id)).not.toContain(bVersion);
        expect(
          (
            await s.settle(
              s.payload.findVersionByID(
                asA({ collection: "pages", id: bVersion }),
              ),
            )
          ).ok,
        ).toBe(false);
        expect(
          (
            await s.settle(
              s.payload.restoreVersion(
                asA({ collection: "pages", id: bVersion }),
              ),
            )
          ).ok,
        ).toBe(false);

        const restList = await s.restAs(
          editorA,
          "GET",
          "/web-studio/api/pages/versions?limit=0&depth=0",
        );

        expect(restList.status).toBe(404);
        expect(restList.json).toEqual({ message: "Route not found" });
        expect(JSON.stringify(restList.json)).not.toContain(bVersion);

        const restRestore = await s.restAs(
          editorA,
          "POST",
          `/web-studio/api/pages/versions/${bVersion}`,
          {},
        );

        expect(restRestore.status).toBeGreaterThanOrEqual(400);
        expect((await row("pages", pageB.id))?.tenant).toBe(B);
      });

      it("no actor creates, updates or deletes a Site presentation, nor creates or deletes media", async () => {
        const req = asA({});
        expect(
          (
            await s.settle(
              s.payload.create({
                ...req,
                collection: "site-presentations",
                data: { tenant: A },
              }),
            )
          ).ok,
        ).toBe(false);
        expect(
          (
            await s.settle(
              s.payload.update({
                ...req,
                collection: "site-presentations",
                id: siteA.id,
                data: { tenant: A },
              }),
            )
          ).ok,
        ).toBe(false);
        expect(
          (
            await s.settle(
              s.payload.delete({
                ...req,
                collection: "site-presentations",
                id: siteA.id,
              }),
            )
          ).ok,
        ).toBe(false);
        expect(
          (
            await s.settle(
              s.payload.create({
                ...req,
                collection: "media",
                data: { tenant: A, alt: "New" },
              }),
            )
          ).ok,
        ).toBe(false);
        expect(
          (
            await s.settle(
              s.payload.delete({ ...req, collection: "media", id: mediaA.id }),
            )
          ).ok,
        ).toBe(false);
        await expect(
          row("site_presentations", siteA.id),
        ).resolves.toBeDefined();
        await expect(row("media", mediaA.id)).resolves.toBeDefined();
      });

      it("staff of A update A's media alt, credit and folder", async () => {
        const updated = await s.payload.update(
          asA({
            collection: "media",
            id: mediaA.id,
            data: {
              alt: "Edited alt",
              credit: "Edited credit",
              folder: "Edited",
            },
          }),
        );

        expect(updated).toMatchObject({
          alt: "Edited alt",
          credit: "Edited credit",
          folder: "Edited",
          tenant: A,
        });
      });

      it("a person reads only their own principal-links row and writes none", async () => {
        const own = await s.payload.findByID(
          asA({ collection: "principal-links", id: editorA.id }),
        );

        expect(own.id).toBe(editorA.id);
        expect(
          (
            await s.settle(
              s.payload.findByID(
                asA({ collection: "principal-links", id: editorB.id }),
              ),
            )
          ).ok,
        ).toBe(false);

        for (const attempt of [
          () =>
            s.payload.create(
              asA({
                collection: "principal-links",
                data: { id: randomUUID() },
              }),
            ),
          () =>
            s.payload.update(
              asA({
                collection: "principal-links",
                id: editorA.id,
                data: { email: "x@y.z" },
              }),
            ),
          () =>
            s.payload.delete(
              asA({ collection: "principal-links", id: editorA.id }),
            ),
        ]) {
          expect((await s.settle(attempt())).ok).toBe(false);
        }
      });

      it("an actor without web_studio.edit is refused on all four collections", async () => {
        for (const collection of [
          "site-presentations",
          "pages",
          "navigation",
          "media",
        ]) {
          const listed = await s.settle(
            s.payload.find({
              collection,
              overrideAccess: false,
              user: viewerA,
            }),
          );

          expect(listed.ok, collection).toBe(false);
        }

        expect(
          (
            await s.settle(
              s.payload.create({
                collection: "pages",
                overrideAccess: false,
                user: viewerA,
                data: {
                  site: siteA.id,
                  title: "No",
                  slug: `no-${randomUUID()}`,
                },
                draft: true,
              }),
            )
          ).ok,
        ).toBe(false);
      });

      it("filterOptions and the Site picker list only A's Sites", async () => {
        const sites = await s.restAs(
          editorA,
          "GET",
          "/web-studio/api/site-presentations?limit=100&depth=0",
        );

        expect(sites.status).toBe(200);
        const ids = readDocs(sites.json?.docs).map(readRowId);
        expect(ids).toEqual(expect.arrayContaining([siteA.id, siteA2.id]));
        expect(ids).not.toContain(siteB.id);

        const named = await s.restAs(
          editorA,
          "GET",
          `/web-studio/api/site-presentations?limit=100&depth=0&where[id][equals]=${siteB.id}`,
        );

        expect(named.status).toBe(200);
        expect(readDocs(named.json?.docs)).toEqual([]);

        const { sameTenantOptions, sameSitePageOptions } =
          await import("../../../../apps/admin/src/cms/collections/page-builders");

        const req = await s.reqFor(editorA);

        if (
          !isCallable(sameTenantOptions) ||
          !isCallable(sameSitePageOptions)
        ) {
          throw new TypeError("Expected Payload filter callbacks");
        }

        const filter = {
          blockData: undefined,
          id: pageA.id,
          req,
          siblingData: {},
          user: req.user,
        };

        expect(
          sameTenantOptions({
            ...filter,
            relationTo: "site-presentations",
            data: { tenant: A },
          }),
        ).toEqual({ tenant: { equals: A } });
        expect(
          sameSitePageOptions({
            ...filter,
            relationTo: "pages",
            data: { tenant: A, site: siteA.id },
          }),
        ).toEqual({
          and: [{ tenant: { equals: A } }, { site: { equals: siteA.id } }],
        });
      });
    });

    describe("note 7: the tenant on create and update, on all four collections", () => {
      it("an actor's create with another organization's tenant is refused, not stripped (pages, navigation)", async () => {
        for (const [collection, data] of [
          ["pages", { site: siteA.id, title: "T", slug: `t-${randomUUID()}` }],
          [
            "navigation",
            {
              site: siteA.id,
              label: "N",
              items: [{ label: "x", href: "https://x.test" }],
            },
          ],
        ] as const) {
          const outcome = await s.settle(
            s.actor.actorCreate(await s.reqFor(editorA), {
              collection,
              data: { ...data, tenant: B },
              draft: collection === "pages",
            }),
          );

          assert.isFalse(outcome.ok, collection);
          expect(outcome.paths).toContain("tenant");
        }
      });

      it.each([
        ["null", null],
        ["blank", ""],
        ["another organization", "BOTHER"],
      ])(
        "an update that sends a %s tenant is refused on every collection; one that sends none is kept",
        async (_label, value) => {
          const tenantValue = value === "BOTHER" ? B : value;

          const targets: [string, Doc, JsonBodyObject, boolean][] = [
            ["pages", pageA, { title: "Kept" }, true],
            ["navigation", navA, { label: "Kept" }, true],
            ["media", mediaA, { alt: "Kept" }, true],
            ["site-presentations", siteA, {}, false],
          ];

          for (const [collection, doc, data, actorWrites] of targets) {
            const refused = actorWrites
              ? await s.settle(
                  s.payload.update(
                    asA({
                      collection,
                      id: doc.id,
                      data: { ...data, tenant: tenantValue },
                      draft: collection === "pages",
                    }),
                  ),
                )
              : await s.settle(
                  s.service.serviceUpdate(s.payload, {
                    collection,
                    id: doc.id,
                    data: { tenant: tenantValue },
                  }),
                );

            assert.isFalse(refused.ok, collection);
            expect(refused.paths, collection).toContain("tenant");

            expect(
              (await row(collection.replace("-", "_"), doc.id))?.tenant,
            ).toBe(A);

            const kept = actorWrites
              ? await s.settle(
                  s.payload.update(
                    asA({
                      collection,
                      id: doc.id,
                      data,
                      draft: collection === "pages",
                    }),
                  ),
                )
              : await s.settle(
                  s.service.serviceUpdate(s.payload, {
                    collection,
                    id: doc.id,
                    data: {},
                  }),
                );

            expect(kept.ok, collection).toBe(true);
          }
        },
      );
    });

    describe("test 2: supplied IDs", () => {
      it("REST and the actor port replace a supplied id on create, for pages and navigation", async () => {
        const supplied = randomUUID();

        const rest = await s.restAs(
          editorA,
          "POST",
          "/web-studio/api/pages?draft=true",
          {
            id: supplied,
            site: siteA.id,
            title: "Supplied",
            slug: `supplied-${randomUUID().slice(0, 8)}`,
          },
        );

        expect(rest.status).toBe(201);
        const restId = readRowId(rest.json?.doc);
        s.created.push(["pages", restId]);
        expect(restId).not.toBe(supplied);

        const viaPort = await s.actor.actorCreate(await s.reqFor(editorA), {
          collection: "navigation",
          data: {
            id: supplied,
            site: (await s.site(A)).id,
            label: "Supplied",
            items: [{ label: "x", href: "https://x.test" }],
          },
        });

        s.created.push(["navigation", viaPort.id]);
        expect(viaPort.id).not.toBe(supplied);
        await expect(row("pages", supplied)).resolves.toBeUndefined();
      });

      it("the service port keeps a supplied id for presentations, media and principal-links, never for pages or navigation", async () => {
        const presentation = await s.site(A);
        const record = await s.media(A);
        await expect(
          row("site_presentations", presentation.id),
        ).resolves.toBeDefined();
        await expect(row("media", record.id)).resolves.toBeDefined();
        const login = randomUUID();

        const link = await s.service.ensurePrincipalLink(s.payload, {
          userId: login,
          email: null,
        });

        expect(link.id).toBe(login);
        const supplied = randomUUID();

        const servicePage = await s.service.serviceCreate(s.payload, {
          collection: "pages",
          data: {
            id: supplied,
            tenant: A,
            site: siteA.id,
            title: "Service",
            slug: `service-${randomUUID().slice(0, 8)}`,
          },
          draft: true,
        });

        s.created.push(["pages", servicePage.id]);
        expect(servicePage.id).not.toBe(supplied);

        const serviceNav = await s.service.serviceCreate(s.payload, {
          collection: "navigation",
          data: {
            id: supplied,
            tenant: A,
            site: (await s.site(A)).id,
            label: "Service",
            items: [{ label: "x", href: "https://x.test" }],
          },
        });

        s.created.push(["navigation", serviceNav.id]);
        expect(serviceNav.id).not.toBe(supplied);
      });

      it("an update cannot change a document's id", async () => {
        const other = randomUUID();

        const updated = await s.restAs(
          editorA,
          "PATCH",
          `/web-studio/api/navigation/${navA.id}`,
          { id: other, label: "Same id" },
        );

        expect(updated.status).toBe(200);
        await expect(row("navigation", navA.id)).resolves.toBeDefined();
        await expect(row("navigation", other)).resolves.toBeUndefined();
      });
    });

    describe("test 3: constraints are the backstop, and the hook refuses first", () => {
      it("each named constraint is in the catalog with its definition", async () => {
        const { TENANT_CONSTRAINTS } =
          await import("../../../../apps/admin/src/cms/tenancy/constraints");

        const constraints = (
          await s.admin.query<{
            table: string;
            name: string;
            definition: string;
          }>(
            "select c.relname as table, con.conname as name, pg_get_constraintdef(con.oid) as definition from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'cms'",
          )
        ).rows;

        const indexes = (
          await s.admin.query<{
            table: string;
            name: string;
            definition: string;
          }>(
            "select tablename as table, indexname as name, indexdef as definition from pg_indexes where schemaname = 'cms'",
          )
        ).rows;

        for (const expected of TENANT_CONSTRAINTS) {
          const source =
            expected.kind === "unique index" ? indexes : constraints;

          const found = source.find((item) => item.name === expected.name);
          expect(found, expected.name).toBeDefined();
          expect(found?.table, expected.name).toBe(expected.table);
          expect(found?.definition, expected.name).toBe(expected.definition);
        }
      });

      it.each([
        [
          "a cross-tenant Site on pages",
          "insert into cms.pages (tenant, site_id, title, slug) values ($1, $2, 'x', $3)",
          () => [A, siteB.id, randomUUID()],
          "23503",
        ],
        [
          "a NULL tenant on pages",
          "insert into cms.pages (tenant, site_id, title, slug) values (null, $1, 'x', $2)",
          () => [siteA.id, randomUUID()],
          "23514",
        ],
        [
          "a NULL Site on pages",
          "insert into cms.pages (tenant, site_id, title, slug) values ($1, null, 'x', $2)",
          () => [A, randomUUID()],
          "23514",
        ],
        [
          "a cross-tenant Site on _pages_v",
          "insert into cms._pages_v (version_tenant, version_site_id) values ($1, $2)",
          () => [A, siteB.id],
          "23503",
        ],
        [
          "a NULL tenant on _pages_v",
          "insert into cms._pages_v (version_tenant, version_site_id) values (null, $1)",
          () => [siteA.id],
          "23514",
        ],
        [
          "a NULL Site on _pages_v",
          "insert into cms._pages_v (version_tenant, version_site_id) values ($1, null)",
          () => [A],
          "23514",
        ],
        [
          "an upper-case tenant on media",
          "insert into cms.media (tenant, alt) values ($1, 'x')",
          () => [A.toUpperCase()],
          "23514",
        ],
      ])(
        "as owner, %s fails in the database",
        async (_label, sql, params, code) => {
          await s.owner.query("begin");

          try {
            const outcome = await s.owner
              .query(sql, params())
              .then(() => "inserted")
              .catch((error: unknown) =>
                isRecord(error) ? error.code : undefined,
              );

            expect(outcome).toBe(code);
          } finally {
            await s.owner.query("rollback");
          }
        },
      );

      it("the hook refuses a cross-tenant Site first, with a field path, on create and on a later draft", async () => {
        const created = await s.settle(
          s.actor.actorCreate(await s.reqFor(editorA), {
            collection: "pages",
            data: { site: siteB.id, title: "x", slug: `x-${randomUUID()}` },
            draft: true,
          }),
        );

        assert.isFalse(created.ok);
        expect(created.name).toBe("ValidationError");
        expect(created.paths).toContain("site");

        const before = await versionsOf(pageA.id);

        const drafted = await s.settle(
          s.payload.update(
            asA({
              collection: "pages",
              id: pageA.id,
              data: { site: siteB.id },
              draft: true,
            }),
          ),
        );

        assert.isFalse(drafted.ok);
        expect(drafted.paths).toContain("site");

        await expect(versionsOf(pageA.id)).resolves.toBe(before);
      });
    });

    describe("test 4, note 2 and note 12: references in drafts, rich text and pasted blocks", () => {
      type ReferenceNode = ReturnType<
        typeof relationshipNode | typeof internalLink | typeof uploadNode
      >;

      type Case = [string, () => ReferenceNode, boolean];

      const cases = (): Case[] => [
        [
          "a new relationship to own media without a website answer",
          () => relationshipNode("media", mediaA.id),
          false,
        ],
        [
          "a relationship to another organization's media",
          () => relationshipNode("media", mediaB.id),
          false,
        ],
        [
          "a relationship to own navigation",
          () => relationshipNode("navigation", navA.id),
          false,
        ],
        [
          "a relationship to a principal-links row",
          () => relationshipNode("principal-links", editorA.id),
          false,
        ],
        [
          "a relationship to own pages",
          () => relationshipNode("pages", pageA.id),
          false,
        ],
        [
          "an internal link to own page on the same Site",
          () => internalLink("pages", pageA.id),
          true,
        ],
        [
          "an internal link to own page on another Site",
          () => internalLink("pages", pageA2.id),
          false,
        ],
        [
          "an internal link to another organization's page",
          () => internalLink("pages", pageB.id),
          false,
        ],
        [
          "an internal link to media",
          () => internalLink("media", mediaA.id),
          false,
        ],
        ["an upload node", () => uploadNode("media", mediaA.id), false],
        [
          "a target that does not exist",
          () => relationshipNode("media", randomUUID()),
          false,
        ],
      ];

      const placements = [
        [
          "content",
          (node: unknown) => ({ content: lexical([textNode("a"), node]) }),
        ],
        [
          "a rich-text block's body",
          (node: unknown) => ({
            layout: [
              {
                blockType: "rich-text",
                heading: "h",
                body: lexical([textNode("a"), node]),
              },
            ],
          }),
        ],
      ] as const;

      const saves = [
        ["a draft save", { draft: true }],
        ["an autosave", { draft: true, autosave: true }],
      ] as const;

      describe.each(placements)("%s", (placement, build) => {
        describe.each(saves)("%s", (saveLabel, saveArgs) => {
          it.each(
            cases().map(([label], index): [string, number] => [label, index]),
          )(`${placement}, ${saveLabel}: %s`, async (_label, index) => {
            const entry = cases()[index];

            if (!entry) {
              throw new Error(`Missing CMS case ${index}`);
            }

            const [, node, allowed] = entry;
            const before = await versionsOf(pageA.id);

            const outcome = await s.settle(
              s.payload.update(
                asA({
                  collection: "pages",
                  id: pageA.id,
                  data: build(node()),
                  ...saveArgs,
                }),
              ),
            );

            expect(outcome).toMatchObject(
              allowed ? { ok: true } : { ok: false, status: 400 },
            );

            if (allowed) {
              return;
            }

            await expect(versionsOf(pageA.id)).resolves.toBe(before);
          });
        });
      });

      async function historicalLayout(id: string, layout: JsonBodyObject[]) {
        const versions = await s.payload.findVersions(
          asA({
            collection: "pages",
            where: { parent: { equals: id } },
            depth: 0,
            limit: 1,
          }),
        );

        const version = readRowId(versions.docs[0]);

        await s.payload.db.updateVersion({
          collection: "pages",
          id: version,
          versionData: { version: { tenant: A, site: siteA.id, layout } },
        });

        return version;
      }

      it("enforces the FAQ limit on create even when Payload passes the source to the section rule", async () => {
        const doc = {
          layout: [
            {
              blockType: "faq",
              id: "source",
              items: Array.from({ length: 31 }, () => ({
                question: "Where?",
                answer: "Here.",
              })),
            },
          ],
        };

        const input = {
          req: await s.reqFor(editorA),
          data: doc,
          merged: doc,
          originalDoc: doc,
          tenant: A,
          asActor: true,
        };

        const update = await sectionRule({ ...input, operation: "update" });
        const create = await sectionRule({ ...input, operation: "create" });
        expect(update).toEqual([]);
        expect(create).toEqual([
          { path: "layout.0.items", message: "Use up to 30 items in FAQ." },
        ]);
      });

      const duplicatePage = (id: string, slug: string) =>
        s.payload.create(
          asA({
            collection: "pages",
            draft: true,
            duplicateFromID: id,
            depth: 0,
            data: {
              site: siteA.id,
              slug,
              title: slug,
              family: "standard",
            },
          }),
        );

      it("refuses a real duplicate that keeps an oversized original FAQ", async () => {
        const doc = await s.page(A, siteA.id);

        const layout = [
          {
            blockType: "faq",
            id: "aaaaaaaaaaaaaaaaaaaaaaaa",
            items: Array.from({ length: 31 }, () => ({
              question: "Where?",
              answer: "Here.",
            })),
          },
        ];

        await historicalLayout(doc.id, layout);

        const source = await s.payload.findByID(
          asA({ collection: "pages", id: doc.id, draft: true, depth: 0 }),
        );

        expect(source.layout).toMatchObject(layout);

        await expect(duplicatePage(doc.id, "faq-copy")).rejects.toMatchObject({
          data: {
            errors: [
              { path: "layout.0.items", message: "Use up to 30 items in FAQ." },
            ],
          },
        });
      });

      it.each(["save", "restore"])(
        "names the unknown section and how to repair it on %s",
        async (operation) => {
          const doc = await s.page(A, siteA.id);
          const layout = [{ blockType: "carousel" }];

          const refusal = {
            data: {
              errors: [
                { path: "layout.0", message: unsupportedSection("carousel") },
              ],
            },
          };

          const write =
            operation === "save"
              ? s.actor.actorUpdate(await s.reqFor(editorA), {
                  collection: "pages",
                  id: doc.id,
                  draft: true,
                  data: { layout },
                })
              : s.payload.restoreVersion(
                  asA({
                    collection: "pages",
                    id: await historicalLayout(doc.id, layout),
                  }),
                );

          await expect(write).rejects.toMatchObject(refusal);
        },
      );

      it("saves and restores the existing editor features but refuses to copy unconfirmed media into another draft", async () => {
        const content = existingPageText(mediaA.id);
        const { id } = await s.page(A, siteA.id, { content });

        const page = { collection: "pages", id, draft: true } as const;

        const save = async (value: JsonBodyObject | null) =>
          await s.actor.actorUpdate(await s.reqFor(editorA), {
            ...page,
            data: { content: value },
          });

        await save(content);

        const versions = await s.payload.findVersions(
          asA({ ...page, where: { parent: { equals: id } }, limit: 1 }),
        );

        await save(
          pageFields.parse(lexical([relationshipNode("media", mediaA.id)])),
        );

        const restored = await s.payload.restoreVersion(
          asA({ ...page, depth: 0, id: readRowId(versions.docs[0]) }),
        );

        expect(restored).toMatchObject({ content });
        await expect(duplicatePage(id, "library-copy")).rejects.toMatchObject({
          status: 400,
        });

        const published = await s.service.serviceUpdate(s.payload, {
          collection: "pages",
          id,
          data: { _status: "published" },
        });

        expect(published).toMatchObject({ _status: "published", content });

        const release = serializePageForPublish(
          { ...published, legacyContentFallback: true },
          {
            mediaAltById: new Map([[mediaA.id, "Library"]]),
            sitePagePaths: new Map(),
          },
        );

        expect(release.body.content).toMatchObject({
          root: {
            children: [
              {
                type: "heading",
                tag: "h1",
                format: "center",
                children: [{ text: "Library news", format: 8 }],
              },
              { type: "upload", mediaId: mediaA.id, alt: "Library" },
              { type: "horizontalrule" },
              {
                type: "list",
                listType: "check",
                children: [{ checked: true }],
              },
              {
                type: "paragraph",
                children: [
                  {
                    type: "link",
                    fields: { url: "https://library.example.org" },
                  },
                  { text: " welcomes readers." },
                ],
              },
            ],
          },
        });
      });

      it("keeps a typed video in the draft and rejects extra fields without creating a version", async () => {
        const doc = await s.page(A, siteA.id);

        const video = {
          ...pageVideo("Our library", "vimeo"),
          hash: "aabbcc1234",
          disposition: "equivalent",
        };

        const update = async (node: JsonBodyObject) =>
          await s.actor.actorUpdate(await s.reqFor(editorA), {
            collection: "pages",
            id: doc.id,
            draft: true,
            data: {
              content: { root: { ...lexical([]).root, children: [node] } },
            },
          });

        const saved = await update(video);
        expect(saved).toMatchObject({
          content: { root: { children: [video] } },
        });
        const before = await versionsOf(doc.id);

        for (const bad of [
          { html: "<iframe>" },
          { url: "https://example.org" },
          { start: -1 },
          { disposition: "unknown" },
          { provider: "other" },
          { children: [] },
        ]) {
          await expect(
            s.settle(update({ ...video, ...bad })),
          ).resolves.toMatchObject({
            ok: false,
            status: 400,
          });
        }

        const earlier = await s.admin.query(
          "update cms._pages_v set version_content = $1 where parent_id = $2 and latest is not true returning id",
          [
            {
              root: {
                ...lexical([]).root,
                children: [{ ...video, embed: "<iframe>" }],
              },
            },
            doc.id,
          ],
        );

        await expect(
          s.settle(
            s.payload.restoreVersion(
              asA({
                collection: "pages",
                draft: true,
                id: readRowId(earlier.rows[0]),
              }),
            ),
          ),
        ).resolves.toMatchObject({ ok: false, status: 400 });

        await expect(versionsOf(doc.id)).resolves.toBe(before);
      });

      it("explains how to keep Body text when a duplicate contains two videos in the same text", async () => {
        const doc = await s.page(A, siteA.id);

        const video = pageVideo("Our library");

        await historicalLayout(doc.id, [
          {
            blockType: "rich-text",
            id: "aaaaaaaaaaaaaaaaaaaaaaaa",
            body: { root: { ...lexical([]).root, children: [video, video] } },
          },
        ]);

        await expect(duplicatePage(doc.id, "video-copy")).rejects.toMatchObject(
          {
            data: {
              errors: [
                {
                  path: "layout.0.body",
                  message:
                    "Use one video here. For more videos, put one in each Rich Text section and copy any Body text into those sections before publishing.",
                },
              ],
            },
          },
        );
      });

      it("saves cards in page versions and refuses unsafe links or longer lists without writing a version", async () => {
        const doc = await s.page(A, siteA.id);

        const update = async (layout: JsonBodyObject[]) =>
          await s.actor.actorUpdate(await s.reqFor(editorA), {
            collection: "pages",
            id: doc.id,
            draft: true,
            data: { layout },
          });

        const card = {
          title: "Reading",
          text: "Help at the library",
          buttonLabel: "More",
          buttonHref: "/about",
        };

        const saved = await update([{ blockType: "cards", items: [card] }]);
        expect(saved).toMatchObject({
          layout: [{ blockType: "cards", items: [card] }],
        });
        const before = await versionsOf(doc.id);

        for (const section of [
          {
            blockType: "cards",
            items: [{ ...card, buttonHref: "data:text/html,unsafe" }],
          },
          {
            blockType: "impact-stats",
            items: Array.from({ length: 9 }, () => ({
              label: "Books",
              value: "10",
            })),
          },
          {
            blockType: "faq",
            items: [{ question: "Why?", answer: "a".repeat(2001) }],
          },
        ]) {
          const outcome = await s.settle(update([section]));
          expect(outcome).toMatchObject({ ok: false, status: 400 });
        }

        await expect(versionsOf(doc.id)).resolves.toBe(before);
      });

      it("a relationship node to own media is kept as written when editing existing draft text", async () => {
        const content = pageFields.parse(
          lexical([relationshipNode("media", mediaA.id)]),
        );

        const prior = await s.page(A, siteA.id, { content });

        const saved = await s.payload.update(
          asA({
            collection: "pages",
            id: prior.id,
            draft: true,
            data: { title: "Library", content },
          }),
        );

        const children = readColumn(saved.content, "root", "children");

        if (!Array.isArray(children)) {
          throw new TypeError("Missing root children");
        }

        const nested = readColumn(children[0], "children");

        if (!Array.isArray(nested)) {
          throw new TypeError("Missing relationship children");
        }

        const node = readRow(nested[0]);

        expect(node.relationTo).toBe("media");
        expect(isRecord(node.value) ? node.value.id : node.value).toBe(
          mediaA.id,
        );
      });

      it.each([
        [
          "another organization's media in a media-feature block",
          () => ({ blockType: "media-feature", media: mediaB.id }),
        ],
        [
          "another organization's media in a hero block",
          () => ({
            blockType: "hero",
            headline: "h",
            backgroundImage: mediaB.id,
          }),
        ],
        [
          "another organization's page in a pasted rich-text block",
          () => ({
            blockType: "rich-text",
            body: lexical([internalLink("pages", pageB.id)]),
          }),
        ],
      ])(
        "a pasted block with %s is refused over REST and nothing is written",
        async (_label, block) => {
          const before = await versionsOf(pageA.id);

          const response = await s.restAs(
            editorA,
            "PATCH",
            `/web-studio/api/pages/${pageA.id}?draft=true&autosave=true`,
            { layout: [block()] },
          );

          expect(response.status).toBe(400);
          await expect(versionsOf(pageA.id)).resolves.toBe(before);
        },
      );

      it("a bad reference is refused in a draft as in a published save, and an invalid UUID never reaches Postgres", async () => {
        const outcome = await s.settle(
          s.payload.update(
            asA({
              collection: "pages",
              id: pageA.id,
              draft: true,
              data: {
                layout: [{ blockType: "media-feature", media: "not-a-uuid" }],
              },
            }),
          ),
        );

        assert.isFalse(outcome.ok);
        expect(outcome.status).toBe(400);
      });
    });

    describe("test 5: status", () => {
      it("REST POST without ?draft=true carrying _status published is refused and writes nothing", async () => {
        const slug = `published-${randomUUID().slice(0, 8)}`;

        const response = await s.restAs(
          editorA,
          "POST",
          "/web-studio/api/pages",
          {
            site: siteA.id,
            title: "Published",
            slug,
            _status: "published",
          },
        );

        expect(response.status).toBe(400);
        expect(
          readText(
            readColumn(
              (
                await s.admin.query(
                  "select count(*) from cms.pages where slug = $1",
                  [slug],
                )
              ).rows[0],
              "count",
            ),
          ),
        ).toBe("0");
      });

      it("REST PATCH with _status published is refused and the row stays draft", async () => {
        const response = await s.restAs(
          editorA,
          "PATCH",
          `/web-studio/api/pages/${pageA.id}`,
          { _status: "published" },
        );

        expect(response.status).toBe(400);
        expect((await row("pages", pageA.id))?._status).toBe("draft");
      });

      it("guard: POST ?draft=true with _status published saves a draft (Payload coerces it)", async () => {
        const response = await s.restAs(
          editorA,
          "POST",
          "/web-studio/api/pages?draft=true",
          {
            site: siteA.id,
            title: "Coerced",
            slug: `coerced-${randomUUID().slice(0, 8)}`,
            _status: "published",
          },
        );

        expect(response.status).toBe(201);
        const docId = readRowId(response.json?.doc);
        s.created.push(["pages", docId]);
        expect((await row("pages", docId))?._status).toBe("draft");
      });
    });

    describe("test 7: navigation items", () => {
      const save = async (item: JsonBodyObject, site = siteA.id) =>
        await s.settle(
          s.actor.actorCreate(await s.reqFor(editorA), {
            collection: "navigation",
            data: {
              site,
              purpose: "footer",
              label: "Nav",
              items: [{ label: "x", ...item }],
            },
          }),
        );

      it.each(["https://x.test/a", "HTTPS://x.test"])(
        "keeps %s",
        async (href) => {
          const outcome = await save({ href }, (await s.site(A)).id);
          expect(outcome.ok).toBe(true);

          if (outcome.ok) {
            s.created.push(["navigation", readRowId(outcome.value)]);
          }
        },
      );

      it.each([
        // oxlint-disable-next-line eslint/no-script-url -- AL-2728: Prove CMS navigation refuses a javascript: address when saving a link.
        "javascript:alert(1)",
        "data:text/html,x",
        "//x.test",
        "/a",
        "https:/x",
        "",
        "http://x.test",
      ])("refuses %j", async (href) => {
        const outcome = await save({ href });
        expect(outcome.ok).toBe(false);
      });

      it("a link saved with an address switches to a page when its address is cleared, and stores no address", async () => {
        const editorA2 = { ...editorA, selectedWebsite: siteA2.id };

        const saved = await s.restAs(
          editorA2,
          "POST",
          "/web-studio/api/navigation",
          {
            site: siteA2.id,
            label: "Switched",
            items: [{ label: "Give", href: "https://x.test/give" }],
          },
        );

        expect(saved.status).toBe(201);
        const id = readRowId(saved.json?.doc);
        s.created.push(["navigation", id]);

        const stored = async () =>
          readRows(
            (
              await s.admin.query(
                "select page_id, href from cms.navigation_items where _parent_id = $1",
                [id],
              )
            ).rows,
          );

        await expect(stored()).resolves.toEqual([
          { page_id: null, href: "https://x.test/give" },
        ]);

        for (const href of ["", "   "]) {
          const switched = await s.restAs(
            editorA2,
            "PATCH",
            `/web-studio/api/navigation/${id}`,
            { items: [{ label: "Give", page: pageA2.id, href }] },
          );

          expect(switched.status).toBe(200);
          await expect(stored()).resolves.toEqual([
            { page_id: pageA2.id, href: null },
          ]);
        }
      });

      it("a refused menu names the link and the field, and keeps the field's path", async () => {
        const refused = await s.restAs(
          editorA,
          "POST",
          "/web-studio/api/navigation",
          {
            site: siteA.id,
            label: "Refused",
            items: [
              { label: "Home", page: pageA.id },
              { label: "Give", href: "http://x.test" },
              { label: "Elsewhere", page: pageA2.id },
            ],
          },
        );

        expect(refused.status).toBe(400);

        const [error] = readRows(
          Array.isArray(refused.json?.errors) ? refused.json.errors : [],
        );

        const message = readText(readColumn(error, "message"));
        expect(message).toContain('Link 2 ("Give") > Web address');
        expect(message).toContain("Link 3 > Page");
        expect(message).not.toContain("items.");

        const { errors } = z
          .object({
            errors: z.array(
              z.object({ path: z.string(), message: z.string() }),
            ),
          })
          .parse(readColumn(error, "data"));

        expect(errors).toContainEqual({
          path: "items.1.href",
          message: "Enter a full web address starting with https://.",
        });
        expect(errors.map(({ path }) => path)).toContain("items.2.page");
      });

      it("refuses both a page and an address, neither, and another Site's page; keeps a page of the same Site", async () => {
        expect(
          (await save({ page: pageA.id, href: "https://x.test" })).ok,
        ).toBe(false);
        expect((await save({})).ok).toBe(false);
        expect((await save({ page: pageA2.id })).ok).toBe(false);
        expect((await save({ page: pageB.id })).ok).toBe(false);
        const kept = await save({ page: pageA.id });
        expect(kept.ok).toBe(true);

        if (kept.ok) {
          s.created.push(["navigation", readRowId(kept.value)]);
        }
      });
    });

    describe("the Site of a new menu or page", () => {
      it("uses the only website or the confirmed website, and refuses an ambiguous choice", async () => {
        const single = randomUUID();
        const onlySite = await s.site(single);

        const editor = {
          ...(await s.person(single)),
          selectedWebsite: onlySite.id,
        };

        const menu = await s.restAs(
          editor,
          "POST",
          "/web-studio/api/navigation",
          { label: "Main", items: [{ label: "Out", href: "https://x.test" }] },
        );

        expect(menu.status).toBe(201);
        const menuId = readRowId(menu.json?.doc);
        s.created.push(["navigation", menuId]);
        await expect(row("navigation", menuId)).resolves.toMatchObject({
          site_id: onlySite.id,
          tenant: single,
        });

        const confirmedSite = await s.site(A);

        const several = await s.restAs(
          { ...editorA, selectedWebsite: confirmedSite.id },
          "POST",
          "/web-studio/api/navigation",
          { label: "Main", items: [{ label: "Out", href: "https://x.test" }] },
        );

        expect(several.status).toBe(201);
        const selectedMenu = readRowId(several.json?.doc);
        s.created.push(["navigation", selectedMenu]);
        await expect(row("navigation", selectedMenu)).resolves.toMatchObject({
          site_id: confirmedSite.id,
          tenant: A,
        });

        const unconfirmed = await s.restAs(
          await s.person(A),
          "POST",
          "/web-studio/api/navigation",
          {
            label: "Unconfirmed",
            items: [{ label: "Out", href: "https://x.test" }],
          },
        );

        expect(unconfirmed.status).toBe(409);
        expect(unconfirmed.refusal).toBe("site_mismatch");
      });

      it("is named in Web Studio's list for the caller's organization alone", async () => {
        const twoSites = randomUUID();
        const first = await s.site(twoSites);
        const second = await s.site(twoSites);
        const editor = await s.person(twoSites);

        for (const [id, label] of [
          [first.id, "Site 1"],
          [second.id, "Site 2"],
        ] as const) {
          const answer = await s.restAs(
            { ...editor, selectedWebsite: id },
            "GET",
            "/web-studio/api/web-studio/sites",
          );

          expect(answer.status).toBe(200);
          expect(answer.json).toEqual({ sites: [{ id, label }] });
        }
      });
    });

    describe("test 6: missionary and fund checks need the caller's session", () => {
      it.each([
        ["missionary", { missionaryId: randomUUID() }],
        ["project", { fundId: randomUUID() }],
      ])(
        "a %s page is refused with no session (the E2E bypass included)",
        async (family, ids) => {
          const outcome = await s.settle(
            s.actor.actorCreate(await s.reqFor(editorA), {
              collection: "pages",
              data: {
                site: siteA.id,
                title: "F",
                slug: `f-${randomUUID()}`,
                family,
                ...ids,
              },
              draft: true,
            }),
          );

          expect(outcome.ok).toBe(false);

          const rest = await s.restAs(
            editorA,
            "POST",
            "/web-studio/api/pages?draft=true",
            {
              site: siteA.id,
              title: "F",
              slug: `f-${randomUUID().slice(0, 8)}`,
              family,
              ...ids,
            },
          );

          expect(rest.status).toBe(400);
        },
      );
    });

    describe("F1 (fix round): nothing a client adds to a page stops the rich-text walk", () => {
      const spoof = { root: { children: [] } };

      const placements = [
        [
          "a top-level root beside content",
          (node: unknown) => ({
            ...spoof,
            content: lexical([textNode("a"), node]),
          }),
        ],
        [
          "a root beside a block's body",
          (node: unknown) => ({
            layout: [
              {
                blockType: "rich-text",
                heading: "h",
                ...spoof,
                body: lexical([textNode("a"), node]),
              },
            ],
          }),
        ],
      ] as const;

      const nodes = [
        [
          "another organization's media",
          () => relationshipNode("media", mediaB.id),
        ],
        ["a page of another Site", () => internalLink("pages", pageA2.id)],
        [
          "a block node",
          () => ({
            type: "block",
            format: "",
            version: 2,
            fields: { id: "f1block", blockName: "", blockType: "rich-text" },
          }),
        ],
      ] as const;

      const creates = [
        ["create, draft", true],
        ["create, not draft", false],
      ] as const;

      const updates = [
        ["update, draft", true],
        ["update, not draft", false],
      ] as const;

      const stored = async (id: string) =>
        (
          await s.admin.query<{
            content: string | null;
            layout: string | null;
          }>(
            "select content::text as content, layout::text as layout from cms.pages where id = $1",
            [id],
          )
        ).rows[0];

      const slugCount = async (slug: string) =>
        Number(
          readColumn(
            (
              await s.admin.query(
                "select (select count(*) from cms.pages where slug = $1) + (select count(*) from cms._pages_v where version_slug = $1) as n",
                [slug],
              )
            ).rows[0],
            "n",
          ),
        );

      describe.each(placements)("%s", (placement, build) => {
        describe.each(nodes)("%s", (nodeLabel, node) => {
          it.each(creates)(
            `${placement}, ${nodeLabel}: %s is refused and nothing is stored`,
            async (_label, draft) => {
              const slug = `f1-${randomUUID().slice(0, 8)}`;

              const outcome = await s.settle(
                s.payload.create(
                  asA({
                    collection: "pages",
                    draft,
                    data: {
                      site: siteA.id,
                      title: "F1",
                      slug,
                      ...build(node()),
                    },
                  }),
                ),
              );

              if (outcome.ok) {
                s.created.push(["pages", readRowId(outcome.value)]);
              }

              assert.isFalse(outcome.ok);
              expect(outcome.status).toBe(400);

              await expect(slugCount(slug)).resolves.toBe(0);
            },
          );

          it.each(updates)(
            `${placement}, ${nodeLabel}: %s is refused and nothing is stored`,
            async (_label, draft) => {
              const target = await s.page(A, siteA.id);
              const before = await versionsOf(target.id);
              const rowBefore = await stored(target.id);

              const outcome = await s.settle(
                s.payload.update(
                  asA({
                    collection: "pages",
                    id: target.id,
                    draft,
                    data: build(node()),
                  }),
                ),
              );

              assert.isFalse(outcome.ok);
              expect(outcome.status).toBe(400);

              await expect(versionsOf(target.id)).resolves.toBe(before);
              await expect(stored(target.id)).resolves.toEqual(rowBefore);
            },
          );
        });
      });

      it("over REST too: a draft POST with a top-level root and another organization's media is refused and nothing is stored", async () => {
        const slug = `f1-rest-${randomUUID().slice(0, 8)}`;

        const response = await s.restAs(
          editorA,
          "POST",
          "/web-studio/api/pages?draft=true",
          {
            site: siteA.id,
            title: "F1 REST",
            slug,
            ...spoof,
            content: lexical([relationshipNode("media", mediaB.id)]),
          },
        );

        if (response.status === 201) {
          s.created.push(["pages", readRowId(response.json?.doc)]);
        }

        expect(response.status).toBe(400);
        await expect(slugCount(slug)).resolves.toBe(0);
      });

      it.each([
        ["content", (nodeList: unknown[]) => ({ content: lexical(nodeList) })],
        [
          "a block's body",
          (nodeList: unknown[]) => ({
            layout: [
              { blockType: "rich-text", heading: "h", body: lexical(nodeList) },
            ],
          }),
        ],
      ] as const)(
        "an honest document can link to a page of the same Site and keep existing media in %s",
        async (_label, build) => {
          const honest = () =>
            build([
              textNode("a"),
              relationshipNode("media", mediaA.id),
              internalLink("pages", pageA.id),
            ]);

          const created = await s.payload.create(
            asA({
              collection: "pages",
              draft: true,
              data: {
                site: siteA.id,
                title: "Honest",
                slug: `honest-${randomUUID().slice(0, 8)}`,
                ...build([textNode("a"), internalLink("pages", pageA.id)]),
              },
            }),
          );

          s.created.push(["pages", readText(created.id)]);

          const prior = await s.page(A, siteA.id, pageFields.parse(honest()));

          const updated = await s.payload.update(
            asA({
              collection: "pages",
              id: prior.id,
              draft: true,
              data: honest(),
            }),
          );

          expect(JSON.stringify(updated)).toContain(mediaA.id);
          expect(JSON.stringify(updated)).toContain(pageA.id);
        },
      );
    });

    describe("F4 (fix round): an existing page keeps its Site", () => {
      it.each([
        ["a draft", true],
        ["a non-draft save", false],
      ])(
        "an actor's %s that moves a page to another Site is refused, and nothing is written",
        async (_label, draft) => {
          const target = await s.page(A, siteA.id);
          const before = await versionsOf(target.id);

          const outcome = await s.settle(
            s.payload.update(
              asA({
                collection: "pages",
                id: target.id,
                draft,
                data: { site: siteA2.id },
              }),
            ),
          );

          assert.isFalse(outcome.ok);
          expect(outcome.paths).toContain("site");

          await expect(versionsOf(target.id)).resolves.toBe(before);
          expect((await row("pages", target.id))?.site_id).toBe(siteA.id);
        },
      );

      it("the review's case: a draft PATCH moving a page between Sites is refused over REST, so a menu of the old Site never links a page that left it", async () => {
        const target = await s.page(A, siteA.id);
        const before = await versionsOf(target.id);

        const response = await s.restAs(
          editorA,
          "PATCH",
          `/web-studio/api/pages/${target.id}?draft=true`,
          { site: siteA2.id },
        );

        expect(response.status).toBe(400);
        await expect(versionsOf(target.id)).resolves.toBe(before);

        const latest = await s.admin.query(
          "select version_site_id from cms._pages_v where parent_id = $1 order by created_at desc limit 1",
          [target.id],
        );

        expect(readOptionalColumn(latest.rows[0], "version_site_id")).toBe(
          siteA.id,
        );
      });

      it("the service port cannot move a page either", async () => {
        const target = await s.page(A, siteA.id);

        const outcome = await s.settle(
          s.service.serviceUpdate(s.payload, {
            collection: "pages",
            id: target.id,
            draft: true,
            data: { site: siteA2.id },
          }),
        );

        expect(outcome.ok).toBe(false);
        expect((await row("pages", target.id))?.site_id).toBe(siteA.id);
      });

      it("a later draft that moves a page to another organization's Site is refused once, at site, as cms:qualify asks", async () => {
        const target = await s.page(A, siteA.id);

        const outcome = await s.settle(
          s.payload.update(
            asA({
              collection: "pages",
              id: target.id,
              draft: true,
              data: { site: siteB.id },
            }),
          ),
        );

        assert.isFalse(outcome.ok);
        expect(outcome.paths).toEqual(["site"]);

        expect((await row("pages", target.id))?.site_id).toBe(siteA.id);
      });

      it("guard: an update that sends the page's own Site again is kept", async () => {
        const target = await s.page(A, siteA.id);

        const kept = await s.payload.update(
          asA({
            collection: "pages",
            id: target.id,
            draft: true,
            data: { site: siteA.id, title: "Same Site" },
          }),
        );

        expect(kept.title).toBe("Same Site");
      });
    });

    describe("reserved public page addresses", () => {
      it.each([
        "admin",
        "/admin",
        "Admin/x",
        "api/x",
        "login",
        "workers",
        "missionaries/x",
        "give/monthly",
        "lang/en",
        " admin",
        "api ",
        " /admin",
        "give /x",
        "%61dmin",
      ])(
        "refuses %s on create, update and historical version restore at the slug field (D-18; donate, give and missionaries are Page names, and only their reserved deeper addresses stay in this list)",
        async (slug) => {
          const page = await s.page(A, siteA.id);

          const version = await s.admin.query(
            "update cms._pages_v set version_slug = $1 where parent_id = $2 returning id",
            [slug, page.id],
          );

          const refused = { ok: false, status: 400, paths: ["slug"] };
          expect
            .soft(await s.settle(s.page(A, siteA.id, { slug })))
            .toMatchObject(refused);
          expect
            .soft(
              await s.settle(
                s.payload.update(
                  asA({
                    collection: "pages",
                    draft: true,
                    id: page.id,
                    data: { slug },
                  }),
                ),
              ),
            )
            .toMatchObject(refused);
          await expect(
            s.settle(
              s.payload.restoreVersion(
                asA({
                  collection: "pages",
                  draft: true,
                  id: readRowId(version.rows[0]),
                }),
              ),
            ),
          ).resolves.toMatchObject(refused);
        },
      );

      it.each(["about-us", "administration", "admins", "missionaries"])(
        "accepts the ordinary slug %s",
        async (slug) => {
          expect((await s.page(A, siteA.id, { slug })).slug).toBe(slug);
        },
      );
    });

    describe("F7 (fix round): a person changes no page's published state; only the service port does", () => {
      const published = async () => {
        const live = await s.page(A, siteA.id, { title: "Live title" });

        const draftVersion = String(
          readColumn(
            (
              await s.admin.query(
                "select id from cms._pages_v where parent_id = $1 order by created_at asc limit 1",
                [live.id],
              )
            ).rows[0],
            "id",
          ),
        );

        await s.service.serviceUpdate(s.payload, {
          collection: "pages",
          id: live.id,
          data: { _status: "published" },
        });
        expect((await row("pages", live.id))?._status).toBe("published");

        return { live, draftVersion };
      };

      it("a non-draft PATCH with _status draft is refused and the page stays published", async () => {
        const { live } = await published();

        const response = await s.restAs(
          editorA,
          "PATCH",
          `/web-studio/api/pages/${live.id}`,
          { _status: "draft" },
        );

        expect(response.status).toBe(400);
        expect((await row("pages", live.id))?._status).toBe("published");
      });

      it("guard: a non-draft PATCH that changes the title is refused, and the published row keeps its title", async () => {
        const { live } = await published();

        const response = await s.restAs(
          editorA,
          "PATCH",
          `/web-studio/api/pages/${live.id}`,
          { title: "Changed live" },
        );

        expect(response.status).toBe(400);
        await expect(row("pages", live.id)).resolves.toMatchObject({
          _status: "published",
          title: "Live title",
        });
      });

      it("a non-draft version restore is refused and the page stays published", async () => {
        const { live, draftVersion } = await published();

        const response = await s.restAs(
          editorA,
          "POST",
          `/web-studio/api/pages/versions/${draftVersion}`,
        );

        expect(response.status).toBeGreaterThanOrEqual(400);
        await expect(row("pages", live.id)).resolves.toMatchObject({
          _status: "published",
          title: "Live title",
        });
      });

      it("guard: a draft PATCH and a draft restore are drafts, and the published row is unchanged", async () => {
        const { live, draftVersion } = await published();
        const before = await versionsOf(live.id);

        const patched = await s.restAs(
          editorA,
          "PATCH",
          `/web-studio/api/pages/${live.id}?draft=true`,
          { title: "Draft title" },
        );

        expect(patched.status).toBe(200);

        const restored = await s.restAs(
          editorA,
          "POST",
          `/web-studio/api/pages/versions/${draftVersion}?draft=true`,
        );

        expect(restored.status).toBe(200);
        await expect(versionsOf(live.id)).resolves.toBeGreaterThan(before);
        await expect(row("pages", live.id)).resolves.toMatchObject({
          _status: "published",
          title: "Live title",
        });
      });

      describe("unpublishAllLocales (confirmation finding 1): a person's write never changes or replaces a published version row", () => {
        const versionRows = async (id: string) =>
          readRows(
            (
              await s.admin.query(
                "select id, version__status, version_title, updated_at, latest from cms._pages_v where parent_id = $1 order by updated_at desc, created_at desc",
                [id],
              )
            ).rows,
          );

        const publishedWithSnapshot = async () => {
          const { live } = await published();
          const versions = await versionRows(live.id);
          const snapshot = readRequiredRow(versions[0]);
          expect(snapshot).toMatchObject({
            version__status: "published",
            version_title: "Live title",
          });

          return {
            live,
            versions,
            snapshot,
            page: await row("pages", live.id),
          };
        };

        const expectUnchanged = async (
          state: Awaited<ReturnType<typeof publishedWithSnapshot>>,
        ) => {
          await expect(versionRows(state.live.id)).resolves.toEqual(
            state.versions,
          );
          await expect(row("pages", state.live.id)).resolves.toEqual(
            state.page,
          );
        };

        it("by id: PATCH ?draft=true&unpublishAllLocales=true is refused, and the published snapshot and the page are unchanged", async () => {
          const state = await publishedWithSnapshot();

          const response = await s.restAs(
            editorA,
            "PATCH",
            `/web-studio/api/pages/${state.live.id}?draft=true&unpublishAllLocales=true`,
            { title: "Unpublished draft" },
          );

          await expectUnchanged(state);
          expect(response.status).toBe(400);
        });

        it("in bulk: PATCH ?where[id][equals]=…&draft=true&unpublishAllLocales=true updates no page, and the published snapshot and the page are unchanged", async () => {
          const state = await publishedWithSnapshot();

          const response = await s.providerRestAs(
            editorA,
            "PATCH",
            `/web-studio/api/pages?where[id][equals]=${state.live.id}&draft=true&unpublishAllLocales=true`,
            { title: "Unpublished draft" },
          );

          await expectUnchanged(state);
          expect(response.json?.docs ?? []).toEqual([]);
          expect(response.json?.errors).toHaveLength(1);
        });

        it("through the Local API as an actor: a draft update with unpublishAllLocales is refused, and the published snapshot and the page are unchanged", async () => {
          const state = await publishedWithSnapshot();

          const outcome = await s.settle(
            s.payload.update(
              asA({
                collection: "pages",
                id: state.live.id,
                draft: true,
                unpublishAllLocales: true,
                data: { title: "Unpublished draft" },
              }),
            ),
          );

          await expectUnchanged(state);
          assert.isFalse(outcome.ok);
          expect(outcome.paths).toContain("_status");
        });

        it("guard: a plain ?draft=true save succeeds and adds a draft version beside the published snapshot", async () => {
          const state = await publishedWithSnapshot();

          const response = await s.restAs(
            editorA,
            "PATCH",
            `/web-studio/api/pages/${state.live.id}?draft=true`,
            { title: "Plain draft" },
          );

          expect(response.status).toBe(200);
          const after = await versionRows(state.live.id);
          expect(after).toHaveLength(state.versions.length + 1);
          const { latest: _latest, ...snapshotContent } = state.snapshot;
          expect(
            after.find((version) => version.id === state.snapshot.id),
          ).toEqual({ ...snapshotContent, latest: false });
          expect(after[0]).toMatchObject({
            version__status: "draft",
            version_title: "Plain draft",
            latest: true,
          });
          await expect(row("pages", state.live.id)).resolves.toEqual(
            state.page,
          );
        });
      });
    });

    describe("F3 (fix round): the service port never hands one organization's row to another", () => {
      it("createSitePresentation refuses a Site id another organization's presentation holds", async () => {
        const outcome = await s.settle(
          s.service.createSitePresentation(s.payload, {
            siteId: siteA.id,
            tenantId: B,
          }),
        );

        expect(outcome.ok).toBe(false);
        expect((await row("site_presentations", siteA.id))?.tenant).toBe(A);
      });

      it("registerMediaRecord refuses a media id another organization holds", async () => {
        const before = await row("media", mediaA.id);
        expect(before?.tenant).toBe(A);

        const outcome = await s.settle(
          s.service.registerMediaRecord(s.payload, {
            id: mediaA.id,
            tenantId: B,
            alt: "Not B's",
          }),
        );

        expect(outcome.ok).toBe(false);
        await expect(row("media", mediaA.id)).resolves.toEqual(before);
      });

      it("two concurrent first creations of one presentation return the one row", async () => {
        const siteId = randomUUID();

        const results = await Promise.allSettled([
          s.service.createSitePresentation(s.payload, {
            siteId,
            tenantId: A,
          }),
          s.service.createSitePresentation(s.payload, {
            siteId,
            tenantId: A,
          }),
        ]);

        s.created.push(["site-presentations", siteId]);
        expect(results.map((result) => result.status)).toEqual([
          "fulfilled",
          "fulfilled",
        ]);

        for (const result of results) {
          expect(readRowId(readColumn(result, "value"))).toBe(siteId);
        }

        expect(
          readText(
            readColumn(
              (
                await s.admin.query(
                  "select count(*) from cms.site_presentations where id = $1",
                  [siteId],
                )
              ).rows[0],
              "count",
            ),
          ),
        ).toBe("1");
      });

      it("two concurrent first creations of one media record return the one row", async () => {
        const id = randomUUID();

        const results = await Promise.allSettled([
          s.service.registerMediaRecord(s.payload, {
            id,
            tenantId: A,
            alt: "One",
          }),
          s.service.registerMediaRecord(s.payload, {
            id,
            tenantId: A,
            alt: "One",
          }),
        ]);

        s.created.push(["media", id]);
        expect(results.map((result) => result.status)).toEqual([
          "fulfilled",
          "fulfilled",
        ]);
        expect(
          readText(
            readColumn(
              (
                await s.admin.query(
                  "select count(*) from cms.media where id = $1",
                  [id],
                )
              ).rows[0],
              "count",
            ),
          ),
        ).toBe("1");
      });

      it("of two concurrent first creations for two organizations, one wins and the other is refused", async () => {
        const siteId = randomUUID();

        const results = await Promise.allSettled([
          s.service.createSitePresentation(s.payload, {
            siteId,
            tenantId: A,
          }),
          s.service.createSitePresentation(s.payload, {
            siteId,
            tenantId: B,
          }),
        ]);

        s.created.push(["site-presentations", siteId]);
        const won = results.filter((result) => result.status === "fulfilled");
        expect(won).toHaveLength(1);
        const owner = (await row("site_presentations", siteId))?.tenant;
        expect(owner === A || owner === B).toBe(true);
        expect(readColumn(won[0], "value", "tenant")).toBe(owner);
      });
    });
    describe("WP6 rest, pull request 2: media records by any spelling of their id, removed only in their organization (rule 13, invariant 4)", () => {
      it("registers an upper-case id and tenant as the one lower-case row, and registers it again as the same row", async () => {
        const id = randomUUID();

        const first = await s.service.registerMediaRecord(s.payload, {
          id: id.toUpperCase(),
          tenantId: A.toUpperCase(),
          alt: "Upper",
        });

        s.created.push(["media", id]);
        expect(first).toMatchObject({ id, tenant: A });

        const again = await s.service.registerMediaRecord(s.payload, {
          id,
          tenantId: A,
          alt: "Upper",
        });

        expect(again.id).toBe(id);
        expect(
          readText(
            readColumn(
              (
                await s.admin.query(
                  "select count(*) from cms.media where id = $1",
                  [id],
                )
              ).rows[0],
              "count",
            ),
          ),
        ).toBe("1");
      });

      it("deleteMediaRecord refuses another organization's row and leaves it", async () => {
        const before = await row("media", mediaB.id);

        const outcome = await s.settle(
          s.service.deleteMediaRecord(s.payload, mediaB.id, A),
        );

        expect(outcome.ok).toBe(false);
        await expect(row("media", mediaB.id)).resolves.toEqual(before);
      });

      it("deleteMediaRecord deletes the organization's own row by a non-RFC id in upper case, and a second call does nothing", async () => {
        const id = "a1b2c3d4-0000-1111-2222-333344445555";
        await s.media(A, id, "Fixture-like");
        await s.service.deleteMediaRecord(s.payload, id.toUpperCase(), A);
        await expect(row("media", id)).resolves.toBeUndefined();
        await expect(
          s.service.deleteMediaRecord(s.payload, id, A),
        ).resolves.toBeUndefined();
      });
    });

    describe("WP6 rest, pull request 2, fix round F5: the media library's register and remove refuse as every Web Studio call does", () => {
      it.each([
        ["register", { alt: "Refused" }],
        ["remove", {}],
      ])(
        "%s: a page opened for another organization answers 409 scope_mismatch, an ended session 401 no_session, and nothing is written",
        async (action, extra) => {
          const assetId = randomUUID();
          const path = `/web-studio/api/web-studio/media/${action}`;

          const stale = await s.restAs(
            editorA,
            "POST",
            path,
            { assetId, ...extra },
            { tenantHeader: B },
          );

          expect([stale.status, stale.refusal]).toEqual([
            409,
            "scope_mismatch",
          ]);

          const ended = await s.restAs(
            editorA,
            "POST",
            path,
            { assetId, ...extra },
            { signedIn: false },
          );

          expect([ended.status, ended.refusal]).toEqual([401, "no_session"]);
          await expect(row("media", assetId)).resolves.toBeUndefined();
        },
      );
    });

    describe("WP6 rest, pull request 2: a restore over another person's lock is refused (invariant 7; #2809 F4)", () => {
      let page: Doc;
      let version: string;
      let lockHolder: Person;

      const lockPage = async (holder: Person) => {
        await s.payload.db.create({
          collection: "payload-locked-documents",
          data: {
            document: { relationTo: "pages", value: page.id },
            user: { relationTo: "principal-links", value: holder.id },
          },
          req: await s.reqFor(holder),
        });
      };

      const unlock = () =>
        s.admin.query(
          "delete from cms.payload_locked_documents where id in (select parent_id from cms.payload_locked_documents_rels where pages_id = $1)",
          [page.id],
        );

      const restoreAs = (user: Person) =>
        s.settle(
          s.payload.restoreVersion({
            collection: "pages",
            id: version,
            draft: true,
            overrideAccess: false,
            user,
          }),
        );

      beforeAll(async () => {
        page = await s.page(A, siteA.id);

        for (const title of ["Second draft", "Third draft"]) {
          await s.payload.update({
            collection: "pages",
            id: page.id,
            data: { title },
            draft: true,
            overrideAccess: false,
            user: editorA,
          });
        }

        version = readRowId(
          (
            await s.admin.query(
              "select id from cms._pages_v where parent_id = $1 order by created_at asc limit 1",
              [page.id],
            )
          ).rows[0],
        );
        lockHolder = { ...(await s.person(A)), selectedWebsite: siteA.id };
      });

      it("refuses a restore while another person holds an unexpired lock, and changes nothing", async () => {
        await lockPage(lockHolder);
        const before = await row("pages", page.id);
        const outcome = await restoreAs(editorA);
        expect(outcome.ok).toBe(false);
        await expect(row("pages", page.id)).resolves.toEqual(before);
        await unlock();
      });

      it("lets the holder restore", async () => {
        await lockPage(lockHolder);
        expect((await restoreAs(lockHolder)).ok).toBe(true);
        await unlock();
      });

      it("lets another person restore once the lock has expired", async () => {
        await lockPage(lockHolder);
        await s.admin.query(
          "update cms.payload_locked_documents set updated_at = now() - interval '10 minutes' where id in (select parent_id from cms.payload_locked_documents_rels where pages_id = $1)",
          [page.id],
        );
        expect((await restoreAs(editorA)).ok).toBe(true);
        await unlock();
      });
    });

    describe("the pool minimum: why PAYLOAD_DATABASE_POOL_MAX is at least 2", () => {
      it("a Web Studio save holds its transaction's connection while Payload's document-lock check reads on a second", async () => {
        const db = s.payload.db;

        const find = db.find.bind(db);

        const lockReads: {
          inTheTransaction: boolean;
          aTransactionIsOpen: boolean;
        }[] = [];

        const spy = vi.spyOn(db, "find").mockImplementation(async (args) => {
          if (args.collection === "payload-locked-documents") {
            lockReads.push({
              inTheTransaction: Boolean(args.req?.transactionID),
              aTransactionIsOpen: Object.keys(db.sessions).length > 0,
            });
          }

          return await find(args);
        });

        try {
          const saved = await s.restAs(
            editorA,
            "PATCH",
            `/web-studio/api/navigation/${navA.id}`,
            { label: "Pool minimum" },
          );

          expect(saved.status).toBe(200);
        } finally {
          spy.mockRestore();
        }

        expect(
          lockReads,
          "Payload now reads the document lock inside the save's transaction: the reason payload-database-config.ts, the Web Studio runbook and .env.example give for a minimum of 2 is out of date",
        ).toContainEqual({
          inTheTransaction: false,
          aTransactionIsOpen: true,
        });
      });
    });
  },
);
