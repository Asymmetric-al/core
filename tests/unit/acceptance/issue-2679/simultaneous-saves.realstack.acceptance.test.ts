import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { ADMIN_URL, bootCmsStack, IN_MIGRATE_JOB } from "./cms-harness";
import {
  editedDocuments,
  editingCalls,
  KINDS,
  nothingPublished,
} from "./support/editing-calls";

import type { CmsStack, Doc, Person } from "./cms-harness";
import type { EditedKind } from "./support/editing-calls";

const LOOKS = 25;
const PATIENT = { timeout: 20_000 };

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 saves at the same moment on one server with the hosted pool of two connections (real stack; R68, FR-43)",
  () => {
    const tenant = randomUUID();
    const site = randomUUID();
    let cms: CmsStack;
    let editor: Person;
    let pages: Doc[];

    beforeAll(async () => {
      vi.stubEnv("PAYLOAD_DATABASE_POOL_MAX", "2");
      cms = await bootCmsStack();
      await cms.site(tenant, site);
      editor = { ...(await cms.person(tenant)), selectedWebsite: site };
      pages = [];

      for (let made = 0; made < 10; made += 1) {
        pages.push(await cms.page(tenant, site));
      }
    }, 120_000);

    afterAll(async () => {
      await cms?.cleanup();
    }, 60_000);

    const save = async (page: Doc, data: { slug?: string; title?: string }) => {
      const { status } = await cms.restAs(
        editor,
        "PATCH",
        `/web-studio/api/pages/${page.id}?draft=true&depth=0`,
        data,
      );

      return status;
    };

    const storedTitle = async (page: Doc) => {
      const [stored] = await cms.service.serviceFind(cms.payload, {
        collection: "pages",
        where: { id: { equals: page.id } },
        draft: true,
      });

      return stored?.title;
    };

    it.each([2, 10])(
      "stores every one of %i saves that arrive together",
      async (count) => {
        const saves = pages
          .slice(0, count)
          .map((page) => ({ page, title: `Saved ${randomUUID()}` }));

        const statuses = await Promise.all(
          saves.map(({ page, title }) => save(page, { title })),
        );

        expect(statuses).toEqual(saves.map(() => 200));

        for (const { page, title } of saves) {
          await expect(storedTitle(page)).resolves.toBe(title);
        }
      },
      60_000,
    );

    it("goes on saving after saves that were refused", async () => {
      const together = pages.slice(0, 3);
      const title = `Saved ${randomUUID()}`;

      const refused = await Promise.all(
        together.map((page) => save(page, { slug: "api" })),
      );

      const stored = await Promise.all(
        together.map((page) => save(page, { title })),
      );

      expect(refused).toEqual([400, 400, 400]);
      expect(stored).toEqual([200, 200, 200]);
    }, 60_000);

    describe("while the editor types (AL-1349, FR-183)", () => {
      let colleague: Person;
      let gate: Client;

      const make = editedDocuments(() => cms, { site, tenant });

      const {
        changesAll,
        deletes,
        deletesAll,
        locksOf,
        saves,
        seenBy,
        takeOver,
        types,
      } = editingCalls(() => cms);

      beforeAll(async () => {
        colleague = { ...(await cms.person(tenant)), selectedWebsite: site };
        gate = new Client({ connectionString: ADMIN_URL });
        await gate.connect();
      });

      beforeEach(() => {
        vi.stubGlobal("fetch", nothingPublished);
      });

      afterEach(() => {
        vi.unstubAllGlobals();
      });

      afterAll(async () => {
        await gate?.end();
      });

      const lockWaits = async () => {
        const { rows } = await cms.admin.query<{ waiting: number }>(
          `select count(*)::int as waiting from pg_stat_activity
           where datname=current_database() and wait_event_type='Lock'`,
        );

        return rows[0]?.waiting ?? 0;
      };

      const untilItWaits = async () => {
        for (let look = 0; look < LOOKS; look += 1) {
          if ((await lockWaits()) > 1) {
            return;
          }

          await pause(10);
        }
      };

      const removes = async (kind: EditedKind, id: string) => {
        if (kind !== "media") {
          return await deletes(editor, kind, id);
        }

        await cms.service.deleteMediaRecord(cms.payload, id, tenant);

        return { status: 200 };
      };

      const COMMANDS = {
        save: async (kind: EditedKind, id: string, tab: string) => {
          const shown = await seenBy(editor, kind, id, tab);

          return async () => await saves(editor, kind, id, shown, tab);
        },
        "bulk edit": async (kind: EditedKind, id: string) => async () =>
          await changesAll(editor, kind, [id]),
        Delete: async (kind: EditedKind, id: string) => async () =>
          await removes(kind, id),
        "bulk Delete": async (kind: EditedKind, id: string) => async () =>
          await deletesAll(editor, kind, [id]),
      };

      async function typesBeside(
        kind: EditedKind,
        id: string,
        tab: string,
        command: () => Promise<{ status: number }>,
        meanwhile: (
          renewing: Promise<unknown>,
        ) => Promise<void> = async () => {},
      ) {
        const begun: Promise<unknown>[] = [];
        await gate.query("begin");

        try {
          await gate.query(
            `select id from cms.${kind} where id=$1 for no key update`,
            [id],
          );
          const commanding = command();
          begun.push(commanding);
          await expect.poll(lockWaits, PATIENT).toBe(1);
          const renewing = types(editor, kind, id, tab);
          begun.push(renewing);
          await untilItWaits();
          await meanwhile(renewing);
          await gate.query("rollback");
          await Promise.all(begun);

          return (await commanding).status;
        } finally {
          await gate.query("rollback");
          await Promise.allSettled(begun);
        }
      }

      it.each([
        ...KINDS.map((kind) => ["save", kind, 200, 1] as const),
        ["bulk edit", "navigation", 400, 1] as const,
        ["bulk edit", "media", 200, 1] as const,
        ["bulk edit", "forms", 200, 1] as const,
        ...KINDS.map((kind) => ["Delete", kind, 200, 0] as const),
        ["bulk Delete", "pages", 200, 0] as const,
        ["bulk Delete", "navigation", 200, 0] as const,
        ["bulk Delete", "forms", 200, 0] as const,
      ])(
        "answers a %s of a %s document as if nobody typed",
        async (name, kind, status, locks) => {
          const { id } = await make[kind]();
          const tab = randomUUID();
          await types(editor, kind, id, tab);
          const command = await COMMANDS[name](kind, id, tab);

          await expect(typesBeside(kind, id, tab, command)).resolves.toBe(
            status,
          );
          expect((await locksOf(id)).map(({ holder }) => holder)).toEqual(
            Array.from({ length: locks }, () => editor.id),
          );
        },
        60_000,
      );

      it.each(KINDS)(
        "answers at once whoever only asks about a %s document",
        async (kind) => {
          const { id } = await make[kind]();
          const tab = randomUUID();
          await types(editor, kind, id, tab);
          const command = await COMMANDS.save(kind, id, tab);
          const answers: string[] = [(await seenBy(colleague, kind, id)).state];

          await typesBeside(kind, id, tab, command, async (renewing) => {
            const first = await Promise.race([
              renewing.then(() => "the check that renews the lock"),
              types(editor, kind, id, tab, false).then(
                () => "the check that writes nothing",
              ),
            ]);

            answers.push(first, (await seenBy(colleague, kind, id)).state);
          });

          expect(answers).toEqual([
            "another",
            "the check that writes nothing",
            "another",
          ]);
        },
        60_000,
      );

      it.each([
        ["pages", "before"],
        ["pages", "after"],
        ["forms", "before"],
        ["forms", "after"],
      ] as const)(
        "leaves a %s document to the colleague whose takeover waited %s the check",
        async (kind, when) => {
          const { id } = await make[kind]();
          const tab = randomUUID();
          const mine = randomUUID();
          await types(editor, kind, id, tab);
          const shown = await seenBy(colleague, kind, id);
          const { db } = cms.payload;
          const transaction = await db.beginTransaction();

          const check = async () => {
            await types(editor, kind, id, tab);

            return 200;
          };

          const handOver = async () =>
            (await takeOver(colleague, kind, id, shown, mine)).status;

          const begun: Promise<number>[] = [];

          for (const begin of when === "before"
            ? [handOver, check]
            : [check, handOver]) {
            begun.push(begin());
            await untilItWaits();
          }

          await db.commitTransaction(String(transaction));

          await expect(Promise.all(begun)).resolves.toEqual([200, 200]);
          await expect(
            seenBy(colleague, kind, id, mine),
          ).resolves.toMatchObject({ holder: colleague.id, state: "mine" });
          expect((await locksOf(id)).map(({ holder }) => holder)).toEqual([
            colleague.id,
          ]);
        },
        60_000,
      );
    });
  },
);
