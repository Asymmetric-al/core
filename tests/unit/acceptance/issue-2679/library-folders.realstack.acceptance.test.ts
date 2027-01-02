import { randomUUID } from "node:crypto";

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  serializeNavigationForPublish,
  serializePageForPublish,
} from "../../../../apps/admin/src/cms/publish-serializer";
import { readColumn, readRows, readText } from "../../../fixtures/pg-results";
import {
  ADMISSION_TABLES,
  admissionIds,
  insertRelease,
  seedAdmission,
} from "../issue-2680/public-admission-fixture";
import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import {
  clearLibrary,
  folderCommands,
  foldersStateSchema,
  holdFolderTree,
  previewResponseSchema,
} from "./library-folders-harness";

import type { CmsStack, Doc, Person } from "./cms-harness";

const LIVE_PATH = "/about-ministry";

describe("AL-1376 Content Library folders (real database proofs)", () => {
  it.skipIf(!IN_MIGRATE_JOB)("migrate supplies its database", () => {
    expect(ADMIN_URL).not.toBe("");
  });

  describe.skipIf(!ADMIN_URL)(
    "proof-01, proof-02 and proof-03 on real Postgres",
    { timeout: 180_000 },
    () => {
      let s: CmsStack;
      const tenantA = randomUUID();
      const tenantB = randomUUID();
      let siteA1: Doc;
      let siteA2: Doc;
      let siteB1: Doc;
      let ana: Person;
      let ben: Person;
      let carl: Person;
      let viewerA: Person;

      beforeAll(async () => {
        s = await bootCmsStack();
        siteA1 = await s.site(tenantA);
        siteA2 = await s.site(tenantA);
        siteB1 = await s.site(tenantB);
        ana = await s.person(tenantA);
        ben = await s.person(tenantA);
        carl = await s.person(tenantB);
        viewerA = await s.person(tenantA, null);
      }, 120_000);

      afterAll(async () => {
        await clearLibrary(s, [tenantA, tenantB]);
        await s.cleanup();
      }, 120_000);

      const {
        send: postCommand,
        read: getFolders,
        create: createFolder,
        move: movePages,
        preview: previewRemoval,
        remove: removePreviewed,
      } = folderCommands(() => s);

      describe("proof-01: cycles, collisions, scope, depth, stale state and raw API denial", () => {
        it("rejects a stale folder on creation but replays an accepted draft before checking the folder again", async () => {
          const site = await s.site(tenantA);
          const folder = await createFolder(ana, site.id, "Spring");
          const key = randomUUID();
          const slug = `spring-${randomUUID().slice(0, 8)}`;

          const generation = async () =>
            foldersStateSchema.parse(
              (await getFolders(ana, `siteId=${site.id}`)).json,
            ).generation;

          const create = (expectedGeneration: string) =>
            s.restAs(
              { ...ana, selectedWebsite: site.id },
              "POST",
              "/web-studio/api/web-studio/create-from-template",
              {
                starterKey: "standard",
                family: "standard",
                site: site.id,
                title: "Spring Gala",
                slug,
                folderId: folder.id,
                expectedGeneration,
              },
              { headers: { "x-asym-web-studio-save-key": key } },
            );

          const before = await generation();
          await createFolder(ben, site.id, "Summer");
          const current = await generation();
          expect(current).not.toBe(before);
          const stale = await create(before);

          expect(stale.status).toBe(409);
          expect(stale.json).toMatchObject({
            code: "folder_generation_changed",
          });

          const writes = () =>
            s.admin.query(
              `select
                (select count(*)::int from cms.pages where site_id=$1 and slug=$2) as pages,
                (select count(*)::int from cms._pages_v where version_site_id=$1 and version_slug=$2) as versions,
                (select count(*)::int from cms.library_placements where site_id=$1) as placements,
                (select count(*)::int from cms.save_receipts where save_key=$3) as receipts`,
              [site.id, slug, key],
            );

          expect((await writes()).rows).toEqual([
            { pages: 0, versions: 0, placements: 0, receipts: 0 },
          ]);
          const accepted = await create(current);
          expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
          const id = readText(readColumn(accepted.json, "id"));
          s.created.push(["pages", id]);
          await expect(generation()).resolves.not.toBe(current);
          const replay = await create(current);
          expect(replay.status).toBe(200);
          expect(replay.json).toEqual(accepted.json);
          expect((await writes()).rows).toEqual([
            { pages: 1, versions: 1, placements: 1, receipts: 1 },
          ]);
        });

        it("rejects self-cycles, indirect cycles and concurrent inverse moves with exactly one winner", async () => {
          const site = await s.site(tenantA);
          const a = await createFolder(ana, site.id, "Alpha");
          const b = await createFolder(ana, site.id, "Beta", a.id);
          const c = await createFolder(ana, site.id, "Gamma", b.id);

          const selfMove = await postCommand(ana, {
            action: "moveFolder",
            siteId: site.id,
            requestKey: randomUUID(),
            folderId: a.id,
            targetParentId: a.id,
            expectedRevision: a.revision,
          });

          expect(selfMove.status).toBe(400);
          expect(selfMove.json).toMatchObject({ code: "cycle" });

          const indirectMove = await postCommand(ana, {
            action: "moveFolder",
            siteId: site.id,
            requestKey: randomUUID(),
            folderId: a.id,
            targetParentId: c.id,
            expectedRevision: a.revision,
          });

          expect(indirectMove.status).toBe(400);
          expect(indirectMove.json).toMatchObject({ code: "cycle" });

          const left = await createFolder(ana, site.id, "Left");
          const right = await createFolder(ana, site.id, "Right");

          const expectedGeneration = foldersStateSchema.parse(
            (await getFolders(ana, `siteId=${site.id}`)).json,
          ).generation;

          const [moveLeftUnderRight, moveRightUnderLeft] = await holdFolderTree(
            s,
            { tenantId: tenantA, siteId: site.id },
            2,
            async () =>
              await Promise.all([
                postCommand(ana, {
                  action: "moveFolder",
                  expectedGeneration,
                  siteId: site.id,
                  requestKey: randomUUID(),
                  folderId: left.id,
                  targetParentId: right.id,
                  expectedRevision: left.revision,
                }),
                postCommand(ben, {
                  action: "moveFolder",
                  expectedGeneration,
                  siteId: site.id,
                  requestKey: randomUUID(),
                  folderId: right.id,
                  targetParentId: left.id,
                  expectedRevision: right.revision,
                }),
              ]),
          );

          const statuses = [
            moveLeftUnderRight.status,
            moveRightUnderLeft.status,
          ].sort((x, y) => x - y);

          expect(statuses).toEqual([200, 409]);

          const loser =
            moveLeftUnderRight.status === 409
              ? moveLeftUnderRight
              : moveRightUnderLeft;

          expect(loser.json).toMatchObject({ code: "stale_state" });

          const rows = readRows(
            (
              await s.admin.query(
                "select id, parent_id from cms.library_folders where id = any($1::uuid[])",
                [[left.id, right.id]],
              )
            ).rows,
          );

          const parents = rows.map((row) => row.parent_id);
          expect(parents.filter((parent) => parent === null)).toHaveLength(1);
        });

        it("enforces normalized sibling uniqueness for Straße/STRASSE, NFC/NFD accents and spaces at root and nested", async () => {
          const site = await s.site(tenantA);
          const root = await createFolder(ana, site.id, "Straße");

          const dupRoot = await postCommand(ana, {
            action: "create",
            siteId: site.id,
            requestKey: randomUUID(),
            name: "STRASSE",
            parentId: null,
          });

          expect(dupRoot.status).toBe(409);
          expect(dupRoot.json).toMatchObject({
            code: "duplicate_name",
            conflictingName: "Straße",
          });

          const nfc = await createFolder(ana, site.id, "Café", root.id);

          const nfdDup = await postCommand(ana, {
            action: "create",
            siteId: site.id,
            requestKey: randomUUID(),
            name: "Cafe\u0301",
            parentId: root.id,
          });

          expect(nfdDup.status).toBe(409);
          expect(nfdDup.json).toMatchObject({ code: "duplicate_name" });

          await createFolder(ana, site.id, "Spring Appeal", root.id);

          const spaceDup = await postCommand(ana, {
            action: "create",
            siteId: site.id,
            requestKey: randomUUID(),
            name: "  spring    appeal  ",
            parentId: root.id,
          });

          expect(spaceDup.status).toBe(409);

          const allowedUnderDifferentParent = await createFolder(
            ana,
            site.id,
            "STRASSE",
            nfc.id,
          );

          expect(allowedUnderDifferentParent.parentId).toBe(nfc.id);
        });

        it("rejects a sixth level on create and when moving a folder that has children", async () => {
          const site = await s.site(tenantA);
          const l1 = await createFolder(ana, site.id, "L1");
          const l2 = await createFolder(ana, site.id, "L2", l1.id);
          const l3 = await createFolder(ana, site.id, "L3", l2.id);
          const l4 = await createFolder(ana, site.id, "L4", l3.id);
          const l5 = await createFolder(ana, site.id, "L5", l4.id);

          const sixthCreate = await postCommand(ana, {
            action: "create",
            siteId: site.id,
            requestKey: randomUUID(),
            name: "L6",
            parentId: l5.id,
          });

          expect(sixthCreate.status).toBe(400);
          expect(sixthCreate.json).toMatchObject({ code: "max_depth" });

          const branchRoot = await createFolder(ana, site.id, "Branch");
          await createFolder(ana, site.id, "Branch child", branchRoot.id);

          const sixthMove = await postCommand(ana, {
            action: "moveFolder",
            siteId: site.id,
            requestKey: randomUUID(),
            folderId: branchRoot.id,
            targetParentId: l4.id,
            expectedRevision: branchRoot.revision,
          });

          expect(sixthMove.status).toBe(400);
          expect(sixthMove.json).toMatchObject({ code: "max_depth" });

          const validMove = await postCommand(ana, {
            action: "moveFolder",
            siteId: site.id,
            requestKey: randomUUID(),
            folderId: branchRoot.id,
            targetParentId: l3.id,
            expectedRevision: branchRoot.revision,
          });

          expect(validMove.status).toBe(200);
        });

        it("fails non-enumerating for foreign website, foreign organization and missing ids, and enforces DB composite FKs", async () => {
          const folderA2 = await createFolder(
            ana,
            siteA2.id,
            "Site Two Secret",
          );

          const folderB1 = await createFolder(carl, siteB1.id, "Org B Secret");
          const pageA1 = await s.page(tenantA, siteA1.id);
          const pageA2 = await s.page(tenantA, siteA2.id);
          const pageB1 = await s.page(tenantB, siteB1.id);
          const missingId = randomUUID();

          const missingPreview = await postCommand(ana, {
            action: "previewRemove",
            siteId: siteA1.id,
            folderId: missingId,
          });

          const wrongSitePreview = await postCommand(ana, {
            action: "previewRemove",
            siteId: siteA1.id,
            folderId: folderA2.id,
          });

          const wrongTenantPreview = await postCommand(ana, {
            action: "previewRemove",
            siteId: siteA1.id,
            folderId: folderB1.id,
          });

          expect(missingPreview.status).toBe(404);
          expect(wrongSitePreview).toEqual(missingPreview);
          expect(wrongTenantPreview).toEqual(missingPreview);

          const onA1 = { ...ana, selectedWebsite: siteA1.id };
          const foreignSiteRead = await getFolders(onA1, `siteId=${siteB1.id}`);
          const otherSiteRead = await getFolders(onA1, `siteId=${siteA2.id}`);
          const missingSiteRead = await getFolders(onA1, `siteId=${missingId}`);
          expect(foreignSiteRead.status).toBe(404);
          expect(foreignSiteRead.json).toEqual(missingSiteRead.json);
          expect(otherSiteRead.status).toBe(404);
          expect(otherSiteRead.json).toEqual(missingSiteRead.json);

          const otherSiteCreate = await postCommand(onA1, {
            action: "create",
            siteId: siteA2.id,
            requestKey: randomUUID(),
            name: "Other website",
            parentId: null,
          });

          expect(otherSiteCreate).toMatchObject({
            status: 409,
            refusal: "site_mismatch",
          });

          const otherSiteFolders = foldersStateSchema.parse(
            (await getFolders(ana, `siteId=${siteA2.id}`)).json,
          );

          expect(otherSiteFolders.folders.map(({ name }) => name)).toEqual([
            "Site Two Secret",
          ]);

          const moveWrongSiteFolder = await postCommand(ana, {
            action: "moveItems",
            siteId: siteA1.id,
            requestKey: randomUUID(),
            targetFolderId: folderA2.id,
            items: [{ pageId: pageA1.id, expectedFolderId: null }],
          });

          const moveWrongTenantFolder = await postCommand(ana, {
            action: "moveItems",
            siteId: siteA1.id,
            requestKey: randomUUID(),
            targetFolderId: folderB1.id,
            items: [{ pageId: pageA1.id, expectedFolderId: null }],
          });

          const moveMissingFolder = await postCommand(ana, {
            action: "moveItems",
            siteId: siteA1.id,
            requestKey: randomUUID(),
            targetFolderId: missingId,
            items: [{ pageId: pageA1.id, expectedFolderId: null }],
          });

          expect(moveMissingFolder.status).toBe(404);
          expect(moveWrongSiteFolder.json).toEqual(moveMissingFolder.json);
          expect(moveWrongTenantFolder.json).toEqual(moveMissingFolder.json);

          const targetA1 = await createFolder(ana, siteA1.id, "Valid Target");

          const moveWrongSitePage = await postCommand(ana, {
            action: "moveItems",
            siteId: siteA1.id,
            requestKey: randomUUID(),
            targetFolderId: targetA1.id,
            items: [{ pageId: pageA2.id, expectedFolderId: null }],
          });

          const moveWrongTenantPage = await postCommand(ana, {
            action: "moveItems",
            siteId: siteA1.id,
            requestKey: randomUUID(),
            targetFolderId: targetA1.id,
            items: [{ pageId: pageB1.id, expectedFolderId: null }],
          });

          const moveMissingPage = await postCommand(ana, {
            action: "moveItems",
            siteId: siteA1.id,
            requestKey: randomUUID(),
            targetFolderId: targetA1.id,
            items: [{ pageId: missingId, expectedFolderId: null }],
          });

          expect(moveMissingPage.status).toBe(404);
          expect(moveWrongSitePage.json).toEqual(moveMissingPage.json);
          expect(moveWrongTenantPage.json).toEqual(moveMissingPage.json);

          await expect(
            s.admin.query(
              "insert into cms.library_placements (tenant, site_id, locale, page_id, folder_id) values ($1, $2, 'en', $3, $4)",
              [tenantA, siteA1.id, pageA2.id, targetA1.id],
            ),
          ).rejects.toMatchObject({ code: "23503" });

          await expect(
            s.admin.query(
              "insert into cms.library_folders (tenant, site_id, locale, name, normalized_name, parent_id, revision) values ($1, $2, 'en', 'Cross', 'cross', $3, 1)",
              [tenantA, siteA1.id, folderA2.id],
            ),
          ).rejects.toMatchObject({ code: "23503" });
        });

        it("enforces stale-state CAS on rename, moveFolder, bulk moveItems (all or none) and remove", async () => {
          const site = await s.site(tenantA);
          const folderA = await createFolder(ana, site.id, "Folder A");
          const folderB = await createFolder(ana, site.id, "Folder B");
          const p1 = await s.page(tenantA, site.id);
          const p2 = await s.page(tenantA, site.id);
          const p3 = await s.page(tenantA, site.id);

          const renamed = await postCommand(ana, {
            action: "rename",
            siteId: site.id,
            requestKey: randomUUID(),
            folderId: folderA.id,
            name: "Folder A Renamed",
            expectedRevision: folderA.revision,
          });

          expect(renamed.status).toBe(200);

          const staleRename = await postCommand(ben, {
            action: "rename",
            siteId: site.id,
            requestKey: randomUUID(),
            folderId: folderA.id,
            name: "Stale Rename",
            expectedRevision: folderA.revision,
          });

          expect(staleRename.status).toBe(409);
          expect(staleRename.json).toMatchObject({ code: "stale_state" });

          const staleMoveFolder = await postCommand(ben, {
            action: "moveFolder",
            siteId: site.id,
            requestKey: randomUUID(),
            folderId: folderA.id,
            targetParentId: folderB.id,
            expectedRevision: folderA.revision,
          });

          expect(staleMoveFolder.status).toBe(409);
          expect(staleMoveFolder.json).toMatchObject({ code: "stale_state" });

          const moveP2 = await postCommand(ana, {
            action: "moveItems",
            siteId: site.id,
            requestKey: randomUUID(),
            targetFolderId: folderA.id,
            items: [{ pageId: p2.id, expectedFolderId: null }],
          });

          expect(moveP2.status).toBe(200);

          const staleBulk = await postCommand(ben, {
            action: "moveItems",
            siteId: site.id,
            requestKey: randomUUID(),
            targetFolderId: folderB.id,
            items: [
              { pageId: p1.id, expectedFolderId: null },
              { pageId: p2.id, expectedFolderId: null },
              { pageId: p3.id, expectedFolderId: null },
            ],
          });

          expect(staleBulk.status).toBe(409);
          expect(staleBulk.json).toMatchObject({
            code: "stale_state",
            stalePageIds: [p2.id],
          });

          const placementsAfterStale = await getFolders(
            ana,
            `siteId=${site.id}&pageIds=${p1.id},${p2.id},${p3.id}`,
          );

          expect(
            foldersStateSchema.parse(placementsAfterStale.json).placements,
          ).toEqual({
            [p1.id]: null,
            [p2.id]: folderA.id,
            [p3.id]: null,
          });
        });

        it("refuses REST, Local API, spoofed context and non-editor calls, and rejects non-ordinary pages", async () => {
          const site = await s.site(tenantA);
          const folder = await createFolder(ana, site.id, "Locked Direct");
          const page = await s.page(tenantA, site.id);

          const moved = await postCommand(ana, {
            action: "moveItems",
            siteId: site.id,
            requestKey: randomUUID(),
            targetFolderId: folder.id,
            items: [{ pageId: page.id, expectedFolderId: null }],
          });

          expect(moved.status).toBe(200);

          const placementRows = readRows(
            (
              await s.admin.query(
                "select id from cms.library_placements where page_id = $1",
                [page.id],
              )
            ).rows,
          );

          const placementId = readText(readColumn(placementRows[0], "id"));

          const onSite = { ...ana, selectedWebsite: site.id };

          for (const [slug, id] of [
            ["library-folders", folder.id],
            ["library-placements", placementId],
          ] as const) {
            for (const [surface, send, status] of [
              ["Web Studio", s.restAs, 404],
              ["Payload", s.providerRestAs, 403],
            ] as const) {
              expect(
                (await send(onSite, "GET", `/web-studio/api/${slug}`)).status,
                `${surface} GET ${slug}`,
              ).toBe(status);
              expect(
                (
                  await send(onSite, "POST", `/web-studio/api/${slug}`, {
                    site: site.id,
                    name: "Hack",
                    normalizedName: "hack",
                  })
                ).status,
                `${surface} POST ${slug}`,
              ).toBe(status);
              expect(
                (
                  await send(onSite, "PATCH", `/web-studio/api/${slug}/${id}`, {
                    name: "Hack",
                  })
                ).status,
                `${surface} PATCH ${slug}`,
              ).toBe(status);
              expect(
                (await send(onSite, "DELETE", `/web-studio/api/${slug}/${id}`))
                  .status,
                `${surface} DELETE ${slug}`,
              ).toBe(status);
            }

            const spoofReq = await s.reqFor(ana);
            spoofReq.context.webStudioFolderCommand = {};

            expect(
              (
                await s.settle(
                  s.payload.find({
                    collection: slug,
                    overrideAccess: false,
                    user: ana,
                    req: spoofReq,
                  }),
                )
              ).ok,
              `Local find ${slug}`,
            ).toBe(false);

            expect(
              (
                await s.settle(
                  s.payload.create({
                    collection: slug,
                    overrideAccess: false,
                    user: ana,
                    req: spoofReq,
                    data:
                      slug === "library-folders"
                        ? {
                            tenant: tenantA,
                            site: site.id,
                            locale: "en",
                            name: "Spoof",
                            normalizedName: "spoof",
                            revision: 1,
                          }
                        : {
                            tenant: tenantA,
                            site: site.id,
                            locale: "en",
                            page: page.id,
                            folder: folder.id,
                          },
                  }),
                )
              ).ok,
              `Local create ${slug}`,
            ).toBe(false);

            expect(
              (
                await s.settle(
                  s.payload.update({
                    collection: slug,
                    id,
                    overrideAccess: false,
                    user: ana,
                    req: spoofReq,
                    data:
                      slug === "library-folders"
                        ? { name: "Spoofed" }
                        : { folder: folder.id },
                  }),
                )
              ).ok,
              `Local update ${slug}`,
            ).toBe(false);

            expect(
              (
                await s.settle(
                  s.payload.delete({
                    collection: slug,
                    id,
                    overrideAccess: false,
                    user: ana,
                    req: spoofReq,
                  }),
                )
              ).ok,
              `Local delete ${slug}`,
            ).toBe(false);
          }

          const viewerRes = await postCommand(viewerA, {
            action: "create",
            siteId: site.id,
            requestKey: randomUUID(),
            name: "No Access",
            parentId: null,
          });

          expect([401, 403]).toContain(viewerRes.status);

          const donorRes = await s.restAs(
            onSite,
            "POST",
            "/web-studio/api/web-studio/folders",
            {
              action: "create",
              siteId: site.id,
              requestKey: randomUUID(),
              name: "Donor Attempt",
              parentId: null,
            },
            { asDonor: true },
          );

          expect(donorRes.status).toBe(403);

          const anonRes = await s.restAs(
            onSite,
            "POST",
            "/web-studio/api/web-studio/folders",
            {
              action: "create",
              siteId: site.id,
              requestKey: randomUUID(),
              name: "Anon Attempt",
              parentId: null,
            },
            { signedIn: false },
          );

          expect(anonRes.status).toBe(401);

          const missionarySlug = `worker-${randomUUID().slice(0, 8)}`;
          const missionaryRef = randomUUID();

          const missionaryPageRow = readRows(
            (
              await s.admin.query(
                `insert into cms.pages (tenant, site_id, family, title, slug, missionary_id)
                 values ($1, $2, 'missionary', 'Worker Profile', $3, $4)
                 returning id`,
                [tenantA, site.id, missionarySlug, missionaryRef],
              )
            ).rows,
          )[0];

          const missionaryPageId = readText(
            readColumn(missionaryPageRow, "id"),
          );

          await s.admin.query(
            `insert into cms._pages_v (parent_id, version_tenant, version_site_id, version_family, version_title, version_slug, version_missionary_id, version__status, latest)
             values ($1, $2, $3, 'missionary', 'Worker Profile', $4, $5, 'draft', true)`,
            [missionaryPageId, tenantA, site.id, missionarySlug, missionaryRef],
          );

          const projectSlug = `project-${randomUUID().slice(0, 8)}`;
          const projectRef = randomUUID();

          const projectPageRow = readRows(
            (
              await s.admin.query(
                `insert into cms.pages (tenant, site_id, family, title, slug, fund_id)
                 values ($1, $2, 'project', 'Project Profile', $3, $4)
                 returning id`,
                [tenantA, site.id, projectSlug, projectRef],
              )
            ).rows,
          )[0];

          const projectPageId = readText(readColumn(projectPageRow, "id"));

          await s.admin.query(
            `insert into cms._pages_v (parent_id, version_tenant, version_site_id, version_family, version_title, version_slug, version_fund_id, version__status, latest)
             values ($1, $2, $3, 'project', 'Project Profile', $4, $5, 'draft', true)`,
            [projectPageId, tenantA, site.id, projectSlug, projectRef],
          );

          for (const ineligibleId of [missionaryPageId, projectPageId]) {
            const ineligibleMove = await postCommand(ana, {
              action: "moveItems",
              siteId: site.id,
              requestKey: randomUUID(),
              targetFolderId: folder.id,
              items: [{ pageId: ineligibleId, expectedFolderId: null }],
            });

            expect(ineligibleMove.status).toBe(400);
            expect(ineligibleMove.json).toMatchObject({
              code: "ineligible_family",
            });
          }

          await expect(
            s.admin.query("delete from cms.library_folders where id = $1", [
              folder.id,
            ]),
          ).rejects.toMatchObject({ code: "23503" });

          await s.service.serviceDelete(s.payload, {
            collection: "pages",
            id: page.id,
          });

          const remainingPlacements = await s.admin.query(
            "select id from cms.library_placements where page_id = $1",
            [page.id],
          );

          expect(remainingPlacements.rows).toHaveLength(0);
        });

        it("keeps audit append-only and privacy-safe, and creates pages inside an open folder atomically", async () => {
          const site = await s.site(tenantA);
          const secretName = "Confidential Country Plan";
          const folder = await createFolder(ana, site.id, secretName);

          const auditRows = (
            await s.admin.query(
              "select * from cms.library_folder_audit where folder_id = $1",
              [folder.id],
            )
          ).rows;

          expect(auditRows).toHaveLength(1);
          expect(auditRows[0]).toMatchObject({
            action: "create",
            app_profile: CAPACITY_PROFILE.version,
          });
          expect(JSON.stringify(auditRows)).not.toContain(secretName);

          const receiptRows = (
            await s.admin.query(
              "select * from cms.save_receipts where document_id = $1",
              [folder.id],
            )
          ).rows;

          expect(receiptRows).toHaveLength(1);
          expect(JSON.stringify(receiptRows)).not.toContain(secretName);

          await expect(
            s.payload.db.pool.query(
              "update cms.library_folder_audit set item_count = 99 where folder_id = $1",
              [folder.id],
            ),
          ).rejects.toMatchObject({ code: "42501" });

          await expect(
            s.payload.db.pool.query(
              "delete from cms.library_folder_audit where folder_id = $1",
              [folder.id],
            ),
          ).rejects.toMatchObject({ code: "42501" });

          for (const role of ["anon", "authenticated", "service_role"]) {
            const access = await s.admin.query(
              "select has_table_privilege($1, 'cms.library_folder_audit', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as access",
              [role],
            );

            expect(access.rows).toEqual([{ access: false }]);
          }

          const onSite = { ...ana, selectedWebsite: site.id };

          const createdInFolder = await s.restAs(
            onSite,
            "POST",
            "/web-studio/api/web-studio/create-from-template",
            {
              starterKey: "standard",
              site: site.id,
              title: "Started Inside Folder",
              slug: `inside-${randomUUID().slice(0, 8)}`,
              family: "standard",
              folderId: folder.id,
            },
          );

          expect(
            createdInFolder.status,
            JSON.stringify(createdInFolder.json),
          ).toBe(200);

          const createdId = readText(readColumn(createdInFolder.json, "id"));
          s.created.push(["pages", createdId]);

          const state = foldersStateSchema.parse(
            (await getFolders(ana, `siteId=${site.id}&pageId=${createdId}`))
              .json,
          );

          expect(state.placements[createdId]).toBe(folder.id);

          const missingSlug = `missing-${randomUUID().slice(0, 8)}`;

          const failedCreate = await s.restAs(
            onSite,
            "POST",
            "/web-studio/api/web-studio/create-from-template",
            {
              starterKey: "standard",
              site: site.id,
              title: "Rolled Back Page",
              slug: missingSlug,
              family: "standard",
              folderId: randomUUID(),
            },
          );

          expect(failedCreate.status).toBe(404);

          const leakedPages = await s.admin.query(
            "select id from cms.pages where site_id = $1 and slug = $2",
            [site.id, missingSlug],
          );

          expect(leakedPages.rows).toHaveLength(0);
        });
      });

      describe("proof-02: removal atomicity, failpoints, stale preview, replay and concurrency", () => {
        it("removes empty, top-level and nested folders while preserving all items and deeper descendants, and blocks collisions", async () => {
          const site = await s.site(tenantA);
          const empty = await createFolder(ana, site.id, "Empty");

          const emptyPreview = previewResponseSchema.parse(
            (
              await postCommand(ana, {
                action: "previewRemove",
                siteId: site.id,
                folderId: empty.id,
              })
            ).json,
          );

          expect(emptyPreview.itemCount).toBe(0);
          expect(emptyPreview.childFolderCount).toBe(0);
          expect(emptyPreview.canRemove).toBe(true);

          const removeEmpty = await postCommand(ana, {
            action: "remove",
            siteId: site.id,
            requestKey: randomUUID(),
            folderId: empty.id,
            expectedRevision: emptyPreview.folder.revision,
            expectedGeneration: emptyPreview.generation,
            expectedConsequenceDigest: emptyPreview.consequenceDigest,
          });

          expect(removeEmpty.status).toBe(200);

          const year = await createFolder(ana, site.id, "2027");

          const campaign = await createFolder(
            ana,
            site.id,
            "Campaign",
            year.id,
          );

          const sub = await createFolder(ana, site.id, "Updates", campaign.id);
          const leaf = await createFolder(ana, site.id, "Drafts", sub.id);

          const collisionSibling = await createFolder(
            ana,
            site.id,
            "UPDATES",
            year.id,
          );

          const pCampaign = await s.page(tenantA, site.id);
          const pLeaf = await s.page(tenantA, site.id);

          await postCommand(ana, {
            action: "moveItems",
            siteId: site.id,
            requestKey: randomUUID(),
            targetFolderId: campaign.id,
            items: [{ pageId: pCampaign.id, expectedFolderId: null }],
          });

          await postCommand(ana, {
            action: "moveItems",
            siteId: site.id,
            requestKey: randomUUID(),
            targetFolderId: leaf.id,
            items: [{ pageId: pLeaf.id, expectedFolderId: null }],
          });

          const collidingPreview = previewResponseSchema.parse(
            (
              await postCommand(ana, {
                action: "previewRemove",
                siteId: site.id,
                folderId: campaign.id,
              })
            ).json,
          );

          expect(collidingPreview.canRemove).toBe(false);
          expect(collidingPreview.collisions).toEqual([
            {
              childFolderId: sub.id,
              childName: "Updates",
              existingFolderId: collisionSibling.id,
              existingName: "UPDATES",
            },
          ]);

          const blockedRemove = await postCommand(ana, {
            action: "remove",
            siteId: site.id,
            requestKey: randomUUID(),
            folderId: campaign.id,
            expectedRevision: collidingPreview.folder.revision,
            expectedGeneration: collidingPreview.generation,
            expectedConsequenceDigest: collidingPreview.consequenceDigest,
          });

          expect(blockedRemove.status).toBe(409);
          expect(blockedRemove.json).toMatchObject({
            code: "remove_collision",
          });

          await postCommand(ana, {
            action: "rename",
            siteId: site.id,
            requestKey: randomUUID(),
            folderId: collisionSibling.id,
            name: "Archive Updates",
            expectedRevision: collisionSibling.revision,
          });

          const middlePreview = previewResponseSchema.parse(
            (
              await postCommand(ana, {
                action: "previewRemove",
                siteId: site.id,
                folderId: campaign.id,
              })
            ).json,
          );

          expect(middlePreview.canRemove).toBe(true);
          expect(middlePreview.destination).toEqual({
            id: year.id,
            name: "2027",
          });
          expect(middlePreview.itemCount).toBe(1);
          expect(middlePreview.childFolderCount).toBe(1);

          const middleRemoveKey = randomUUID();

          const removeMiddle = await postCommand(ana, {
            action: "remove",
            siteId: site.id,
            requestKey: middleRemoveKey,
            folderId: campaign.id,
            expectedRevision: middlePreview.folder.revision,
            expectedGeneration: middlePreview.generation,
            expectedConsequenceDigest: middlePreview.consequenceDigest,
          });

          expect(removeMiddle.status).toBe(200);
          expect(removeMiddle.json).toMatchObject({
            action: "remove",
            removedFolderId: campaign.id,
            destinationFolderId: year.id,
            movedItemCount: 1,
            liftedFolderCount: 1,
          });

          const replayMiddle = await postCommand(ana, {
            action: "remove",
            siteId: site.id,
            requestKey: middleRemoveKey,
            folderId: campaign.id,
            expectedRevision: middlePreview.folder.revision,
            expectedGeneration: middlePreview.generation,
            expectedConsequenceDigest: middlePreview.consequenceDigest,
          });

          expect(replayMiddle.status).toBe(200);
          expect(replayMiddle.json).toEqual(removeMiddle.json);

          const wrongActorReplay = await postCommand(ben, {
            action: "remove",
            siteId: site.id,
            requestKey: middleRemoveKey,
            folderId: campaign.id,
            expectedRevision: middlePreview.folder.revision,
            expectedGeneration: middlePreview.generation,
            expectedConsequenceDigest: middlePreview.consequenceDigest,
          });

          expect(wrongActorReplay.status).toBe(409);
          expect(wrongActorReplay.json).toMatchObject({
            code: "save_key_used",
          });

          const afterMiddle = foldersStateSchema.parse(
            (
              await getFolders(
                ana,
                `siteId=${site.id}&pageIds=${pCampaign.id},${pLeaf.id}`,
              )
            ).json,
          );

          expect(afterMiddle.folders.map((entry) => entry.id)).not.toContain(
            campaign.id,
          );
          expect(
            afterMiddle.folders.find((entry) => entry.id === sub.id)?.parentId,
          ).toBe(year.id);
          expect(
            afterMiddle.folders.find((entry) => entry.id === leaf.id)?.parentId,
          ).toBe(sub.id);
          expect(afterMiddle.placements[pCampaign.id]).toBe(year.id);
          expect(afterMiddle.placements[pLeaf.id]).toBe(leaf.id);

          const rootPreview = previewResponseSchema.parse(
            (
              await postCommand(ana, {
                action: "previewRemove",
                siteId: site.id,
                folderId: year.id,
              })
            ).json,
          );

          expect(rootPreview.destination).toEqual({ id: null, name: null });
          expect(rootPreview.itemCount).toBe(1);
          expect(rootPreview.childFolderCount).toBe(2);

          const removeRoot = await postCommand(ana, {
            action: "remove",
            siteId: site.id,
            requestKey: randomUUID(),
            folderId: year.id,
            expectedRevision: rootPreview.folder.revision,
            expectedGeneration: rootPreview.generation,
            expectedConsequenceDigest: rootPreview.consequenceDigest,
          });

          expect(removeRoot.status).toBe(200);

          const afterRoot = foldersStateSchema.parse(
            (
              await getFolders(
                ana,
                `siteId=${site.id}&pageIds=${pCampaign.id},${pLeaf.id}`,
              )
            ).json,
          );

          expect(afterRoot.placements[pCampaign.id]).toBeNull();
          expect(afterRoot.placements[pLeaf.id]).toBe(leaf.id);
          expect(
            afterRoot.folders.find((entry) => entry.id === sub.id)?.parentId,
          ).toBeNull();
          expect(
            afterRoot.folders.find((entry) => entry.id === leaf.id)?.parentId,
          ).toBe(sub.id);
        });

        it("removes a folder whose subfolder has its name, at the top and inside another folder", async () => {
          const site = await s.site(tenantA);
          const around = await createFolder(ana, site.id, "Archive");

          for (const destination of [null, around.id]) {
            const outer = await createFolder(ana, site.id, "News", destination);

            const inner = await createFolder(ana, site.id, "NEWS", outer.id);
            const other = await createFolder(ana, site.id, "Events", outer.id);
            const page = await s.page(tenantA, site.id);

            const filed = await movePages(ana, site.id, {
              ids: [page.id],
              from: null,
              to: outer.id,
            });

            expect(filed.status).toBe(200);

            const preview = await previewRemoval(ana, site.id, outer.id);

            expect(preview).toMatchObject({
              canRemove: true,
              collisions: [],
              destination: { id: destination },
            });

            const removed = await removePreviewed(ana, preview);

            expect(removed.status, JSON.stringify(removed.json)).toBe(200);
            expect(removed.json).toMatchObject({
              removedFolderId: outer.id,
              destinationFolderId: destination,
              movedItemCount: 1,
              liftedFolderCount: 2,
            });

            const after = foldersStateSchema.parse(
              (await getFolders(ana, `siteId=${site.id}&pageIds=${page.id}`))
                .json,
            );

            expect(after.folders.map(({ id }) => id)).not.toContain(outer.id);
            expect(after.placements[page.id]).toBe(destination);

            for (const [folder, name] of [
              [inner, "NEWS"],
              [other, "Events"],
            ] as const) {
              expect(
                after.folders.find(({ id }) => id === folder.id),
              ).toMatchObject({
                name,
                parentId: destination,
                revision: folder.revision + 1,
              });
            }

            const again = await postCommand(ana, {
              action: "create",
              siteId: site.id,
              requestKey: randomUUID(),
              name: "News",
              parentId: destination,
            });

            expect(again.status).toBe(409);
          }
        });

        it("rolls back completely when an error is planted after each write, detects mid-preview moves and serializes two removers", async () => {
          const site = await s.site(tenantA);
          const parent = await createFolder(ana, site.id, "Parent");
          const target = await createFolder(ana, site.id, "Target", parent.id);
          const child = await createFolder(ana, site.id, "Child", target.id);
          const page = await s.page(tenantA, site.id);
          const extra = await s.page(tenantA, site.id);

          await postCommand(ana, {
            action: "moveItems",
            siteId: site.id,
            requestKey: randomUUID(),
            targetFolderId: target.id,
            items: [{ pageId: page.id, expectedFolderId: null }],
          });

          const snapshot = async () => ({
            folders: (
              await s.admin.query(
                "select id, parent_id, name, normalized_name, revision, updated_at from cms.library_folders where site_id = $1 order by id",
                [site.id],
              )
            ).rows,
            placements: (
              await s.admin.query(
                "select page_id, folder_id from cms.library_placements where site_id = $1 order by page_id",
                [site.id],
              )
            ).rows,
            audits: (
              await s.admin.query(
                "select id from cms.library_folder_audit where site_id = $1",
                [site.id],
              )
            ).rows.length,
            receipts: (
              await s.admin.query(
                "select save_key from cms.save_receipts where tenant = $1",
                [tenantA],
              )
            ).rows.length,
          });

          const preview = previewResponseSchema.parse(
            (
              await postCommand(ana, {
                action: "previewRemove",
                siteId: site.id,
                folderId: target.id,
              })
            ).json,
          );

          const beforeFailpoints = await snapshot();

          const failpoints = [
            {
              name: "after placement update",
              table: "cms.library_placements",
              timing: "AFTER UPDATE",
            },
            {
              name: "after the folder gives up its name",
              table: "cms.library_folders",
              timing: "AFTER UPDATE OF normalized_name",
            },
            {
              name: "after child folder reparent",
              table: "cms.library_folders",
              timing: "AFTER UPDATE OF parent_id",
            },
            {
              name: "after folder delete",
              table: "cms.library_folders",
              timing: "AFTER DELETE",
            },
            {
              name: "on audit insert",
              table: "cms.library_folder_audit",
              timing: "BEFORE INSERT",
            },
            {
              name: "on receipt insert",
              table: "cms.save_receipts",
              timing: "BEFORE INSERT",
            },
          ] as const;

          for (const point of failpoints) {
            const fnName = `cms.al1376_failpoint_${randomUUID().replaceAll("-", "_")}`;
            const trigName = `al1376_trig_${randomUUID().replaceAll("-", "_")}`;

            await s.owner.query(
              `CREATE FUNCTION ${fnName}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'planted failure'; END; $$`,
            );
            await s.owner.query(
              `CREATE TRIGGER ${trigName} ${point.timing} ON ${point.table} FOR EACH ROW EXECUTE FUNCTION ${fnName}()`,
            );

            try {
              const failed = await postCommand(ana, {
                action: "remove",
                siteId: site.id,
                requestKey: randomUUID(),
                folderId: target.id,
                expectedRevision: preview.folder.revision,
                expectedGeneration: preview.generation,
                expectedConsequenceDigest: preview.consequenceDigest,
              });

              expect(failed.status, point.name).toBe(500);
            } finally {
              await s.owner.query(
                `DROP TRIGGER IF EXISTS ${trigName} ON ${point.table}`,
              );
              await s.owner.query(`DROP FUNCTION IF EXISTS ${fnName}()`);
            }

            await expect(snapshot(), point.name).resolves.toEqual(
              beforeFailpoints,
            );
          }

          await postCommand(ben, {
            action: "moveItems",
            siteId: site.id,
            requestKey: randomUUID(),
            targetFolderId: target.id,
            items: [{ pageId: extra.id, expectedFolderId: null }],
          });

          const staleRemove = await postCommand(ana, {
            action: "remove",
            siteId: site.id,
            requestKey: randomUUID(),
            folderId: target.id,
            expectedRevision: preview.folder.revision,
            expectedGeneration: preview.generation,
            expectedConsequenceDigest: preview.consequenceDigest,
          });

          expect(staleRemove.status).toBe(409);
          expect(staleRemove.json).toMatchObject({
            code: "consequence_changed",
            preview: { itemCount: 2, childFolderCount: 1 },
          });

          const refreshedPreview = z
            .object({
              preview: z.object({
                generation: z.guid(),
                folder: z.object({ revision: z.number() }),
                consequenceDigest: z.string(),
              }),
            })
            .parse(staleRemove.json).preview;

          const [firstRemover, secondRemover] = await Promise.all([
            postCommand(ana, {
              action: "remove",
              siteId: site.id,
              requestKey: randomUUID(),
              folderId: target.id,
              expectedRevision: refreshedPreview.folder.revision,
              expectedGeneration: refreshedPreview.generation,
              expectedConsequenceDigest: refreshedPreview.consequenceDigest,
            }),
            postCommand(ben, {
              action: "remove",
              siteId: site.id,
              requestKey: randomUUID(),
              folderId: target.id,
              expectedRevision: refreshedPreview.folder.revision,
              expectedGeneration: refreshedPreview.generation,
              expectedConsequenceDigest: refreshedPreview.consequenceDigest,
            }),
          ]);

          expect(
            [firstRemover.status, secondRemover.status].sort((x, y) => x - y),
          ).toEqual([200, 404]);

          const finalState = foldersStateSchema.parse(
            (
              await getFolders(
                ana,
                `siteId=${site.id}&pageIds=${page.id},${extra.id}`,
              )
            ).json,
          );

          expect(finalState.placements[page.id]).toBe(parent.id);
          expect(finalState.placements[extra.id]).toBe(parent.id);
          expect(
            finalState.folders.find((entry) => entry.id === child.id)?.parentId,
          ).toBe(parent.id);
        });
      });

      describe("proof-03: zero public, editorial, version, chronology or menu bytes change", () => {
        it("leaves draft and live pages, versions, releases, heads, menus and public reader output byte-for-byte identical", async () => {
          const ids = admissionIds();
          await s.admin.query("begin");

          try {
            await seedAdmission(s.admin, ids);
            await s.admin.query("commit");
          } catch (error) {
            await s.admin.query("rollback");
            throw error;
          }

          const pubTenant = ids.TA;
          const pubTenants = [ids.TA, ids.TS, ids.TB];
          const pubSiteId = ids.sites.a;
          const pubHost = ids.hosts.a;
          const pubEditor = await s.person(pubTenant);
          await s.site(pubTenant, pubSiteId);

          const livePage = await s.page(pubTenant, pubSiteId, {
            title: "About Ministry",
            slug: "about-ministry",
            summary: "Who we are",
            layout: [
              {
                blockType: "rich-text",
                body: {
                  root: {
                    type: "root",
                    children: [
                      {
                        type: "paragraph",
                        children: [
                          {
                            type: "text",
                            text: "Public story text.",
                            detail: 0,
                            format: 0,
                            mode: "normal",
                            style: "",
                            version: 1,
                          },
                        ],
                        direction: null,
                        format: "",
                        indent: 0,
                        textFormat: 0,
                        textStyle: "",
                        version: 1,
                      },
                    ],
                    direction: null,
                    format: "",
                    indent: 0,
                    version: 1,
                  },
                },
              },
            ],
          });

          await s.admin.query(
            `insert into public.site_release_heads
               (tenant_id, site_id, doc_kind, doc_id, locale, path, status, withdrawal_cause)
             values ($1, $2, 'page', $3, 'en', $4, 'withdrawn', 'manual')`,
            [pubTenant, pubSiteId, livePage.id, LIVE_PATH],
          );

          const liveRelease = await insertRelease(s.admin, ids, {
            tenant: pubTenant,
            site: pubSiteId,
            path: LIVE_PATH,
            pageId: livePage.id,
            kind: "page",
            body: { title: "About Ministry" },
          });

          const draftPage = await s.page(pubTenant, pubSiteId, {
            title: "Draft Campaign",
            slug: "draft-campaign",
            family: "article",
            articleDate: "2026-12-28",
          });

          const menu = await s.navigation(pubTenant, pubSiteId, [
            { label: "About", page: livePage.id },
          ]);

          const captureAll = async () => {
            const pagesRows = (
              await s.admin.query(
                "select * from cms.pages where id = any($1::uuid[]) order by id",
                [[livePage.id, draftPage.id]],
              )
            ).rows;

            const versionsRows = (
              await s.admin.query(
                "select * from cms._pages_v where parent_id = any($1::uuid[]) order by id",
                [[livePage.id, draftPage.id]],
              )
            ).rows;

            const navRows = (
              await s.admin.query(
                "select * from cms.navigation where id = $1",
                [menu.id],
              )
            ).rows;

            const intentsCount = (
              await s.admin.query(
                "select count(*)::int as n from public.publish_intents where tenant_id = $1",
                [pubTenant],
              )
            ).rows;

            const releasesRows = (
              await s.admin.query(
                "select id, doc_kind, path, body, content_digest from public.site_releases where tenant_id = $1 order by id",
                [pubTenant],
              )
            ).rows;

            const headsRows = (
              await s.admin.query(
                "select * from public.site_release_heads where tenant_id = $1 order by id",
                [pubTenant],
              )
            ).rows;

            const [liveDoc] = await s.service.serviceFind(s.payload, {
              collection: "pages",
              draft: true,
              where: { id: { equals: livePage.id } },
            });

            const [navDoc] = await s.service.serviceFind(s.payload, {
              collection: "navigation",
              where: { id: { equals: menu.id } },
            });

            const serializedPage = liveDoc
              ? serializePageForPublish(liveDoc, {
                  mediaAltById: new Map(),
                  sitePagePaths: new Map([[livePage.id, LIVE_PATH]]),
                })
              : null;

            const serializedNav = navDoc
              ? serializeNavigationForPublish(
                  navDoc,
                  new Map([[livePage.id, LIVE_PATH]]),
                )
              : null;

            await s.admin.query("begin");
            let publicPage: unknown[];
            let publicSite: unknown[];

            try {
              await s.admin.query("set local role anon");
              publicPage = (
                await s.admin.query(
                  "select * from public.read_public_release($1, $2, $3)",
                  [pubHost, LIVE_PATH, liveRelease],
                )
              ).rows;
              publicSite = (
                await s.admin.query(
                  "select * from public.read_public_site($1)",
                  [pubHost],
                )
              ).rows;
            } finally {
              await s.admin.query("rollback");
            }

            expect(publicPage).toEqual([{ body: { title: "About Ministry" } }]);
            expect(publicSite).toHaveLength(1);

            return JSON.stringify({
              pagesRows,
              versionsRows,
              navRows,
              intentsCount,
              releasesRows,
              headsRows,
              serializedPage,
              serializedNav,
              publicPage,
              publicSite,
            });
          };

          const foldersOfBoth = async () =>
            readRows(
              (
                await s.admin.query(
                  "select folder_id from cms.library_placements where page_id = any($1::uuid[])",
                  [[livePage.id, draftPage.id]],
                )
              ).rows,
            ).map((row) => row.folder_id);

          try {
            const baseline = await captureAll();

            const f1 = await createFolder(
              pubEditor,
              pubSiteId,
              "Private Campaign Folder",
            );

            await expect(captureAll()).resolves.toBe(baseline);

            const f2 = await createFolder(
              pubEditor,
              pubSiteId,
              "Private Subfolder",
              f1.id,
            );

            await expect(captureAll()).resolves.toBe(baseline);

            const movedPages = await postCommand(pubEditor, {
              action: "moveItems",
              siteId: pubSiteId,
              requestKey: randomUUID(),
              targetFolderId: f2.id,
              items: [
                { pageId: livePage.id, expectedFolderId: null },
                { pageId: draftPage.id, expectedFolderId: null },
              ],
            });

            expect(movedPages.status, JSON.stringify(movedPages.json)).toBe(
              200,
            );
            await expect(foldersOfBoth()).resolves.toEqual([f2.id, f2.id]);
            await expect(captureAll()).resolves.toBe(baseline);

            const renamed = await postCommand(pubEditor, {
              action: "rename",
              siteId: pubSiteId,
              requestKey: randomUUID(),
              folderId: f2.id,
              name: "Renamed Secret Folder",
              expectedRevision: f2.revision,
            });

            expect(renamed.status).toBe(200);
            await expect(captureAll()).resolves.toBe(baseline);

            const f3 = await createFolder(pubEditor, pubSiteId, "Other Root");

            const movedFolder = await postCommand(pubEditor, {
              action: "moveFolder",
              siteId: pubSiteId,
              requestKey: randomUUID(),
              folderId: f2.id,
              targetParentId: f3.id,
              expectedRevision: f2.revision + 1,
            });

            expect(movedFolder.status).toBe(200);
            await expect(captureAll()).resolves.toBe(baseline);

            const preview = previewResponseSchema.parse(
              (
                await postCommand(pubEditor, {
                  action: "previewRemove",
                  siteId: pubSiteId,
                  folderId: f2.id,
                })
              ).json,
            );

            const removed = await postCommand(pubEditor, {
              action: "remove",
              siteId: pubSiteId,
              requestKey: randomUUID(),
              folderId: f2.id,
              expectedRevision: preview.folder.revision,
              expectedGeneration: preview.generation,
              expectedConsequenceDigest: preview.consequenceDigest,
            });

            expect(removed.status).toBe(200);
            await expect(foldersOfBoth()).resolves.toEqual([f3.id, f3.id]);

            const afterAllOps = await captureAll();
            expect(afterAllOps).toBe(baseline);
            expect(afterAllOps).not.toContain("Private Campaign Folder");
            expect(afterAllOps).not.toContain("Renamed Secret Folder");
            expect(afterAllOps).not.toContain(f1.id);
            expect(afterAllOps).not.toContain(f2.id);
          } finally {
            await clearLibrary(s, [pubTenant]);

            for (const table of ADMISSION_TABLES) {
              await s.admin.query(
                `delete from public.${table} where tenant_id = any($1::uuid[])`,
                [pubTenants],
              );
            }

            await s.admin.query(
              "delete from public.tenants where id = any($1::uuid[])",
              [pubTenants],
            );
            await s.admin.query("delete from auth.users where id = $1", [
              ids.user,
            ]);
          }
        });
      });
    },
  );
});
