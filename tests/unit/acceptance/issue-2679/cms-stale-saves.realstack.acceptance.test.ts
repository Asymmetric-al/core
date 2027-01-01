import { randomUUID } from "node:crypto";

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { z } from "zod";

import {
  changeDestination,
  createLink,
} from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/menu-editor";
import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import {
  readColumn,
  readInteger,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";

import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import type { CmsStack, Doc, Person } from "./cms-harness";

const LOADED_AT = "x-asym-web-studio-loaded-at";
const A = randomUUID();
const SITE = randomUUID();

const iso = (value: unknown) =>
  value instanceof Date ? value.toISOString() : readText(value);

describe("AL-2671: a save that did not load the latest text never replaces it (real stack)", () => {
  it.skipIf(!IN_MIGRATE_JOB)("migrate supplies its database", () => {
    expect(ADMIN_URL).not.toBe("");
  });

  describe.skipIf(!ADMIN_URL)(
    "against Payload, its REST routes and Postgres",
    () => {
      let s: CmsStack;
      let ana: Person;
      let ben: Person;

      beforeAll(async () => {
        s = await bootCmsStack();
        ana = { ...(await s.person(A)), selectedWebsite: SITE };
        ben = { ...(await s.person(A)), selectedWebsite: SITE };
        await s.site(A, SITE);
      }, 120_000);

      afterAll(async () => {
        await s?.cleanup();
      });

      const versions = async (id: string) =>
        (
          await s.admin.query<{
            autosave: boolean;
            id: string;
            latest: boolean;
            saved_at: Date;
            title: string;
          }>(
            `select id, version_title as title, version_updated_at as saved_at,
                  coalesce(autosave, false) as autosave, latest
             from cms._pages_v
            where parent_id = $1
            order by created_at`,
            [id],
          )
        ).rows;

      const latest = async (id: string) => {
        const row = (await versions(id)).find(
          (version) => readColumn(version, "latest") === true,
        );

        return {
          id: readRowId(row),
          title: readColumn(row, "title"),
          savedAt: iso(readColumn(row, "saved_at")),
        };
      };

      const menuRow = async (id: string) => {
        const { rows } = await s.admin.query(
          "select label, updated_at as saved_at from cms.navigation where id = $1",
          [id],
        );

        return {
          label: readColumn(rows[0], "label"),
          savedAt: iso(readColumn(rows[0], "saved_at")),
        };
      };

      const save = (
        person: Person,
        page: Doc,
        mode: "autosave" | "draft",
        body: JsonBodyObject,
        loadedAt?: string,
      ) =>
        s.restAs(
          person,
          "PATCH",
          `/web-studio/api/pages/${page.id}?depth=0&draft=true${mode === "autosave" ? "&autosave=true" : ""}`,
          body,
          loadedAt === undefined ? {} : { headers: { [LOADED_AT]: loadedAt } },
        );

      const savedAtOf = (response: Awaited<ReturnType<typeof save>>) =>
        readText(readColumn(response.json, "doc", "updatedAt"));

      const newPage = () => s.page(A, SITE, { title: "As opened" });

      const expectStale = (
        response: Awaited<ReturnType<typeof save>>,
        expected: {
          collection: "media" | "navigation" | "pages";
          id: string;
          loadedAt: string | null;
          savedAt: string;
        },
      ) => {
        expect(response.status, JSON.stringify(response.json)).toBe(409);

        const asksToReload: unknown = expect.stringMatching(/reload/i);

        expect(response.json).toMatchObject({
          errors: [
            {
              message: asksToReload,
              data: { code: "stale_document", ...expected },
            },
          ],
        });
      };

      it.each([
        ["another editor", () => ben],
        ["the same editor in a second tab", () => ana],
      ])(
        "refuses an autosave from %s that loaded the page before the newest save, and keeps the newest text",
        async (_who, second) => {
          const page = await newPage();
          const opened = await latest(page.id);

          const first = await save(ana, page, "autosave", {
            title: "First tab",
            updatedAt: opened.savedAt,
          });

          expect(first.status, JSON.stringify(first.json)).toBe(200);
          const kept = await versions(page.id);

          const stale = await save(second(), page, "autosave", {
            title: "Second tab",
            updatedAt: opened.savedAt,
          });

          expectStale(stale, {
            collection: "pages",
            id: page.id,
            loadedAt: opened.savedAt,
            savedAt: savedAtOf(first),
          });
          await expect(versions(page.id)).resolves.toEqual(kept);
          await expect(latest(page.id)).resolves.toMatchObject({
            title: "First tab",
          });
        },
      );

      it("refuses a stale Save Draft and adds no version", async () => {
        const page = await newPage();
        const opened = await latest(page.id);

        const first = await save(ana, page, "autosave", {
          title: "Autosaved by Ana",
          updatedAt: opened.savedAt,
        });

        expect(first.status, JSON.stringify(first.json)).toBe(200);
        const kept = await versions(page.id);

        const stale = await save(ben, page, "draft", {
          title: "Saved by Ben",
          updatedAt: opened.savedAt,
        });

        expectStale(stale, {
          collection: "pages",
          id: page.id,
          loadedAt: opened.savedAt,
          savedAt: savedAtOf(first),
        });
        await expect(versions(page.id)).resolves.toEqual(kept);
      });

      it("refuses a stale menu save and keeps the newest menu", async () => {
        const menu = await s.navigation(A, SITE);
        const opened = await menuRow(menu.id);

        const put = (person: Person, label: string) =>
          s.restAs(
            person,
            "PATCH",
            `/web-studio/api/navigation/${menu.id}?depth=0`,
            { label, updatedAt: opened.savedAt },
          );

        const first = await put(ana, "Ana's menu");
        expect(first.status, JSON.stringify(first.json)).toBe(200);
        const kept = await menuRow(menu.id);
        expect(kept.label).toBe("Ana's menu");

        expectStale(await put(ben, "Ben's menu"), {
          collection: "navigation",
          id: menu.id,
          loadedAt: opened.savedAt,
          savedAt: kept.savedAt,
        });
        await expect(menuRow(menu.id)).resolves.toEqual(kept);
      });

      type SaveMenu = () => ReturnType<CmsStack["restAs"]>;

      async function blockedSaves() {
        const waiting = await s.admin.query(
          `with recursive blocked(pid) as (
             select pg_backend_pid()
             union
             select l.pid from pg_locks l join blocked b on b.pid = any(pg_blocking_pids(l.pid))
              where not l.granted
           )
           select pid from blocked where pid <> pg_backend_pid()`,
        );

        return waiting.rowCount;
      }

      async function saveTogether(id: string, add: SaveMenu, rename: SaveMenu) {
        await s.admin.query("begin");
        await s.admin.query(
          "select id from cms.navigation where id=$1 for update",
          [id],
        );
        const replies = Promise.all([add(), rename()]);

        try {
          await expect
            .poll(blockedSaves, { interval: 20, timeout: 5000 })
            .toBe(2);
        } finally {
          await s.admin.query("rollback");
          await replies;
        }

        return await replies;
      }

      it.each(["page first", "menu first", "together"] as const)(
        "AL-1357: Add to a menu and a direct rename save one draft, %s",
        async (order) => {
          const site = await s.site(A);
          const editor = { ...ana, selectedWebsite: site.id };
          const page = await s.page(A, site.id, { title: "Letters" });

          const visitPage = await s.page(A, site.id, { title: "Visit us" });

          const visit = {
            id: randomUUID(),
            kind: "link",
            label: "Visit us",
            page: visitPage.id,
          };

          const menu = await s.navigation(A, site.id, [visit]);

          const readDraft = async () =>
            await s.actor.actorPreviewMenu(await s.reqFor(editor), menu.id);

          const revision = z.object({ id: z.string(), updatedAt: z.string() });
          const direct = await readDraft();
          const opened = revision.parse(direct);

          expect(direct).toMatchObject({ id: menu.id, items: [visit] });

          const shortcut = await s.restAs(
            editor,
            "GET",
            `/web-studio/api/web-studio/menu-placements?siteId=${site.id}&pageId=${page.id}&menuId=${menu.id}`,
          );

          expect(shortcut.status, JSON.stringify(shortcut.json)).toBe(200);
          expect(shortcut.json).toMatchObject({
            page: { id: page.id, title: "Letters" },
            menus: [{ id: menu.id, updatedAt: opened.updatedAt, draft: false }],
          });

          const target = z
            .object({
              page: z.object({ id: z.string(), title: z.string() }),
              menus: z.tuple([revision]),
            })
            .parse(shortcut.json);

          const added = changeDestination(createLink(randomUUID()), {
            page: target.page,
          });

          const pageKey = randomUUID();
          const menuKey = randomUUID();

          onTestFinished(async () => {
            await s.admin.query(
              "delete from cms.save_receipts where tenant=$1 and document_id=$2",
              [A, menu.id],
            );
          });

          const saveMenu = (
            from: typeof opened,
            key: string,
            items: JsonBodyObject[],
          ) =>
            s.restAs(
              editor,
              "PATCH",
              `/web-studio/api/navigation/${from.id}?depth=0`,
              { items },
              {
                headers: {
                  [LOADED_AT]: from.updatedAt,
                  "x-asym-web-studio-save-key": key,
                },
              },
            );

          const add = () => saveMenu(target.menus[0], pageKey, [visit, added]);

          const rename = () =>
            saveMenu(opened, menuKey, [{ ...visit, label: "Start" }]);

          const [first, second] =
            order === "menu first" ? [rename, add] : [add, rename];

          const [one, two] =
            order === "together"
              ? await saveTogether(menu.id, add, rename)
              : ([await first(), await second()] as const);

          const secondWon = order === "together" && two.status === 200;
          const [winner, loser] = secondWon ? [two, one] : [one, two];
          const pageWon = order !== "menu first" && !secondWon;

          expect([winner.status, loser.status]).toEqual([200, 409]);
          const savedAt = savedAtOf(winner);
          expect(savedAt).not.toBe(opened.updatedAt);
          expectStale(loser, {
            collection: "navigation",
            id: menu.id,
            loadedAt: opened.updatedAt,
            savedAt,
          });

          const stored = await readDraft();
          expect(stored).toMatchObject({
            updatedAt: savedAt,
            items: pageWon
              ? [visit, { id: added.id, label: "Letters", page: page.id }]
              : [{ ...visit, label: "Start" }],
          });
          expect(stored?.items).toEqual(
            readColumn(winner.json, "doc", "items"),
          );

          const receipts = await s.admin.query(
            "select save_key from cms.save_receipts where tenant=$1 and document_id=$2",
            [A, menu.id],
          );

          expect(receipts.rows).toEqual([
            { save_key: pageWon ? pageKey : menuKey },
          ]);
        },
      );

      describe("a media item, which keeps no versions", () => {
        const mediaRow = async (id: string) => {
          const { rows } = await s.admin.query(
            "select alt, credit, folder, updated_at as saved_at from cms.media where id = $1",
            [id],
          );

          return {
            alt: readColumn(rows[0], "alt"),
            credit: readColumn(rows[0], "credit"),
            folder: readColumn(rows[0], "folder"),
            savedAt: iso(readColumn(rows[0], "saved_at")),
          };
        };

        const put = (
          person: Person,
          id: string,
          body: JsonBodyObject,
          loadedAt?: string,
        ) =>
          s.restAs(
            person,
            "PATCH",
            `/web-studio/api/media/${id}?depth=0`,
            body,
            loadedAt === undefined
              ? {}
              : { headers: { [LOADED_AT]: loadedAt } },
          );

        it.each([
          ["another editor", () => ben],
          ["the same editor in a second tab", () => ana],
        ])(
          "refuses a save from %s that loaded it before the newest save, and keeps the newest text",
          async (_who, second) => {
            const { id } = await s.media(A);
            const opened = await mediaRow(id);

            const first = await put(ana, id, { alt: "Newest" }, opened.savedAt);

            expect(first.status, JSON.stringify(first.json)).toBe(200);
            const kept = await mediaRow(id);
            expect(kept.alt).toBe("Newest");

            expectStale(
              await put(second(), id, { alt: "Older" }, opened.savedAt),
              {
                collection: "media",
                id,
                loadedAt: opened.savedAt,
                savedAt: kept.savedAt,
              },
            );
            await expect(mediaRow(id)).resolves.toEqual(kept);
          },
        );

        it("lets one tab keep saving from its own last save", async () => {
          const { id } = await s.media(A);
          const opened = await mediaRow(id);
          const first = await put(ana, id, { alt: "One" }, opened.savedAt);

          const second = await put(
            ana,
            id,
            { alt: "Two", updatedAt: opened.savedAt },
            savedAtOf(first),
          );

          expect(second.status, JSON.stringify(second.json)).toBe(200);
          await expect(mediaRow(id)).resolves.toMatchObject({ alt: "Two" });
        });

        it("takes a save that names no start, one item or many, and changes only what it names", async () => {
          const { id } = await s.media(A);
          const single = await put(ben, id, { credit: "Ben" });
          expect(single.status, JSON.stringify(single.json)).toBe(200);

          const many = await s.restAs(
            ben,
            "PATCH",
            `/web-studio/api/media?depth=0&where[id][in]=${id}`,
            { folder: "Autumn" },
          );

          expect(many.status, JSON.stringify(many.json)).toBe(200);
          await expect(mediaRow(id)).resolves.toMatchObject({
            alt: "Alt",
            credit: "Ben",
            folder: "Autumn",
          });
        });
      });

      it("refuses to restore an older version over a save the versions list had not loaded, and restores from the newest", async () => {
        const page = await newPage();
        const opened = await latest(page.id);

        const drafted = await save(ana, page, "draft", {
          title: "Second draft",
          updatedAt: opened.savedAt,
        });

        expect(drafted.status, JSON.stringify(drafted.json)).toBe(200);
        const listed = savedAtOf(drafted);

        const newer = await save(ben, page, "autosave", {
          title: "Written while the list was open",
          updatedAt: listed,
        });

        expect(newer.status, JSON.stringify(newer.json)).toBe(200);
        const kept = await versions(page.id);

        const restore = (loadedAt: string) =>
          s.restAs(
            ana,
            "POST",
            `/web-studio/api/pages/versions/${opened.id}?draft=true`,
            undefined,
            { headers: { [LOADED_AT]: loadedAt } },
          );

        expectStale(await restore(listed), {
          collection: "pages",
          id: page.id,
          loadedAt: listed,
          savedAt: savedAtOf(newer),
        });
        await expect(versions(page.id)).resolves.toEqual(kept);

        const restored = await restore(savedAtOf(newer));
        expect(restored.status, JSON.stringify(restored.json)).toBe(200);
        await expect(latest(page.id)).resolves.toMatchObject({
          title: "As opened",
        });
      });

      it("lets one tab keep saving from its own last save, and reads the tab's header before the form's own field", async () => {
        const page = await newPage();
        const opened = await latest(page.id);

        const first = await save(
          ana,
          page,
          "autosave",
          { title: "One", updatedAt: opened.savedAt },
          opened.savedAt,
        );

        const second = await save(
          ana,
          page,
          "autosave",
          { title: "Two", updatedAt: opened.savedAt },
          savedAtOf(first),
        );

        expect(second.status, JSON.stringify(second.json)).toBe(200);

        const third = await save(
          ana,
          page,
          "draft",
          { title: "Three", updatedAt: savedAtOf(second) },
          savedAtOf(second),
        );

        expect(third.status, JSON.stringify(third.json)).toBe(200);

        expectStale(
          await save(
            ana,
            page,
            "autosave",
            { title: "Four", updatedAt: savedAtOf(third) },
            savedAtOf(second),
          ),
          {
            collection: "pages",
            id: page.id,
            loadedAt: savedAtOf(second),
            savedAt: savedAtOf(third),
          },
        );
        await expect(latest(page.id)).resolves.toMatchObject({
          title: "Three",
        });
      });

      it("reads the loaded time as an instant, whatever offset it is written in", async () => {
        const page = await newPage();
        const opened = await latest(page.id);

        const shifted = new Date(Date.parse(opened.savedAt) + 7 * 3_600_000)
          .toISOString()
          .replace("Z", "+07:00");

        const saved = await save(ana, page, "autosave", {
          title: "Written in another zone",
          updatedAt: shifted,
        });

        expect(saved.status, JSON.stringify(saved.json)).toBe(200);
      });

      it.each([
        ["no loaded time", undefined],
        ["a loaded time that is not one", "yesterday"],
      ])(
        "refuses an autosave with %s, because an autosave replaces the newest text in place",
        async (_case, loadedAt) => {
          const page = await newPage();
          const opened = await latest(page.id);

          const first = await save(ana, page, "autosave", {
            title: "Kept",
            updatedAt: opened.savedAt,
          });

          expect(first.status, JSON.stringify(first.json)).toBe(200);

          expectStale(
            await save(ben, page, "autosave", { title: "Blind" }, loadedAt),
            {
              collection: "pages",
              id: page.id,
              loadedAt: null,
              savedAt: savedAtOf(first),
            },
          );
          await expect(latest(page.id)).resolves.toMatchObject({
            title: "Kept",
          });
        },
      );

      it("lets only one of two autosaves sent at the same moment through", async () => {
        const page = await newPage();
        const opened = await latest(page.id);

        const waiting = async () =>
          readInteger(
            readColumn(
              (
                await s.owner.query(
                  `select count(*)::int as waiting
                   from pg_locks
                  where not granted
                    and database = (select oid from pg_database where datname = current_database())`,
                )
              ).rows[0],
              "waiting",
            ),
          );

        await s.admin.query("begin");
        await s.admin.query(
          "select id from cms.pages where id = $1 for update",
          [page.id],
        );

        const both = Promise.all([
          save(ana, page, "autosave", {
            title: "From Ana",
            updatedAt: opened.savedAt,
          }),
          save(ben, page, "autosave", {
            title: "From Ben",
            updatedAt: opened.savedAt,
          }),
        ]);

        try {
          const deadline = Date.now() + 3000;

          while ((await waiting()) < 1 && Date.now() < deadline) {
            await new Promise((resolve) => {
              setTimeout(resolve, 25);
            });
          }
        } finally {
          await s.admin.query("commit");
        }

        const answers = await both;

        expect(
          answers.map((answer) => answer.status).toSorted((a, b) => a - b),
        ).toEqual([200, 409]);

        const [fromAna] = answers;

        await expect(latest(page.id)).resolves.toMatchObject({
          title: fromAna.status === 200 ? "From Ana" : "From Ben",
        });
      });
    },
  );
});
