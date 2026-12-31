import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import { readRows, readText } from "../../../fixtures/pg-results";

import type { CmsStack, Person } from "./cms-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-1353 an article can only be a leaf", () => {
  let s: CmsStack;
  let user: Person;
  const tenant = randomUUID();
  const pages = "/web-studio/api/pages";
  const start = "/web-studio/api/web-studio/create-from-template";
  const dated = { family: "article", articleDate: "2026-12-01" };

  beforeAll(async () => {
    s = await bootCmsStack();
    user = await s.person(tenant);
  }, 120_000);

  afterAll(async () => {
    s.created.reverse();
    await s.cleanup();
  }, 120_000);

  async function tree() {
    const { id: site } = await s.site(tenant);
    const editor = { ...user, selectedWebsite: site };
    const parent = await s.page(tenant, site, { slug: "parent" });

    const child = await s.page(tenant, site, {
      slug: "child",
      parentPage: parent.id,
    });

    const article = await s.page(tenant, site, { ...dated, slug: "news" });

    const snapshot = async () => {
      const { rows } = await s.admin.query(
        `select
          (select jsonb_agg(p order by id) from cms.pages p where site_id=$1) pages,
          (select jsonb_agg(v order by id) from cms._pages_v v where version_site_id=$1) versions,
          (select count(*) from cms.save_receipts where tenant=$2) receipts`,
        [site, tenant],
      );

      return readRows(rows);
    };

    return { editor, site, parent, child, article, snapshot };
  }

  const parentMessage = "Choose an ordinary page on this website";
  const familyMessage = "A page keeps the kind it was created with.";

  it("rejects creation, duplication and both starters below an article before saving any part", async () => {
    const { editor, site, child, article, snapshot } = await tree();
    const before = await snapshot();
    const data = { site, parentPage: article.id, slug: "new", title: "New" };

    for (const [path, body] of [
      [`${pages}?draft=true`, data],
      [`${pages}/${child.id}/duplicate?draft=true`, data],
      [start, { ...data, starterKey: "standard" }],
      [start, { ...data, starterKey: "article", ...dated }],
    ] as const) {
      const reply = await s.restAs(editor, "POST", path, body, {
        headers: { "x-asym-web-studio-save-key": randomUUID() },
      });

      expect(reply.status, JSON.stringify(reply.json)).toBe(400);
      expect(JSON.stringify(reply.json)).toContain(parentMessage);
      await expect(snapshot()).resolves.toEqual(before);
    }
  });

  it("does not change a parent's kind through duplication", async () => {
    const { editor, parent, snapshot } = await tree();
    const before = await snapshot();

    const reply = await s.restAs(
      editor,
      "POST",
      `${pages}/${parent.id}/duplicate?draft=true`,
      {
        ...dated,
        slug: "copy",
      },
    );

    expect(reply.status, JSON.stringify(reply.json)).toBe(400);
    expect(JSON.stringify(reply.json)).toContain(familyMessage);
    await expect(snapshot()).resolves.toEqual(before);
  });

  it.each(["save", "autosave"])(
    "refuses placement and family changes on %s without writing text or versions",
    async (mode) => {
      const { editor, parent, child, article, snapshot } = await tree();
      const before = await snapshot();

      for (const [page, change, message] of [
        [child, { parentPage: article.id }, parentMessage],
        [parent, dated, familyMessage],
      ] as const) {
        const reply = await s.restAs(
          editor,
          "PATCH",
          `${pages}/${page.id}?draft=true&depth=0&autosave=${mode === "autosave"}`,
          { ...change, title: "Must not be saved" },
          {
            headers: {
              "x-asym-web-studio-save-key": randomUUID(),
              "x-asym-web-studio-loaded-at": readText(page.updatedAt),
            },
          },
        );

        expect(reply.status, JSON.stringify(reply.json)).toBe(400);
        expect(JSON.stringify(reply.json)).toContain(message);
        await expect(snapshot()).resolves.toEqual(before);
      }
    },
  );

  it("guards direct Local API creates, individual and bulk saves, and service writes", async () => {
    const { site, parent, child, article, snapshot } = await tree();
    const before = await snapshot();
    const parentPage = article.id;

    const options = {
      collection: "pages",
      user,
      overrideAccess: false,
      draft: true,
    } as const;

    await expect(
      s.payload.create({
        ...options,
        data: { site, slug: "new", title: "New", parentPage },
      }),
    ).rejects.toMatchObject({
      status: 400,
      data: {
        errors: [
          {
            path: "parentPage",
            message:
              "Choose an ordinary page on this website above “New”, or move it to the top level.",
          },
        ],
      },
    });
    await expect(snapshot()).resolves.toEqual(before);

    for (const [page, data, path, message] of [
      [child, { parentPage }, "parentPage", parentMessage],
      [parent, dated, "family", familyMessage],
    ] as const) {
      const refusal = {
        status: 400,
        data: {
          errors: [
            {
              path,
              message:
                path === "family"
                  ? message
                  : `Choose an ordinary page on this website above “${readText(page.title)}”, or move it to the top level.`,
            },
          ],
        },
      };

      await expect(
        s.payload.update({ ...options, id: page.id, data }),
      ).rejects.toMatchObject(refusal);
      await expect(snapshot()).resolves.toEqual(before);

      const result = await s.payload.update({
        ...options,
        where: { id: { equals: page.id } },
        data,
      });

      expect(result.docs).toHaveLength(0);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]?.message).toContain(path);
      await expect(snapshot()).resolves.toEqual(before);
      await expect(
        s.service.serviceUpdate(s.payload, {
          collection: "pages",
          draft: true,
          id: page.id,
          data,
        }),
      ).rejects.toMatchObject(refusal);
      await expect(snapshot()).resolves.toEqual(before);
    }
  });

  it.each([
    [
      "page placement",
      "update cms.pages set parent_page_id=$1 where id=$2",
      "Choose another parent on this website.",
    ],
    [
      "latest draft placement",
      "update cms._pages_v set version_parent_page_id=$1 where parent_id=$2 and latest",
      "Choose another parent on this website.",
    ],
    [
      "parent kind",
      "update cms.pages set family='article' where id=$1",
      "Move or delete the pages below it first.",
    ],
    [
      "latest parent kind",
      "update cms._pages_v set version_family='article' where parent_id=$1 and latest",
      familyMessage,
    ],
  ])(
    "the database guards %s even without the form",
    async (_case, sql, message) => {
      const { parent, child, article, snapshot } = await tree();
      const before = await snapshot();
      await s.admin.query("begin");

      try {
        await s.admin.query("set local role cms_runtime");
        await expect(
          s.admin.query(
            sql,
            sql.includes("$2") ? [article.id, child.id] : [parent.id],
          ),
        ).rejects.toMatchObject({ code: "23503", message });
      } finally {
        await s.admin.query("rollback");
      }

      await expect(snapshot()).resolves.toEqual(before);
    },
  );

  it("copies a parent as a new article without moving any children to it", async () => {
    const { editor, site, parent, child } = await tree();

    const reply = await s.restAs(editor, "POST", start, {
      site,
      starterKey: "article",
      slug: "another-story",
      source: { id: parent.id, updatedAt: parent.updatedAt },
    });

    expect(reply.status, JSON.stringify(reply.json)).toBe(200);
    const id = readText(reply.json?.id);
    s.created.push(["pages", id]);
    expect(id).not.toBe(parent.id);

    const result = await s.admin.query(
      "select parent_id,version_family,version_parent_page_id from cms._pages_v where version_site_id=$1 and latest and parent_id=any($2::uuid[])",
      [site, [parent.id, child.id, id]],
    );

    expect(result.rows).toHaveLength(3);
    expect(result.rows).toEqual(
      expect.arrayContaining([
        {
          parent_id: parent.id,
          version_family: "standard",
          version_parent_page_id: null,
        },
        {
          parent_id: child.id,
          version_family: "standard",
          version_parent_page_id: parent.id,
        },
        {
          parent_id: id,
          version_family: "article",
          version_parent_page_id: null,
        },
      ]),
    );
  });

  it("retains the current placement on a text restore and refuses a historical change of kind", async () => {
    const { editor, parent, child, article, snapshot } = await tree();

    for (const doc of [parent, child]) {
      await s.service.serviceUpdate(s.payload, {
        collection: "pages",
        id: doc.id,
        draft: true,
        data: { title: "Later" },
      });
    }

    const old = await s.admin.query<{ id: string }>(
      "update cms._pages_v set version_parent_page_id=$2 where parent_id=$1 and latest is not true returning id",
      [child.id, article.id],
    );

    const restore = (version: string) =>
      s.restAs(
        editor,
        "POST",
        `${pages}/versions/${version}?depth=0&draft=true`,
        {},
      );

    const restored = await restore(readText(old.rows[0]?.id));
    expect(restored.status, JSON.stringify(restored.json)).toBe(200);

    const current = await s.admin.query(
      "select parent_page_id, version_parent_page_id, version_title from cms.pages p join cms._pages_v v on v.parent_id=p.id where p.id=$1 and latest",
      [child.id],
    );

    expect(current.rows).toEqual([
      {
        parent_page_id: parent.id,
        version_parent_page_id: parent.id,
        version_title: child.title,
      },
    ]);

    const older = await s.admin.query<{ id: string }>(
      "update cms._pages_v set version_family='article' where parent_id=$1 and latest is not true returning id",
      [parent.id],
    );

    const before = await snapshot();
    const refusal = await restore(readText(older.rows[0]?.id));
    expect(refusal.status, JSON.stringify(refusal.json)).toBe(400);
    expect(JSON.stringify(refusal.json)).toContain(familyMessage);
    await expect(snapshot()).resolves.toEqual(before);
  });
});
