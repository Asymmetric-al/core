import "next/dist/server/node-environment-baseline";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { pagesBaseFilter } from "../../../../apps/admin/src/cms/folders/base-filter";
import { readRowId } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import {
  clearLibrary,
  folderCommands,
  foldersStateSchema,
  holdFolderTree,
  placesOf,
  seedPages,
} from "./library-folders-harness";

import type { CmsStack, Doc, Person } from "./cms-harness";

const ORDINARY = { family: { in: ["standard", "article"] } };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1376 what keeps folders right behind the screens (real stack)",
  { timeout: 120_000 },
  () => {
    let cms: CmsStack;
    let editor: Person;
    let stranger: Person;
    let site: Doc;
    let secondSite: Doc;
    let foreignSite: Doc;
    const tenant = randomUUID();
    const foreignTenant = randomUUID();
    const folders = folderCommands(() => cms);

    beforeAll(async () => {
      cms = await bootCmsStack();
      editor = await cms.person(tenant);
      stranger = await cms.person(foreignTenant);
      site = await cms.site(tenant);
      secondSite = await cms.site(tenant);
      foreignSite = await cms.site(foreignTenant);
    }, 120_000);

    afterAll(async () => {
      await clearLibrary(cms, [tenant, foreignTenant]);
      await cms.cleanup();
    }, 60_000);

    const seed = async (count: number, folderId: string | null) =>
      await seedPages(
        cms,
        { tenantId: tenant, siteId: site.id },
        count,
        folderId,
      );

    it("answers a repeated move with the first answer and leaves the pages where a later move put them", async () => {
      const first = await folders.create(editor, site.id, `A ${randomUUID()}`);
      const second = await folders.create(editor, site.id, `B ${randomUUID()}`);
      const ids = await seed(2, null);
      const requestKey = randomUUID();

      const expectedGeneration = foldersStateSchema.parse(
        (await folders.read(editor, `siteId=${site.id}`)).json,
      ).generation;

      const fileInFirst = async () =>
        await folders.move(editor, site.id, {
          ids,
          from: null,
          to: first.id,
          requestKey,
          expectedGeneration,
        });

      const moved = await fileInFirst();

      expect(moved).toMatchObject({ status: 200, json: { movedCount: 2 } });
      await expect(
        folders.move(editor, site.id, { ids, from: first.id, to: second.id }),
      ).resolves.toMatchObject({ status: 200 });

      await expect(fileInFirst()).resolves.toEqual(moved);

      const latest = foldersStateSchema.parse(
        (await folders.read(editor, `siteId=${site.id}`)).json,
      );

      await expect(
        folders.move(editor, site.id, {
          ids,
          from: null,
          to: first.id,
          requestKey,
          expectedGeneration: latest.generation,
        }),
      ).resolves.toMatchObject({
        status: 409,
        json: { code: "save_key_used" },
      });
      await expect(placesOf(cms, ids)).resolves.toEqual([
        { folder: second.id, n: 2 },
      ]);
    });

    const clearPlaces = async () =>
      await cms.admin.query(
        "delete from cms.library_placements where tenant = any($1::text[])",
        [[tenant, foreignTenant]],
      );

    it("narrows the list to one organization and one website", async () => {
      const folder = await folders.create(editor, site.id, `C ${randomUUID()}`);

      const foreign = await folders.create(
        stranger,
        foreignSite.id,
        `D ${randomUUID()}`,
      );

      await clearPlaces();
      const [filed = ""] = await seed(1, folder.id);

      await seedPages(
        cms,
        { tenantId: foreignTenant, siteId: foreignSite.id },
        1,
        foreign.id,
      );

      const filterFor = async (query: { folder: string; site?: string }) => {
        const req = await cms.reqFor(editor);
        req.query = query;

        return await pagesBaseFilter({
          req,
          limit: 10,
          page: 1,
          sort: "-updatedAt",
        });
      };

      const openFolder = {
        and: [{ site: { equals: site.id } }, ORDINARY, { id: { in: [filed] } }],
      };

      await expect(
        filterFor({ folder: folder.id, site: site.id }),
      ).resolves.toEqual(openFolder);
      await expect(filterFor({ folder: folder.id })).resolves.toEqual(
        openFolder,
      );

      await expect(
        filterFor({ folder: "unfiled", site: site.id }),
      ).resolves.toEqual({
        and: [
          ORDINARY,
          { site: { equals: site.id } },
          { id: { not_in: [filed] } },
        ],
      });
      await expect(
        filterFor({ folder: "unfiled", site: secondSite.id }),
      ).resolves.toEqual({
        and: [ORDINARY, { site: { equals: secondSite.id } }],
      });
      await expect(filterFor({ folder: "unfiled" })).resolves.toEqual({
        and: [ORDINARY, { id: { not_in: [filed] } }],
      });

      for (const query of [
        { folder: folder.id, site: secondSite.id },
        { folder: foreign.id },
        { folder: foreign.id, site: foreignSite.id },
      ]) {
        await expect(filterFor(query)).resolves.toBeNull();
      }
    });

    it("refuses the mark of a command as soon as the command is over", async () => {
      const find = cms.payload.find.bind(cms.payload);
      const marks: unknown[] = [];

      const spy = vi
        .spyOn(cms.payload, "find")
        .mockImplementation(async (options) => {
          if (options.collection === "library-folders") {
            marks.push(options.req?.context?.webStudioFolderCommand);
          }

          return await find(options);
        });

      try {
        await folders.create(editor, site.id, `E ${randomUUID()}`);
      } finally {
        spy.mockRestore();
      }

      const [mark] = marks;
      const req = await cms.reqFor(editor);
      req.context.webStudioFolderCommand = mark;

      expect(mark).toBeTypeOf("object");

      for (const collection of [
        "library-folders",
        "library-placements",
      ] as const) {
        const late = await cms.settle(
          cms.payload.find({
            collection,
            overrideAccess: false,
            user: editor,
            req,
          }),
        );

        expect(late.ok, collection).toBe(false);
      }
    });

    it("puts a new page into a folder only when the change before it is done", async () => {
      const folder = await folders.create(editor, site.id, `F ${randomUUID()}`);

      const made = await holdFolderTree(
        cms,
        { tenantId: tenant, siteId: site.id },
        1,
        async () =>
          await cms.restAs(
            { ...editor, selectedWebsite: site.id },
            "POST",
            "/web-studio/api/web-studio/create-from-template",
            {
              starterKey: "standard",
              site: site.id,
              title: "Waits for the folder",
              slug: `waits-${randomUUID().slice(0, 8)}`,
              family: "standard",
              folderId: folder.id,
            },
          ),
      );

      expect(made.status, JSON.stringify(made.json)).toBe(200);
      await expect(placesOf(cms, [readRowId(made.json)])).resolves.toEqual([
        { folder: folder.id, n: 1 },
      ]);
    });
  },
);
