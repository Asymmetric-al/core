import "next/dist/server/node-environment-baseline";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { pagesBaseFilter } from "../../../../apps/admin/src/cms/folders/base-filter";
import { readRowId, readRows } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import {
  clearLibrary,
  countQueries,
  folderCommands,
  foldersStateSchema,
  seedPages,
} from "./library-folders-harness";

import type { CmsStack, Person } from "./cms-harness";

type Library = {
  siteId: string;
  folderIds: string[];
  filedInFirst: number;
  unfiled: number;
};

type LibrarySize = { folders: number; filed: number; unfiled: number };

const SMALL: LibrarySize = { folders: 10, filed: 20, unfiled: 5 };
const LARGE: LibrarySize = { folders: 300, filed: 1900, unfiled: 100 };

const planRowSchema = z.object({ "QUERY PLAN": z.json() });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1376 a library of 300 folders and 2,000 pages (real stack)",
  { timeout: 120_000 },
  () => {
    let cms: CmsStack;
    let editor: Person;
    let small: Library;
    let large: Library;
    const tenant = randomUUID();
    const folders = folderCommands(() => cms);

    const seedLibrary = async (size: LibrarySize): Promise<Library> => {
      const { id: siteId } = await cms.site(tenant);
      const scope = { tenantId: tenant, siteId };

      const { rows } = await cms.admin.query(
        `insert into cms.library_folders (tenant, site_id, locale, name, normalized_name, revision)
         select $1, $2, 'en', 'Folder ' || g::text, 'folder ' || g::text, 1
           from generate_series(1, $3::int) as g
         returning id`,
        [tenant, siteId, size.folders],
      );

      const folderIds = readRows(rows).map(readRowId);
      const pageIds = await seedPages(cms, scope, size.filed, null);

      await cms.admin.query(
        `insert into cms.library_placements (tenant, site_id, locale, page_id, folder_id)
         select $1, $2, 'en', page.id, folder.id
           from unnest($3::uuid[]) with ordinality as page(id, n)
           join unnest($4::uuid[]) with ordinality as folder(id, n)
             on folder.n = 1 + (page.n - 1) % $5::int`,
        [tenant, siteId, pageIds, folderIds, size.folders],
      );
      await seedPages(cms, scope, size.unfiled, null);

      return {
        siteId,
        folderIds,
        filedInFirst: Math.ceil(size.filed / size.folders),
        unfiled: size.unfiled,
      };
    };

    beforeAll(async () => {
      cms = await bootCmsStack();
      editor = await cms.person(tenant);
      small = await seedLibrary(SMALL);
      large = await seedLibrary(LARGE);

      for (const table of ["library_folders", "library_placements"]) {
        await cms.admin.query(`vacuum analyze cms.${table}`);
      }
    }, 120_000);

    afterAll(async () => {
      await clearLibrary(cms, [tenant]);
      await cms.cleanup();
    }, 60_000);

    it("reads 300 folders with as many queries as 10, once the editor is known", async () => {
      const readingQueries = async ({ siteId, folderIds }: Library) =>
        await countQueries(cms, async () => {
          const { status, json } = await folders.read(
            editor,
            `siteId=${siteId}`,
          );

          expect(status).toBe(200);
          expect(foldersStateSchema.parse(json).folders).toHaveLength(
            folderIds.length,
          );
        });

      const withSignIn = await readingQueries(small);
      const few = await readingQueries(small);

      expect(few).toBeGreaterThan(0);
      expect(few).toBeLessThanOrEqual(withSignIn);
      await expect(readingQueries(large)).resolves.toBe(few);
    });

    it("refuses a larger tree instead of returning a partial list or changing it", async () => {
      const { siteId, folderIds } = await seedLibrary({
        ...LARGE,
        folders: 301,
        filed: 1,
        unfiled: 1,
      });

      const answer = await folders.read(editor, `siteId=${siteId}`);
      expect(answer.status).toBe(409);
      expect(answer.json).toEqual({
        code: "folder_limit",
        error:
          "This website has too many folders to show them all. Ask support for help.",
      });

      const preview = await folders.send(editor, {
        action: "previewRemove",
        siteId,
        folderId: folderIds[0],
      });

      expect(preview.status).toBe(409);
      expect(preview.json).toEqual(answer.json);
    });

    it("keeps the last complete tree usable when another folder would exceed the limit", async () => {
      const { siteId } = large;

      const answer = await folders.send(editor, {
        action: "create",
        siteId,
        requestKey: randomUUID(),
        name: "More",
        parentId: null,
      });

      expect(answer.status).toBe(409);
      expect(answer.json).toMatchObject({ code: "folder_limit" });
      const read = await folders.read(editor, `siteId=${siteId}`);
      expect(foldersStateSchema.parse(read.json).folders).toHaveLength(300);
    });

    it.each(["an open folder", "Unfiled"])(
      "narrows the list to %s with as many queries among 2,000 pages as among 25",
      async (view) => {
        const isUnfiled = view === "Unfiled";

        const filterQueries = async (library: Library) => {
          const req = await cms.reqFor(editor);

          req.query = {
            folder: isUnfiled ? "unfiled" : (library.folderIds[0] ?? ""),
            site: library.siteId,
          };

          let filter: Awaited<ReturnType<typeof pagesBaseFilter>> = null;

          const queries = await countQueries(cms, async () => {
            filter = await pagesBaseFilter({
              req,
              limit: 10,
              page: 1,
              sort: "-updatedAt",
            });
          });

          const found = await cms.payload.find({
            collection: "pages",
            overrideAccess: false,
            user: editor,
            draft: true,
            limit: 10,
            where: filter ?? undefined,
          });

          expect(found.totalDocs).toBe(
            isUnfiled ? library.unfiled : library.filedInFirst,
          );

          return queries;
        };

        const few = await filterQueries(small);

        expect(few).toBeGreaterThan(0);
        await expect(filterQueries(large)).resolves.toBe(few);
      },
    );

    const planOf = async (statement: string, values: string[]) => {
      await cms.admin.query("begin");

      try {
        await cms.admin.query("set local enable_seqscan = off");

        const { rows } = await cms.admin.query(
          `explain (format json) ${statement}`,
          values,
        );

        return JSON.stringify(planRowSchema.parse(rows[0])["QUERY PLAN"]);
      } finally {
        await cms.admin.query("rollback");
      }
    };

    it.each([
      {
        what: "the pages of a folder",
        statement:
          "select page_id from cms.library_placements where tenant = $1 and site_id = $2 and locale = 'en' and folder_id = $3",
        column: "folder_id",
      },
      {
        what: "the filed pages of a website",
        statement:
          "select page_id from cms.library_placements where tenant = $1 and site_id = $2 and locale = 'en'",
        column: "site_id",
      },
      {
        what: "the folders of a website",
        statement:
          "select id, name, parent_id, revision from cms.library_folders where tenant = $1 and site_id = $2 and locale = 'en'",
        column: "site_id",
      },
    ])(
      "finds $what by an index, without reading the others",
      async ({ statement, column }) => {
        const values = [tenant, small.siteId, small.folderIds[0] ?? ""].slice(
          0,
          statement.includes("$3") ? 3 : 2,
        );

        const plan = await planOf(statement, values);

        expect(plan).toMatch(
          new RegExp(`"Index Cond":"[^"]*\\b${column} = `, "u"),
        );
        expect(plan).not.toContain("Seq Scan");
      },
    );
  },
);
