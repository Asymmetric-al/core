import "next/dist/server/node-environment-baseline";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  initTransaction,
  killTransaction,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { readRows } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import {
  clearLibrary,
  countQueries,
  folderCommands,
  foldersStateSchema,
  placesOf,
  seedPages,
} from "./library-folders-harness";

import type { CmsStack, Doc, Person } from "./cms-harness";

const FOLDER_GONE = "That folder isn’t available on this website.";

const PAGES_GONE =
  "One or more selected items aren’t available on this website.";

const PAGES_MOVED =
  "One or more selected items moved before this change ran. Refresh and try again.";

const CONTENTS_CHANGED =
  "This folder’s contents changed since you opened this dialog. Review the updated summary before removing it.";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1376 one statement for many pages, on one server with the hosted pool of two connections (real stack)",
  { timeout: 180_000 },
  () => {
    let cms: CmsStack;
    let editor: Person;
    let site: Doc;
    const tenant = randomUUID();
    const folders = folderCommands(() => cms);

    beforeAll(async () => {
      vi.stubEnv("PAYLOAD_DATABASE_POOL_MAX", "2");
      cms = await bootCmsStack();
      editor = await cms.person(tenant);
      site = await cms.site(tenant);
    }, 120_000);

    afterAll(async () => {
      await clearLibrary(cms, [tenant]);
      await cms.cleanup();
    }, 60_000);

    const seed = async (count: number, folderId: string | null) =>
      await seedPages(
        cms,
        { tenantId: tenant, siteId: site.id },
        count,
        folderId,
      );

    const stored = async () => {
      const read = async (statement: string) =>
        readRows((await cms.admin.query(statement, [tenant])).rows);

      return {
        folders: await read(
          "select id, name, parent_id, revision from cms.library_folders where tenant = $1 order by id",
        ),
        placements: await read(
          "select id, page_id, folder_id from cms.library_placements where tenant = $1 order by id",
        ),
        audit: await read(
          "select count(*)::int as n from cms.library_folder_audit where tenant = $1",
        ),
        receipts: await read(
          "select count(*)::int as n from cms.save_receipts where tenant = $1",
        ),
      };
    };

    it("requires a fresh selection after a page leaves Unfiled and comes back", async () => {
      const siteId = site.id;

      const target = await folders.create(
        editor,
        siteId,
        `Target ${randomUUID()}`,
      );

      const parent = await folders.create(
        editor,
        siteId,
        `Parent ${randomUUID()}`,
      );

      const ids = await seed(2, null);
      const first = ids.slice(0, 1);
      const empty = await folders.preview(editor, siteId, parent.id);

      const selected = await folders.read(
        editor,
        `siteId=${siteId}&pageIds=${ids.join(",")}`,
      );

      const expectedGeneration = foldersStateSchema.parse(
        selected.json,
      ).generation;

      for (const [from, to] of [
        [null, parent.id],
        [parent.id, null],
      ] as const) {
        await expect(
          folders.move(editor, siteId, { ids: first, from, to }),
        ).resolves.toMatchObject({ status: 200 });
      }

      const before = await stored();

      const refreshed = await folders.preview(editor, siteId, parent.id);

      expect(empty.consequenceDigest).toBe(refreshed.consequenceDigest);
      expect(empty.generation).not.toBe(refreshed.generation);
      await expect(folders.remove(editor, empty)).resolves.toMatchObject({
        status: 409,
        json: {
          code: "consequence_changed",
          preview: { generation: refreshed.generation },
        },
      });
      await expect(stored()).resolves.toEqual(before);

      const move = (pages: string[]) => ({
        action: "moveItems",
        targetFolderId: target.id,
        items: pages.map((pageId) => ({ pageId, expectedFolderId: null })),
      });

      for (const command of [
        move(first),
        move(ids),
        { action: "create", parentId: parent.id, name: "Old choice" },
        {
          action: "moveFolder",
          folderId: target.id,
          targetParentId: parent.id,
          expectedRevision: target.revision,
        },
        {
          action: "rename",
          folderId: target.id,
          name: "Old name",
          expectedRevision: target.revision,
        },
      ]) {
        const stale = await folders.send(editor, {
          ...command,
          siteId,
          expectedGeneration,
          requestKey: randomUUID(),
        });

        expect(stale.json).toMatchObject({
          code: "stale_state",
          error:
            "Folders changed since you opened this list. Refresh and check your choices.",
        });
        expect(stale.status).toBe(409);
        await expect(stored()).resolves.toEqual(before);
      }

      await expect(
        folders.move(editor, siteId, { ids, from: null, to: target.id }),
      ).resolves.toMatchObject({ status: 200 });
    });

    it("asks for a fresh removal preview when the destination has a new name", async () => {
      const siteId = site.id;

      const parent = await folders.create(
        editor,
        siteId,
        `Above ${randomUUID()}`,
      );

      const child = await folders.create(
        editor,
        siteId,
        `Child ${randomUUID()}`,
        parent.id,
      );

      const seen = await folders.preview(editor, siteId, child.id);
      const name = `New ${randomUUID()}`;

      await expect(
        folders.send(editor, {
          action: "rename",
          siteId,
          folderId: parent.id,
          expectedRevision: parent.revision,
          name,
          requestKey: randomUUID(),
        }),
      ).resolves.toMatchObject({ status: 200 });

      const before = await stored();

      await expect(folders.remove(editor, seen)).resolves.toMatchObject({
        status: 409,
        json: {
          code: "consequence_changed",
          error:
            "Folders changed while the dialog was open. Review the updated summary before removing this folder.",
          preview: { destination: { name } },
        },
      });
      await expect(stored()).resolves.toEqual(before);
      const fresh = await folders.preview(editor, siteId, child.id);
      expect(fresh.consequenceDigest).not.toBe(seen.consequenceDigest);
      await expect(folders.remove(editor, fresh)).resolves.toMatchObject({
        status: 200,
      });
    });

    const removalQueries = async (count: number, parentId: string | null) => {
      const folder = await folders.create(
        editor,
        site.id,
        `Full ${randomUUID()}`,
        parentId,
      );

      const ids = await seed(count, folder.id);
      const seen = await folders.preview(editor, site.id, folder.id);

      const queries = await countQueries(cms, async () => {
        const removed = await folders.remove(editor, seen);

        expect(removed.status, JSON.stringify(removed.json)).toBe(200);
        expect(removed.json).toMatchObject({ movedItemCount: count });
      });

      await expect(placesOf(cms, ids)).resolves.toEqual([
        { folder: parentId, n: count },
      ]);

      return queries;
    };

    it.each([
      { place: "the folder above", nested: true },
      { place: "Unfiled", nested: false },
    ])(
      "sends as many queries to remove a folder with 2,000 pages as with 10 when they go to $place",
      async ({ nested }) => {
        const above = nested
          ? (await folders.create(editor, site.id, `Above ${randomUUID()}`)).id
          : null;

        const few = await removalQueries(10, above);
        const many = await removalQueries(2000, above);

        expect(many).toBe(few);
      },
    );

    type Move = { ids: string[]; from: string | null; to: string | null };

    const moveQueries = async ({ ids, from, to }: Move) => {
      const queries = await countQueries(cms, async () => {
        const moved = await folders.move(editor, site.id, { ids, from, to });

        expect(moved.status, JSON.stringify(moved.json)).toBe(200);
        expect(moved.json).toMatchObject({ movedCount: ids.length });
      });

      await expect(placesOf(cms, ids)).resolves.toEqual([
        { folder: to, n: ids.length },
      ]);

      return queries;
    };

    it("sends as many queries to move 100 pages as to move one, out of Unfiled, between folders and back", async () => {
      const first = await folders.create(editor, site.id, `A ${randomUUID()}`);
      const second = await folders.create(editor, site.id, `B ${randomUUID()}`);

      const roundQueries = async (count: number) => {
        const ids = await seed(count, null);

        return [
          await moveQueries({ ids, from: null, to: first.id }),
          await moveQueries({ ids, from: first.id, to: second.id }),
          await moveQueries({ ids, from: second.id, to: null }),
        ];
      };

      const one = await roundQueries(1);

      await expect(roundQueries(100)).resolves.toEqual(one);
    });

    it("sends as many queries to lift 40 subfolders as to lift one, and gives each a new revision", async () => {
      const liftQueries = async (count: number) => {
        const folder = await folders.create(
          editor,
          site.id,
          `Holder ${randomUUID()}`,
        );

        const { rows } = await cms.admin.query<{ id: string }>(
          `insert into cms.library_folders (tenant, site_id, locale, name, normalized_name, parent_id, revision)
           select $1, $2, 'en', $3::text || g::text, lower($3::text || g::text), $4, 1
             from generate_series(1, $5::int) as g
           returning id`,
          [tenant, site.id, `Sub ${randomUUID()} `, folder.id, count],
        );

        const seen = await folders.preview(editor, site.id, folder.id);

        const queries = await countQueries(cms, async () => {
          const removed = await folders.remove(editor, seen);

          expect(removed.status, JSON.stringify(removed.json)).toBe(200);
          expect(removed.json).toMatchObject({ liftedFolderCount: count });
        });

        const lifted = await cms.admin.query(
          "select parent_id, revision::int as revision, count(*)::int as n from cms.library_folders where id = any($1::uuid[]) group by 1, 2",
          [rows.map((row) => row.id)],
        );

        expect(lifted.rows).toEqual([
          { parent_id: null, revision: 2, n: count },
        ]);

        return queries;
      };

      const one = await liftQueries(1);

      await expect(liftQueries(40)).resolves.toBe(one);
    });

    it("stores another page's save that arrives while a folder with 2,000 pages is being removed", async () => {
      const folder = await folders.create(
        editor,
        site.id,
        `Busy ${randomUUID()}`,
      );

      await seed(2000, folder.id);
      const page = await cms.page(tenant, site.id);
      const seen = await folders.preview(editor, site.id, folder.id);
      const title = `Saved ${randomUUID()}`;
      const begin = vi.spyOn(cms.payload.db, "beginTransaction");
      const removal = folders.remove(editor, seen);

      await vi.waitFor(() => expect(begin).toHaveBeenCalledOnce(), {
        interval: 5,
        timeout: 30_000,
      });

      const [saved, removed] = await Promise.all([
        cms.restAs(
          { ...editor, selectedWebsite: site.id },
          "PATCH",
          `/web-studio/api/pages/${page.id}?draft=true&depth=0`,
          { title },
        ),
        removal,
      ]);

      begin.mockRestore();

      expect(saved.status, JSON.stringify(saved.json)).toBe(200);
      expect(removed.status, JSON.stringify(removed.json)).toBe(200);
    });

    const keepPageFromChanging = async <T>(
      pageId: string,
      run: () => Promise<T>,
    ) => {
      const name = `al1376_keeps_${randomUUID().replaceAll("-", "_")}`;

      await cms.owner.query(
        `create function cms.${name}() returns trigger language plpgsql as $$
         begin
           if coalesce(new.page_id, old.page_id) = '${pageId}'::uuid then return null; end if;
           return coalesce(new, old);
         end; $$`,
      );
      await cms.owner.query(
        `create trigger ${name} before insert or update or delete on cms.library_placements
         for each row execute function cms.${name}()`,
      );

      try {
        return await run();
      } finally {
        await cms.owner.query(`drop trigger ${name} on cms.library_placements`);
        await cms.owner.query(`drop function cms.${name}()`);
      }
    };

    it("undoes the whole move and says that items moved when one page's row does not change", async () => {
      const first = await folders.create(editor, site.id, `C ${randomUUID()}`);
      const second = await folders.create(editor, site.id, `D ${randomUUID()}`);
      const unfiled = await seed(3, null);
      const filed = await seed(3, first.id);
      const before = await stored();

      const answers = [
        await keepPageFromChanging(
          unfiled[1] ?? "",
          async () =>
            await folders.move(editor, site.id, {
              ids: unfiled,
              from: null,
              to: first.id,
            }),
        ),
        await keepPageFromChanging(
          filed[1] ?? "",
          async () =>
            await folders.move(editor, site.id, {
              ids: filed,
              from: first.id,
              to: second.id,
            }),
        ),
        await keepPageFromChanging(
          filed[1] ?? "",
          async () =>
            await folders.move(editor, site.id, {
              ids: filed,
              from: first.id,
              to: null,
            }),
        ),
      ];

      for (const answer of answers) {
        expect(answer).toMatchObject({
          status: 409,
          json: { code: "stale_state", error: PAGES_MOVED },
        });
      }

      await expect(stored()).resolves.toEqual(before);
    });

    it("undoes the whole removal and says that the contents changed when one page's row does not change", async () => {
      const folder = await folders.create(
        editor,
        site.id,
        `Kept ${randomUUID()}`,
      );

      const ids = await seed(3, folder.id);
      const seen = await folders.preview(editor, site.id, folder.id);
      const before = await stored();

      const refused = await keepPageFromChanging(
        ids[1] ?? "",
        async () => await folders.remove(editor, seen),
      );

      expect(refused).toMatchObject({
        status: 409,
        json: {
          code: "consequence_changed",
          error: CONTENTS_CHANGED,
          preview: { itemCount: 3 },
        },
      });
      await expect(stored()).resolves.toEqual(before);
    });

    const goneAfterReading = async <T>(
      collection: "library-folders" | "library-placements",
      statement: string,
      id: string,
      run: () => Promise<T>,
    ) => {
      const find = cms.payload.find.bind(cms.payload);
      let gone = false;

      const spy = vi
        .spyOn(cms.payload, "find")
        .mockImplementation(async (options) => {
          const found = await find(options);

          if (!gone && options.collection === collection) {
            gone = true;
            await cms.admin.query(statement, [id]);
          }

          return found;
        });

      try {
        return await run();
      } finally {
        spy.mockRestore();
      }
    };

    const DELETE_PAGE = "delete from cms.pages where id = $1";

    it.each(["Unfiled", "a folder"])(
      "says that a page is not available, and moves none, when it is deleted out of %s just before the write",
      async (place) => {
        const first = await folders.create(
          editor,
          site.id,
          `E ${randomUUID()}`,
        );

        const second = await folders.create(
          editor,
          site.id,
          `F ${randomUUID()}`,
        );

        const from = place === "Unfiled" ? null : first.id;
        const ids = await seed(3, from);

        const refused = await goneAfterReading(
          "library-placements",
          DELETE_PAGE,
          ids[1] ?? "",
          async () =>
            await folders.move(editor, site.id, { ids, from, to: second.id }),
        );

        expect(refused).toMatchObject({
          status: 404,
          json: { code: "not_found", error: PAGES_GONE },
        });

        await expect(
          placesOf(cms, [ids[0] ?? "", ids[2] ?? ""]),
        ).resolves.toEqual([{ folder: from, n: 2 }]);
      },
    );

    it("keeps the folder and shows the new numbers when a page is deleted out of it just before the removal writes", async () => {
      const folder = await folders.create(
        editor,
        site.id,
        `Shrinking ${randomUUID()}`,
      );

      const ids = await seed(3, folder.id);
      const seen = await folders.preview(editor, site.id, folder.id);

      const refused = await goneAfterReading(
        "library-placements",
        DELETE_PAGE,
        ids[1] ?? "",
        async () => await folders.remove(editor, seen),
      );

      expect(refused).toMatchObject({
        status: 409,
        json: {
          code: "consequence_changed",
          error: CONTENTS_CHANGED,
          preview: { itemCount: 2 },
        },
      });

      await expect(
        placesOf(cms, [ids[0] ?? "", ids[2] ?? ""]),
      ).resolves.toEqual([{ folder: folder.id, n: 2 }]);
    });

    it.each(["rename", "moveFolder", "remove"] as const)(
      "says that the folder is not available when it is gone just before %s writes",
      async (action) => {
        const folder = await folders.create(
          editor,
          site.id,
          `Gone ${randomUUID()}`,
        );

        const other = await folders.create(
          editor,
          site.id,
          `Other ${randomUUID()}`,
        );

        const seen = await folders.preview(editor, site.id, folder.id);

        const run = {
          rename: async () =>
            await folders.send(editor, {
              action,
              expectedGeneration: seen.generation,
              siteId: site.id,
              requestKey: randomUUID(),
              folderId: folder.id,
              name: `Renamed ${randomUUID()}`,
              expectedRevision: folder.revision,
            }),
          moveFolder: async () =>
            await folders.send(editor, {
              action,
              expectedGeneration: seen.generation,
              siteId: site.id,
              requestKey: randomUUID(),
              folderId: folder.id,
              targetParentId: other.id,
              expectedRevision: folder.revision,
            }),
          remove: async () => await folders.remove(editor, seen),
        }[action];

        await expect(
          goneAfterReading(
            "library-folders",
            "delete from cms.library_folders where id = $1",
            folder.id,
            run,
          ),
        ).resolves.toMatchObject({
          status: 404,
          json: { code: "not_found", error: FOLDER_GONE },
        });
      },
    );

    it("changes no row outside the organization and the website that it is given", async () => {
      const elsewhere = await cms.site(tenant);
      const from = await folders.create(editor, site.id, `G ${randomUUID()}`);
      const to = await folders.create(editor, site.id, `H ${randomUUID()}`);

      await folders.create(editor, site.id, `I ${randomUUID()}`, from.id);
      const ids = await seed(3, from.id);
      const before = await stored();
      const { service } = cms;

      type Request = Parameters<typeof service.moveFolderPages>[0];

      for (const scope of [
        { tenant: randomUUID(), site: site.id },
        { tenant, site: elsewhere.id },
      ]) {
        for (const write of [
          async (req: Request) =>
            await service.moveFolderPages(req, {
              ...scope,
              folderId: from.id,
              destinationId: to.id,
            }),
          async (req: Request) =>
            await service.moveFolderPages(req, {
              ...scope,
              folderId: from.id,
              destinationId: null,
            }),
          async (req: Request) =>
            await service.placePages(req, {
              ...scope,
              pageIds: ids,
              folderId: to.id,
            }),
          async (req: Request) =>
            await service.placePages(req, {
              ...scope,
              pageIds: ids,
              folderId: null,
            }),
          async (req: Request) =>
            await service.releaseFolderName(req, {
              ...scope,
              folderId: from.id,
            }),
          async (req: Request) =>
            await service.liftSubfolders(req, {
              ...scope,
              folderId: from.id,
              destinationId: to.id,
            }),
        ]) {
          const req = await cms.reqFor(editor);
          await initTransaction(req);

          try {
            await expect(write(req)).resolves.toBe(0);
          } finally {
            await killTransaction(req);
          }
        }
      }

      await expect(stored()).resolves.toEqual(before);
    });
  },
);
