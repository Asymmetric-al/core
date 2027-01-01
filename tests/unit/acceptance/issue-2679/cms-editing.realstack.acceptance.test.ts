import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import { newPublicForm } from "@asym/lib/cms/public-form";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { editingAnswer } from "../../../../apps/admin/src/cms/editor-calls";
import { editingCalls } from "./support/editing-calls";

import type { CmsStack, Person } from "./cms-harness";
import type { EditedKind } from "./support/editing-calls";

const tenant = randomUUID();
const site = randomUUID();
const otherSite = randomUUID();

const KINDS = ["pages", "navigation", "media", "forms"] as const;

const keepsSessions = (kind: EditedKind) =>
  kind === "pages" || kind === "navigation";

const addressOf = ({ id }: Person) => `${id}@e2e.asym.local`;

test.skipIf(!IN_MIGRATE_JOB)("migrate supplies its database", () => {
  expect(ADMIN_URL).not.toBe("");
});

describe.skipIf(!ADMIN_URL)("Who is editing a document", () => {
  let s: CmsStack;
  let ana: Person;
  let ben: Person;

  const make: Record<EditedKind, () => Promise<{ id: string }>> = {
    forms: async () => {
      const form = await s.service.serviceCreate(s.payload, {
        collection: "forms",
        data: {
          site,
          tenant,
          title: "Contact",
          definition: newPublicForm("general_inquiry"),
        },
      });

      s.created.push(["forms", form.id]);

      return form;
    },
    media: async () => await s.media(tenant),
    navigation: async () => {
      await s.admin.query("delete from cms.navigation where site_id=$1", [
        site,
      ]);

      return await s.navigation(tenant, site);
    },
    pages: async () => await s.page(tenant, site),
  };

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

  const { ask, leaves, seenBy, takeOver, types } = editingCalls(() => s);

  const signIn = async (person: Person) =>
    await ask(person, "pages", randomUUID());

  const locks = `select l.id, l.updated_at as at, u.principal_links_id as holder
    from cms.payload_locked_documents l
    join cms.payload_locked_documents_rels d on d.parent_id=l.id and d.path='document'
    join cms.payload_locked_documents_rels u on u.parent_id=l.id and u.path='user'
    where $1 in (d.pages_id,d.navigation_id,d.media_id,d.forms_id) order by l.updated_at desc`;

  const rows = async (id: string) =>
    (await s.admin.query<{ id: string; at: Date; holder: string }>(locks, [id]))
      .rows;

  const age = async (id: string) =>
    await s.admin.query(
      `update cms.payload_locked_documents set updated_at=clock_timestamp()-interval '301 seconds'
       where id in (select id from (${locks}) as held)`,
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
        `delete from cms.payload_locked_documents where id in (select id from (${locks}) as held)`,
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
