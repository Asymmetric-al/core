import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { editingAnswer } from "../../../../apps/admin/src/cms/editor-calls";
import {
  editedDocuments,
  editingCalls,
  KINDS,
  LOCK_ROWS,
} from "./support/editing-calls";

import type { CmsStack, Person } from "./cms-harness";
import type { EditedKind } from "./support/editing-calls";

const tenant = randomUUID();
const site = randomUUID();
const otherSite = randomUUID();

const keepsSessions = (kind: EditedKind) =>
  kind === "pages" || kind === "navigation";

const addressOf = ({ id }: Person) => `${id}@e2e.asym.local`;

const EDIT_VIEWS = {
  forms: async () =>
    (
      await import("../../../../apps/admin/src/cms-ui/web-studio/forms/FormsEditViewServer")
    ).FormsEditViewServer,
  media: async () =>
    (
      await import("../../../../apps/admin/src/cms-ui/web-studio/media/document/MediaNativeEditViewServer")
    ).MediaNativeEditViewServer,
  navigation: async () =>
    (
      await import("../../../../apps/admin/src/cms-ui/web-studio/navigation/document/NavigationNativeEditViewServer")
    ).NavigationNativeEditViewServer,
  pages: async () =>
    (
      await import("../../../../apps/admin/src/cms-ui/web-studio/pages/document/PagesNativeEditViewServer")
    ).PagesNativeEditViewServer,
};

test.skipIf(!IN_MIGRATE_JOB)("migrate supplies its database", () => {
  expect(ADMIN_URL).not.toBe("");
});

describe.skipIf(!ADMIN_URL)("Who is editing a document", () => {
  let s: CmsStack;
  let ana: Person;
  let ben: Person;

  beforeAll(async () => {
    s = await bootCmsStack();
    ana = { ...(await s.person(tenant)), selectedWebsite: site };
    ben = { ...(await s.person(tenant)), selectedWebsite: site };
    await s.site(tenant, site);
    await s.site(tenant, otherSite);
    await signIn(ana);
    await signIn(ben);
  }, 120_000);

  afterAll(async () => {
    await s?.cleanup();
  });

  const make = editedDocuments(() => s, { site, tenant });

  const {
    ask,
    leaves,
    locksOf: rows,
    saves,
    seenBy,
    takeOver,
    types,
  } = editingCalls(() => s);

  const signIn = async (person: Person) =>
    await ask(person, "pages", randomUUID());

  const age = async (id: string) =>
    await s.admin.query(
      `update cms.payload_locked_documents set updated_at=clock_timestamp()-interval '301 seconds'
       where id in (select id from (${LOCK_ROWS}) as held)`,
      [id],
    );

  const endLease = async (id: string) =>
    await s.admin.query(
      `update cms.payload_kv set data=data||'{"until":1}' where key like 'studio-lease:%'||$1`,
      [id],
    );

  it.each(KINDS)("says who has a %s document open", async (kind) => {
    const { id } = await make[kind]();
    const tab = randomUUID();
    const before = await seenBy(ben, kind, id);

    expect(before).toEqual({
      email: null,
      generation: 0,
      holder: null,
      lastActivity: null,
      savedAt: before.savedAt,
      state: "nobody",
    });

    await types(ana, kind, id, tab);
    const [row] = await rows(id);

    const held = {
      email: addressOf(ana),
      generation: 0,
      holder: ana.id,
      savedAt: before.savedAt,
    };

    const forBen = await seenBy(ben, kind, id);
    expect(forBen).toMatchObject({ ...held, state: "another" });
    expect(
      Math.abs(Date.parse(forBen.lastActivity ?? "") - Number(row?.at)),
    ).toBeLessThan(2000);
    await expect(seenBy(ana, kind, id, tab)).resolves.toMatchObject({
      ...held,
      state: "mine",
    });
    await expect(seenBy(ana, kind, id)).resolves.toMatchObject({
      ...held,
      state: keepsSessions(kind) ? "another_tab" : "mine",
    });

    await age(id);
    await endLease(id);
    await expect(seenBy(ben, kind, id)).resolves.toMatchObject({
      holder: null,
      state: "nobody",
    });
  });

  const opens = async (person: Person, kind: EditedKind, id?: string) => {
    const view = await EDIT_VIEWS[kind]();

    return await view({
      doc: { id },
      documentSubViewType: "default",
      formState: {},
      initPageResult: { req: await s.reqFor(person) },
      viewType: "document",
    });
  };

  it.each(KINDS)(
    "opens a %s document with the other person's name already in it",
    async (kind) => {
      const { id } = await make[kind]();
      await expect(opens(ben, kind, id)).resolves.toHaveProperty(
        "props.otherEditor",
        null,
      );

      await types(ana, kind, id, randomUUID());
      const shown = await seenBy(ben, kind, id);
      expect(shown.email).toBe(addressOf(ana));
      await expect(opens(ben, kind, id)).resolves.toHaveProperty(
        "props.otherEditor",
        shown,
      );

      const stranger = await s.person(randomUUID());
      const reader = { ...ben, staffRole: null };

      for (const person of [ana, stranger, reader]) {
        await expect(opens(person, kind, id)).resolves.toHaveProperty(
          "props.otherEditor",
          null,
        );
      }

      for (const none of [undefined, "no-id", randomUUID()]) {
        await expect(opens(ben, kind, none)).resolves.toHaveProperty(
          "props.otherEditor",
          null,
        );
      }

      const { name } = await EDIT_VIEWS[kind]();
      expect(
        s.payload.config.collections.find(({ slug }) => slug === kind),
      ).toHaveProperty(
        "admin.components.views.edit.default.Component",
        expect.stringMatching(new RegExp(`#${name}$`, "u")),
      );
    },
  );

  it("opens a document when the question who is editing it fails", async () => {
    const { id } = await make.pages();
    await types(ana, "pages", id, randomUUID());

    const offline = vi
      .spyOn(s.payload, "find")
      .mockRejectedValueOnce(new Error("offline"));

    const warned = vi.spyOn(s.payload.logger, "warn").mockReturnValue();

    await expect(opens(ben, "pages", id)).resolves.toHaveProperty(
      "props.otherEditor",
      null,
    );
    expect(offline).toHaveBeenCalledOnce();
    expect(warned).toHaveBeenCalledExactlyOnceWith(
      "Could not read who is editing the document that opens.",
    );
    offline.mockRestore();
    warned.mockRestore();
    await expect(opens(ben, "pages", id)).resolves.toHaveProperty(
      "props.otherEditor.email",
      addressOf(ana),
    );
  });

  it.each(KINDS)("hands a %s document over once", async (kind) => {
    const { id } = await make[kind]();
    const tab = randomUUID();
    const mine = randomUUID();
    await types(ana, kind, id, tab);
    const shown = await seenBy(ben, kind, id);
    const first = await takeOver(ben, kind, id, shown, mine);

    expect(first.status, JSON.stringify(first.json)).toBe(200);
    expect(editingAnswer.parse(first.json)).toMatchObject({
      email: addressOf(ben),
      generation: keepsSessions(kind) ? 1 : 0,
      holder: ben.id,
      savedAt: shown.savedAt,
      state: "mine",
    });
    await expect(seenBy(ben, kind, id, mine)).resolves.toEqual(
      editingAnswer.parse(first.json),
    );

    const held = await rows(id);
    expect(held.map(({ holder }) => holder)).toEqual([ben.id]);
    await expect(seenBy(ana, kind, id, tab)).resolves.toMatchObject({
      email: addressOf(ben),
      state: "another",
    });

    await expect(takeOver(ana, kind, id, shown, tab)).resolves.toMatchObject({
      status: 409,
    });
    await expect(takeOver(ben, kind, id, shown, mine)).resolves.toMatchObject({
      status: 409,
    });
    await expect(rows(id)).resolves.toEqual(held);

    const { rows: kept } = await s.admin.query(
      `select count(*)::int as n from (
         select page_id as document from cms.page_checkpoints where cause='taken_over'
         union all select menu_id from cms.menu_checkpoints where cause='taken_over') as c where document=$1`,
      [id],
    );

    expect(kept).toEqual([{ n: keepsSessions(kind) ? 1 : 0 }]);
  });

  it.each(KINDS)(
    "changes nothing when a %s document isn't as it was shown",
    async (kind) => {
      const { id } = await make[kind]();
      const nobody = await seenBy(ben, kind, id);
      await expect(takeOver(ben, kind, id, nobody)).resolves.toMatchObject({
        status: 409,
      });
      await expect(rows(id)).resolves.toEqual([]);

      await types(ana, kind, id, randomUUID());
      const shown = await seenBy(ben, kind, id);
      const held = await rows(id);

      for (const other of [
        { holder: ben.id },
        { generation: 7 },
        { savedAt: new Date(0).toISOString() },
      ]) {
        await expect(
          takeOver(ben, kind, id, { ...shown, ...other }),
        ).resolves.toMatchObject({ status: 409 });
      }

      await expect(rows(id)).resolves.toEqual(held);
      await expect(seenBy(ben, kind, id)).resolves.toEqual(shown);
    },
  );

  it.each(KINDS)(
    "hands a %s document over to an open tab only",
    async (kind) => {
      const { id } = await make[kind]();
      await types(ana, kind, id, randomUUID());
      const shown = await seenBy(ben, kind, id);
      const held = await rows(id);

      const closed = randomUUID();
      await leaves(ben, kind, id, closed, 3);
      await expect(
        takeOver(ben, kind, id, shown, closed),
      ).resolves.toMatchObject({ status: 409 });
      await expect(rows(id)).resolves.toEqual(held);

      const returned = randomUUID();
      await leaves(ben, kind, id, returned, 1);
      await expect(
        takeOver(ben, kind, id, shown, returned),
      ).resolves.toMatchObject({ status: 200 });
      await leaves(ben, kind, id, returned, 1);
      expect((await rows(id)).map(({ holder }) => holder)).toEqual([ben.id]);
      await expect(seenBy(ben, kind, id, returned)).resolves.toMatchObject({
        state: "mine",
      });
      await leaves(ben, kind, id, returned, 3);
      await expect(rows(id)).resolves.toEqual([]);
    },
  );

  it.each(["pages", "navigation"] as const)(
    "names the person whose turn outlasts the lock row of a %s document, and hands it over",
    async (kind) => {
      const { id } = await make[kind]();
      await types(ana, kind, id, randomUUID());
      await age(id);
      const late = await seenBy(ben, kind, id);
      expect(late).toMatchObject({ holder: ana.id, state: "another" });

      await s.admin.query(
        `delete from cms.payload_locked_documents where id in (select id from (${LOCK_ROWS}) as held)`,
        [id],
      );
      await expect(seenBy(ben, kind, id)).resolves.toEqual(late);
      await expect(takeOver(ben, kind, id, late)).resolves.toMatchObject({
        status: 200,
        json: { generation: 1, holder: ben.id, state: "mine" },
      });
      expect((await rows(id)).map(({ holder }) => holder)).toEqual([ben.id]);
    },
  );

  it.each([
    ["PATCH", "pages", "page"],
    ["PATCH", "navigation", "menu"],
    ["PATCH", "media", "image"],
    ["PATCH", "forms", "form"],
    ["DELETE", "forms", "form"],
  ] as const)(
    "answers a %s of a held %s document in plain words",
    async (method, kind, name) => {
      const { id } = await make[kind]();
      await types(ana, kind, id, randomUUID());
      const held = await rows(id);

      await expect(
        s.restAs(ben, method, `/web-studio/api/${kind}/${id}?depth=0`, {}),
      ).resolves.toMatchObject({
        status: 423,
        json: {
          errors: [
            {
              message: `Someone else is editing this ${name}. Wait until they finish, then try again.`,
            },
          ],
        },
      });
      await expect(rows(id)).resolves.toEqual(held);
    },
  );

  const GONE = { error: "This document is unavailable." };

  it.each([
    ["pages", "page"],
    ["navigation", "menu"],
    ["media", "image"],
    ["forms", "form"],
  ] as const)(
    "says that a %s document is gone to an editor that still has it open",
    async (kind, name) => {
      const { id } = await make[kind]();
      const tab = randomUUID();
      await types(ana, kind, id, tab);
      const shown = await seenBy(ana, kind, id, tab);
      await s.service.serviceDelete(s.payload, { collection: kind, id });

      const gone = {
        status: 404,
        json: { errors: [{ message: `This ${name} is no longer here.` }] },
      };

      await expect(saves(ana, kind, id, shown, tab)).resolves.toMatchObject(
        gone,
      );
      await expect(
        s.restAs(ana, "DELETE", `/web-studio/api/${kind}/${id}?depth=0`),
      ).resolves.toMatchObject(
        kind === "media"
          ? { status: 404, json: { message: "Route not found" } }
          : gone,
      );
      await expect(ask(ana, kind, id, tab)).resolves.toMatchObject({
        status: 404,
        json: GONE,
      });
      await expect(
        takeOver(ben, kind, id, { ...shown, holder: ana.id }),
      ).resolves.toMatchObject({ status: 404, json: GONE });
    },
  );

  it.each(["PATCH", "DELETE"] as const)(
    "still refuses a %s by somebody who may not edit, and one without a document",
    async (method) => {
      const { id } = await make.pages();
      const reader = { ...ben, staffRole: null };

      const answerTo = (person: typeof ana, page: string) =>
        s.restAs(person, method, `/web-studio/api/pages/${page}?depth=0`, {
          title: "Changed",
        });

      await expect(answerTo(reader, id)).resolves.toMatchObject({
        status: 401,
      });
      await expect(answerTo(reader, randomUUID())).resolves.toMatchObject({
        status: 401,
      });
      await expect(answerTo(ana, "no-id")).resolves.toMatchObject({
        status: 404,
        json: { message: "Route not found" },
      });
    },
  );

  it("keeps the reason of a refused Delete while the page is there", async () => {
    const { id } = await make.pages();

    await expect(
      s.restAs(ana, "DELETE", `/web-studio/api/pages/${id}?depth=0`),
    ).resolves.toMatchObject({
      status: 403,
      json: {
        errors: [
          {
            message:
              "Web Studio needs your signed-in session to check whether this document is published.",
          },
        ],
      },
    });
  });

  it("counts the newest of two locks and leaves one after a takeover", async () => {
    const sam = await s.person(tenant);
    const { id } = await make.pages();
    await types(ana, "pages", id, randomUUID());
    await endLease(id);
    await s.payload.db.create({
      collection: "payload-locked-documents",
      data: {
        document: { relationTo: "pages", value: id },
        user: { relationTo: "principal-links", value: sam.id },
      },
      req: await s.reqFor(sam),
    });
    expect((await rows(id)).map(({ holder }) => holder)).toEqual([
      sam.id,
      ana.id,
    ]);

    const shown = await seenBy(ben, "pages", id);
    expect(shown).toMatchObject({ holder: sam.id, state: "another" });
    await expect(takeOver(ben, "pages", id, shown)).resolves.toMatchObject({
      status: 200,
    });
    expect((await rows(id)).map(({ holder }) => holder)).toEqual([ben.id]);
  });

  it("answers only for a document on the editor's website", async () => {
    const { id } = await make.pages();
    await types(ana, "pages", id, randomUUID());
    const shown = await seenBy(ben, "pages", id);
    const held = await rows(id);
    const elsewhere = { ...ben, selectedWebsite: otherSite };
    const stranger = await s.person(randomUUID());

    for (const person of [elsewhere, stranger]) {
      await expect(ask(person, "pages", id)).resolves.toMatchObject({
        status: 404,
      });
      await expect(takeOver(person, "pages", id, shown)).resolves.toMatchObject(
        { status: 404 },
      );
    }

    const reader = { ...ben, staffRole: null };
    await expect(ask(reader, "pages", id)).resolves.toMatchObject({
      status: 401,
    });
    await expect(takeOver(reader, "pages", id, shown)).resolves.toMatchObject({
      status: 401,
    });
    await expect(ask(ben, "pages", "no-id")).resolves.toMatchObject({
      status: 400,
    });
    await expect(rows(id)).resolves.toEqual(held);
  });
});
