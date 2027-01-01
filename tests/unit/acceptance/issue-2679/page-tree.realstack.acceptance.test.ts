import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { z } from "zod";

import { createPayloadRequest } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import {
  isCallable,
  isObjectValue,
} from "../../../../apps/admin/lib/value-guards";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import type { CmsStack, Person } from "./cms-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("Page placement in the newest draft", () => {
  let s: CmsStack;
  let user: Person;
  const tenant = randomUUID();

  beforeAll(async () => {
    s = await bootCmsStack();
    user = await s.person(tenant);
  }, 120_000);

  afterAll(async () => {
    s.created.reverse();
    await s.cleanup();
  }, 120_000);

  const save = (
    id: string,
    data: Record<string, string | null>,
    autosave = false,
  ) =>
    s.payload.update({
      collection: "pages",
      id,
      data,
      user,
      draft: true,
      autosave,
      depth: 0,
      overrideAccess: false,
    });

  const waitUntilBlocked = async (pending: { done: boolean }) => {
    for (let attempt = 0; attempt < 400 && !pending.done; attempt++) {
      await delay(25);

      const blocked = await s.admin.query(
        "select from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))",
      );

      if (blocked.rows.length > 0) {
        return true;
      }
    }

    return false;
  };

  const readPlacement = async (id: string) =>
    (
      await s.admin.query<{
        slug: string;
        parent_page_id: string | null;
        version_slug: string;
        version_parent_page_id: string | null;
        version_title: string;
      }>(
        `select p.slug,
                p.parent_page_id,
                v.version_slug,
                v.version_parent_page_id,
                v.version_title
           from cms.pages p join cms._pages_v v on v.parent_id=p.id and v.latest
          where p.id=$1`,
        [id],
      )
    ).rows[0];

  it("resolves competing drafts with the same original address including home and full-length names", async () => {
    const { id } = await s.site(tenant);

    const file = readFileSync(
      "apps/admin/src/migrations/20261229_030000_page_tree.ts",
      "utf-8",
    );

    const [up, down] = [...file.matchAll(/execute\(sql`([\s\S]+?)`\)/g)].map(
      (match) => match[1],
    );

    if (!up || !down) {
      throw new Error("Missing page migration");
    }

    await s.admin.query("begin");

    try {
      await s.admin.query(down);
      const names = ["home", "x".repeat(80), "about"];

      for (const name of names) {
        const winner = randomUUID();
        const losers = [randomUUID(), randomUUID()];

        for (const page of [...losers, winner]) {
          const original = page === winner ? name : page;

          await s.admin.query(
            "insert into cms.pages(id,tenant,site_id,title,slug,family,_status) values($1,$2,$3,'Page',$4,'standard',$5)",
            [
              page,
              tenant,
              id,
              original,
              page === winner ? "published" : "draft",
            ],
          );
          await s.admin.query(
            "insert into cms._pages_v(parent_id,version_tenant,version_site_id,version_slug,latest) values ($1,$2,$3,$4,true)",
            [page, tenant, id, name],
          );
        }
      }

      await s.admin.query(up);

      const rows = await s.admin.query<{
        id: string;
        slug: string;
        version_slug: string;
        title: string;
        status: string;
      }>(
        "select p.id,p.slug,v.version_slug,p.title,p._status as status from cms.pages p join cms._pages_v v on v.parent_id=p.id where p.site_id=$1 and v.latest order by p.created_at,p.id",
        [id],
      );

      expect(rows.rows).toHaveLength(9);
      expect(
        rows.rows
          .filter((row) => row.status === "published")
          .map((row) => row.slug)
          .sort(),
      ).toEqual(names.toSorted());

      for (const row of rows.rows.filter((r) => r.status === "draft")) {
        expect(row.version_slug).toBe(row.slug);
        expect(
          names.map((name) => `${name.slice(0, 71)}-${row.id.slice(0, 8)}`),
        ).toContain(row.slug);
      }
    } finally {
      await s.admin.query("rollback");
    }
  });

  it("saves two edits while the website structure is locked, without rewriting placement", async () => {
    const { id } = await s.site(tenant);
    const a = await s.page(tenant, id, { slug: "one" });
    const b = await s.page(tenant, id, { slug: "two" });
    await s.admin.query("begin");

    try {
      await s.admin.query(
        "select pg_advisory_xact_lock(hashtextextended('page_tree:'||$1,0))",
        [id],
      );

      const before = await s.admin.query(
        "select id,xmin::text from cms.pages where site_id=$1 order by id",
        [id],
      );

      const result = await Promise.all([
        save(a.id, { title: "First edit" }, true),
        save(b.id, { title: "Second edit" }, true),
      ]);

      await s.admin.query(
        "select id from cms.pages where id=$1 for no key update",
        [a.id],
      );
      await s.admin.query("rollback");
      expect(result).toMatchObject([
        { title: "First edit" },
        { title: "Second edit" },
      ]);
      expect(
        (
          await s.admin.query(
            "select id,xmin::text from cms.pages where site_id=$1 order by id",
            [id],
          )
        ).rows,
      ).toEqual(before.rows);
    } finally {
      await s.admin.query("rollback");
    }
  }, 20_000);

  it("completes a page move when an earlier row writer also tries to move it", async () => {
    const { id } = await s.site(tenant);
    const parent = await s.page(tenant, id, { slug: "first" });

    const child = await s.page(tenant, id, {
      slug: "next",
      parentPage: parent.id,
    });

    await s.admin.query("begin");

    try {
      await s.admin.query(
        "select id from cms.pages where id=$1 for no key update",
        [child.id],
      );
      const saveChild = s.settle(save(child.id, { slug: "new" }));
      let waiting = false;

      for (let attempt = 0; attempt < 400 && !waiting; attempt++) {
        await delay(25);

        const blocked = await s.admin.query(
          "select from pg_stat_activity a where pg_backend_pid()=any(pg_blocking_pids(a.pid)) and exists(select from pg_locks l where l.pid=a.pid and l.locktype='advisory' and l.granted)",
        );

        waiting = blocked.rows.length > 0;
      }

      expect(waiting).toBe(true);

      await expect(
        s.admin.query("update cms.pages set parent_page_id=null where id=$1", [
          child.id,
        ]),
      ).rejects.toMatchObject({ code: "55P03" });
      await s.admin.query("rollback");
      await expect(saveChild).resolves.toMatchObject({ ok: true });
    } finally {
      await s.admin.query("rollback");
    }
  }, 20_000);

  it("ends a structural edit after a five second wait and preserves the draft", async () => {
    const { id } = await s.site(tenant);
    const page = await s.page(tenant, id, { slug: "first" });
    await s.admin.query("begin");

    try {
      await s.admin.query(
        "select pg_advisory_xact_lock(hashtextextended('page_tree:'||$1,0))",
        [id],
      );

      const write = s.settle(save(page.id, { slug: "second" }));
      const start = performance.now();
      const result = await Promise.race([write, delay(12_000, "waiting")]);

      await s.admin.query("rollback");
      await write;
      expect(performance.now() - start).toBeGreaterThan(4800);
      expect(result).toMatchObject({
        ok: false,
        status: 503,
        message:
          "Somebody else is changing the page structure. Your text is still here. Try again.",
      });
      expect(
        (
          await s.admin.query("select slug from cms.pages where id=$1", [
            page.id,
          ])
        ).rows,
      ).toEqual([{ slug: "first" }]);
    } finally {
      await s.admin.query("rollback");
    }
  }, 20_000);

  it("asks for another try when deleting a page and saving its menu wait for each other", async () => {
    const { id: siteId } = await s.site(tenant);
    const { id } = await s.page(tenant, siteId, { slug: "linked" });
    await s.navigation(tenant, siteId, [{ label: "Linked", page: id }]);
    const trigger = `pause_${id.replaceAll("-", "")}`;
    const menuSave = new Client({ connectionString: ADMIN_URL });
    await menuSave.connect();

    await s.admin
      .query(`create function cms.${trigger}() returns trigger language plpgsql as $$
      begin perform pg_advisory_xact_lock(hashtext('${id}')); return old; end; $$;
      create trigger ${trigger} before delete on cms.pages for each row
      when (old.id='${id}') execute function cms.${trigger}()`);

    try {
      await s.admin.query("select pg_advisory_lock(hashtext($1))", [id]);
      await menuSave.query("begin");
      await menuSave.query("set local deadlock_timeout='20s'");
      await menuSave.query(
        "select from cms.navigation_items where page_id=$1 for update",
        [id],
      );

      const deleting = Promise.allSettled([
        s.service.serviceDelete(s.payload, { collection: "pages", id }),
      ]);

      await expect(waitUntilBlocked({ done: false })).resolves.toBe(true);

      const linking = menuSave.query(
        "select from cms.pages where id=$1 for key share",
        [id],
      );

      await expect
        .poll(
          async () =>
            (
              await s.admin.query(
                "select from pg_stat_activity where cardinality(pg_blocking_pids(pid))>0",
              )
            ).rows.length,
          { interval: 25, timeout: 10_000 },
        )
        .toBe(2);
      await s.admin.query("select pg_advisory_unlock(hashtext($1))", [id]);
      const [deleted] = await deleting;
      assert(deleted.status === "rejected", "The deletion went through");
      const error = z.instanceof(Error).parse(deleted.reason);
      const config = s.payload.collections.pages?.config;
      assert(config);
      const req = await createPayloadRequest({ payload: s.payload });

      await expect(
        Promise.all(
          config.hooks.afterError.map(
            async (answer) =>
              await answer({ collection: config, context: {}, error, req }),
          ),
        ),
      ).resolves.toContainEqual({
        status: 503,
        response: {
          errors: [
            {
              message:
                "Somebody else is changing the page structure. Your text is still here. Try again.",
            },
          ],
        },
      });
      await expect(linking).resolves.toMatchObject({ rowCount: 1 });
    } finally {
      await menuSave.query("rollback");
      await menuSave.end();
      await s.admin.query("select pg_advisory_unlock_all()");
      await s.admin.query(`drop function cms.${trigger}() cascade`);
    }
  }, 40_000);

  it("changes an address on one page at a time while allowing a shared text edit", async () => {
    const { id } = await s.site(tenant);
    const a = await s.page(tenant, id, { slug: "one" });
    const b = await s.page(tenant, id, { slug: "two", parentPage: a.id });
    const c = await s.page(tenant, id, { slug: "three", parentPage: b.id });

    const update = (data: Record<string, string | null>, limit?: number) =>
      s.payload.update({
        collection: "pages",
        where: { id: { in: [a.id, b.id, c.id] } },
        limit,
        user,
        overrideAccess: false,
        draft: true,
        depth: 0,
        data,
      });

    const changes: Record<string, string | null>[] = [
      { slug: "a".repeat(70) },
      { parentPage: null },
      { family: "project" },
    ];

    for (const data of changes) {
      await expect(update(data)).rejects.toThrow(
        "Change the address of one page at a time.",
      );
    }

    await expect(update({ summary: "A new summary" })).resolves.toMatchObject({
      errors: [],
      docs: [
        { summary: "A new summary" },
        { summary: "A new summary" },
        { summary: "A new summary" },
      ],
    });

    const names = await s.admin.query(
      "select slug from cms.pages where site_id=$1 order by slug",
      [id],
    );

    expect(names.rows).toEqual([
      { slug: "one" },
      { slug: "three" },
      { slug: "two" },
    ]);

    const single = await update({ slug: "new" }, 1);
    expect(single.errors).toHaveLength(0);
    expect(single.docs).toMatchObject([{ slug: "new" }]);
  });

  it("uses the latest title in a refusal for a duplicate address", async () => {
    const { id } = await s.site(tenant);
    const named = await s.page(tenant, id, { slug: "team", title: "Team" });
    const other = await s.page(tenant, id, { slug: "about", title: "About" });
    await save(named.id, { title: "Our people" });
    await expect(save(other.id, { slug: "team" })).rejects.toHaveProperty(
      "data.errors",
      expect.arrayContaining([
        {
          path: "slug",
          message:
            "“Our people” already uses this address here. Choose another address for “About”.",
        },
      ]),
    );
  });

  it("restores the previous lock wait before the structural save finishes", async () => {
    const { id } = await s.site(tenant);
    const page = await s.page(tenant, id, { slug: "first" });
    const req = await s.reqFor(user);
    const transaction = await s.payload.db.beginTransaction();

    if (transaction === null) {
      throw new Error("The move needs a transaction");
    }

    try {
      req.transactionID = transaction;

      const { db } = z
        .object({
          db: z.custom<{
            execute: (query: string) => Promise<{ rows: readonly object[] }>;
          }>(
            (value) =>
              isObjectValue(value) &&
              "execute" in value &&
              isCallable(value.execute),
          ),
        })
        .parse(s.payload.db.sessions?.[String(transaction)]);

      const setting = async (query: string) =>
        z
          .object({ rows: z.array(z.object({ timeout: z.string() })) })
          .parse(await db.execute(query)).rows;

      const start = await setting(
        "select set_config('lock_timeout','1739ms',true) as timeout",
      );

      await s.payload.update({
        collection: "pages",
        id: page.id,
        req,
        user,
        overrideAccess: false,
        draft: true,
        data: { slug: "second" },
        depth: 0,
      });
      await expect(
        setting("select current_setting('lock_timeout') as timeout"),
      ).resolves.toEqual(start);
    } finally {
      await s.payload.db.rollbackTransaction(transaction);
    }
  });

  it("serializes list saves with editor moves and keeps both placements together", async () => {
    const { id } = await s.site(tenant);
    const parent = await s.page(tenant, id, { slug: "root" });
    const child = await s.page(tenant, id, { slug: "leaf" });

    const list = (summary: string) =>
      s.payload.update({
        collection: "pages",
        where: { id: { equals: child.id } },
        data: { summary },
        user,
        overrideAccess: false,
        draft: true,
        depth: 0,
      });

    await s.admin.query("begin");
    await s.admin.query(
      "select id from cms.pages where id=$1 for no key update",
      [child.id],
    );
    const state = { done: false };

    const write = list("First").finally(() => {
      state.done = true;
    });

    let waiting = false;

    try {
      for (
        let attempt = 0;
        attempt < 400 && !state.done && !waiting;
        attempt++
      ) {
        await delay(25);

        const blocked = await s.admin.query(
          "select from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))",
        );

        waiting = blocked.rows.length > 0;
      }
    } finally {
      await s.admin.query("rollback");
    }

    expect((await write).errors).toEqual([]);
    expect(waiting).toBe(true);

    for (let round = 0; round < 12; round++) {
      const opened = await s.payload.findByID({
        collection: "pages",
        id: child.id,
        user,
        draft: true,
        depth: 0,
        overrideAccess: false,
      });

      const [bulk, edit, other] = await Promise.all([
        list(`List ${round}`),
        s.restAs(
          { ...user, selectedWebsite: id },
          "PATCH",
          `/web-studio/api/pages/${child.id}?draft=true&depth=0`,
          {
            slug: `leaf-${round}`,
            parentPage: round % 2 ? parent.id : null,
            updatedAt:
              round % 3 === 0 ? z.string().parse(opened.updatedAt) : undefined,
          },
        ),
        save(child.id, { title: `Title ${round}` }),
      ]);

      expect(bulk.errors).toEqual([]);
      expect(
        round % 3 === 0 ? [200, 409] : [200],
        JSON.stringify(edit.json),
      ).toContain(edit.status);
      expect(other.id).toBe(child.id);

      const requestedParent = round % 2 ? parent.id : null;

      const latest = await s.admin.query<{
        same: boolean;
        slug: string;
        parent_page_id: string | null;
        version_slug: string;
        version_parent_page_id: string | null;
      }>(
        `select p.slug,
                p.parent_page_id,
                v.version_slug,
                v.version_parent_page_id,
                (p.slug,p.parent_page_id) is not distinct from (v.version_slug,v.version_parent_page_id) as same
           from cms.pages p join cms._pages_v v on v.parent_id=p.id and v.latest where p.id=$1`,
        [child.id],
      );

      expect(latest.rows).toHaveLength(1);
      expect(latest.rows[0]).toMatchObject(
        edit.status === 200
          ? {
              same: true,
              slug: `leaf-${round}`,
              parent_page_id: requestedParent,
              version_slug: `leaf-${round}`,
              version_parent_page_id: requestedParent,
            }
          : { same: true },
      );
    }
  }, 30_000);

  it("preserves a completed move during a text-only save without a loaded timestamp and refuses a stale explicit placement", async () => {
    const { id } = await s.site(tenant);
    const parent = await s.page(tenant, id, { slug: "root" });
    const child = await s.page(tenant, id, { slug: "leaf", title: "Start" });

    await s.admin.query("begin");
    const firstState = { done: false };
    let firstSave: Promise<unknown> | null = null;

    try {
      await s.admin.query(
        "select id from cms.pages where id=$1 for no key update",
        [child.id],
      );

      firstSave = save(child.id, { title: "New words" }).finally(() => {
        firstState.done = true;
      });

      await expect(waitUntilBlocked(firstState)).resolves.toBe(true);

      await s.admin.query(
        `update cms._pages_v
            set version_slug='moved',
                version_parent_page_id=$2,
                version_updated_at=now() + interval '1 second'
          where parent_id=$1 and latest`,
        [child.id, parent.id],
      );
      await s.admin.query("commit");
    } catch (error) {
      await s.admin.query("rollback");
      throw error;
    }

    await firstSave;
    await expect(readPlacement(child.id)).resolves.toEqual({
      slug: "moved",
      parent_page_id: parent.id,
      version_slug: "moved",
      version_parent_page_id: parent.id,
      version_title: "New words",
    });

    await s.admin.query("begin");
    const secondState = { done: false };
    let secondSave: Promise<{ ok: boolean; status?: number }> | null = null;

    try {
      await s.admin.query(
        "select id from cms.pages where id=$1 for no key update",
        [child.id],
      );

      secondSave = s
        .settle(
          save(child.id, {
            title: "Stale form",
            slug: "moved",
            parentPage: parent.id,
          }),
        )
        .finally(() => {
          secondState.done = true;
        });

      await expect(waitUntilBlocked(secondState)).resolves.toBe(true);

      await s.admin.query(
        `update cms._pages_v
            set version_slug='moved-again',
                version_parent_page_id=null,
                version_updated_at=now() + interval '2 seconds'
          where parent_id=$1 and latest`,
        [child.id],
      );
      await s.admin.query("commit");
    } catch (error) {
      await s.admin.query("rollback");
      throw error;
    }

    await expect(secondSave).resolves.toMatchObject({ ok: false, status: 409 });
    await expect(readPlacement(child.id)).resolves.toEqual({
      slug: "moved-again",
      parent_page_id: null,
      version_slug: "moved-again",
      version_parent_page_id: null,
      version_title: "New words",
    });
  }, 30_000);

  it.each([
    {
      name: "refuses a rename after an unseen move",
      data: () => ({ title: "Late", slug: "renamed" }),
      elsewhere: (parent: string) => ({ slug: "leaf", parent }),
      accepted: false,
    },
    {
      name: "refuses a move after an unseen rename",
      data: (parent: string) => ({ title: "Late", parentPage: parent }),
      elsewhere: () => ({ slug: "changed", parent: null }),
      accepted: false,
    },
    {
      name: "keeps an address and parent both stated",
      data: () => ({ title: "Late", slug: "renamed", parentPage: null }),
      elsewhere: (parent: string) => ({ slug: "leaf", parent }),
      accepted: true,
    },
  ])(
    "$name",
    async ({ data, elsewhere, accepted }) => {
      const { id } = await s.site(tenant);
      const parent = await s.page(tenant, id, { slug: "root" });
      const child = await s.page(tenant, id, { slug: "leaf", title: "Start" });
      const moved = elsewhere(parent.id);
      const state = { done: false };
      let late: ReturnType<typeof s.settle> | null = null;

      await s.admin.query("begin");

      try {
        await s.admin.query(
          "select pg_advisory_xact_lock(hashtextextended('page_tree:'||$1,0))",
          [id],
        );

        late = s.settle(save(child.id, data(parent.id))).finally(() => {
          state.done = true;
        });

        await expect(waitUntilBlocked(state)).resolves.toBe(true);

        await s.admin.query(
          `update cms._pages_v
            set version_slug=$2,
                version_parent_page_id=$3,
                version_updated_at=now() + interval '1 second'
          where parent_id=$1 and latest`,
          [child.id, moved.slug, moved.parent],
        );
        await s.admin.query("commit");
      } catch (error) {
        await s.admin.query("rollback");
        throw error;
      }

      await expect(late).resolves.toMatchObject(
        accepted ? { ok: true } : { ok: false, status: 409 },
      );

      const kept = accepted ? { slug: "renamed", parent: null } : moved;

      await expect(readPlacement(child.id)).resolves.toEqual({
        slug: kept.slug,
        parent_page_id: kept.parent,
        version_slug: kept.slug,
        version_parent_page_id: kept.parent,
        version_title: accepted ? "Late" : "Start",
      });
    },
    30_000,
  );

  it("names the edited field when a page with children changes role", async () => {
    const { id } = await s.site(tenant);
    const a = await s.page(tenant, id, { slug: "one" });
    const b = await s.page(tenant, id, { slug: "two", parentPage: a.id });

    for (const [path, value, message] of [
      ["slug", "home", "Move or delete the pages below it first."],
      ["family", "project", "A page keeps the kind it was created with."],
    ] as const) {
      await expect(save(a.id, { [path]: value })).rejects.toHaveProperty(
        "data.errors",
        expect.arrayContaining([{ path, message }]),
      );
    }

    await expect(save(b.id, { family: "missionary" })).rejects.toHaveProperty(
      "data.errors",
      expect.arrayContaining([
        {
          path: "parentPage",
          message: "Keep worker and fund pages at the top level.",
        },
      ]),
    );
  });

  it("allows the same part below different pages, frees the previous draft name and protects the newest autosave", async () => {
    const { id } = await s.site(tenant);
    const a = await s.page(tenant, id, { slug: "about" });
    const b = await s.page(tenant, id, { slug: "work" });
    const child = await s.page(tenant, id, { slug: "team", parentPage: a.id });
    await expect(
      s.page(tenant, id, { slug: "team", parentPage: b.id }),
    ).resolves.toMatchObject({ parentPage: b.id });
    await save(child.id, { slug: "people" }, true);
    await save(child.id, { slug: "staff" }, true);
    await expect(
      s.page(tenant, id, { slug: "team", parentPage: a.id }),
    ).resolves.toMatchObject({ slug: "team" });
    await expect(
      s.settle(s.page(tenant, id, { slug: "staff", parentPage: a.id })),
    ).resolves.toMatchObject({ ok: false, paths: ["slug"] });
    await expect(s.settle(save(a.id, { slug: "work" }))).resolves.toMatchObject(
      { ok: false, paths: ["slug"] },
    );
  });

  it("a duplicate cannot claim the original page's position", async () => {
    const { id } = await s.site(tenant);
    const parent = await s.page(tenant, id, { slug: "parent" });

    const child = await s.page(tenant, id, {
      slug: "team",
      parentPage: parent.id,
    });

    const duplicate = await s.settle(
      s.payload.create({
        collection: "pages",
        draft: true,
        overrideAccess: false,
        user,
        duplicateFromID: child.id,
        depth: 0,
        data: {
          site: id,
          title: "Another team",
          slug: "team",
          parentPage: parent.id,
        },
      }),
    );

    expect(duplicate).toMatchObject({ ok: false, paths: ["slug"] });
  });

  it("allows a reserved word deeper in a path and rejects wrong parents, cycles and reserved prefixes including descendants", async () => {
    const { id } = await s.site(tenant);
    const a = await s.page(tenant, id, { slug: "about" });
    const b = await s.page(tenant, id, { slug: "admin", parentPage: a.id });
    const c = await s.page(tenant, id, { slug: "team", parentPage: b.id });
    const home = await s.page(tenant, id, { slug: "home" });
    const other = await s.page(tenant, (await s.site(tenant)).id);
    const foreign = randomUUID();
    const outside = await s.page(foreign, (await s.site(foreign)).id);

    for (const parentPage of [a.id, c.id, home.id, other.id, outside.id]) {
      await expect(s.settle(save(a.id, { parentPage }))).resolves.toMatchObject(
        { ok: false, paths: ["parentPage"] },
      );
    }

    for (const slug of [
      "give",
      "missionaries",
      "index",
      "stuff/more",
      "a".repeat(81),
      "home",
      "a--b",
    ]) {
      await expect(s.settle(save(a.id, { slug }))).resolves.toMatchObject({
        ok: false,
      });
    }

    await expect(
      s.service.serviceDelete(s.payload, { collection: "pages", id: a.id }),
    ).rejects.toThrow("Move or delete the 2 pages below it first.");
  });

  it("counts the deepest child and all separators against the limits", async () => {
    const { id } = await s.site(tenant);
    const a = await s.page(tenant, id, { slug: "a" });
    let parentPage = a.id;

    for (let i = 1; i < 10; i++) {
      const child = await s.page(tenant, id, { slug: "part", parentPage });
      parentPage = child.id;
    }

    const top = await s.page(tenant, id, { slug: "other" });
    await expect(
      s.settle(save(a.id, { parentPage: top.id })),
    ).resolves.toMatchObject({ ok: false });

    const b = await s.page(tenant, id, {
      slug: "b".repeat(80),
      parentPage: top.id,
    });

    await s.page(tenant, id, { slug: "c".repeat(80), parentPage: b.id });
    await save(top.id, { slug: "x".repeat(38) });
    await expect(
      s.settle(save(top.id, { slug: "x".repeat(39) })),
    ).resolves.toMatchObject({ ok: false });
  });

  it("restores text without restoring the old parent or address", async () => {
    const { id } = await s.site(tenant);
    const a = await s.page(tenant, id, { slug: "about" });
    const b = await s.page(tenant, id, { slug: "team", title: "First" });

    const {
      rows: [version],
    } = await s.admin.query<{ id: string }>(
      "select id from cms._pages_v where parent_id=$1 and latest",
      [b.id],
    );

    if (!version) {
      throw new Error("No previous draft");
    }

    await save(b.id, { slug: "staff", title: "Second", parentPage: a.id });
    await expect(
      s.payload.restoreVersion({
        collection: "pages",
        id: version.id,
        depth: 0,
        user,
        draft: true,
        overrideAccess: false,
      }),
    ).resolves.toMatchObject({
      title: "First",
      slug: "staff",
      parentPage: a.id,
    });
  });

  it("serializes crossed moves and simultaneous sibling claims", async () => {
    const { id } = await s.site(tenant);
    const a = await s.page(tenant, id, { slug: "a" });
    const b = await s.page(tenant, id, { slug: "b" });

    const moves = await Promise.all([
      s.settle(save(a.id, { parentPage: b.id })),
      s.settle(save(b.id, { parentPage: a.id })),
    ]);

    expect(moves.filter((m) => m.ok)).toHaveLength(1);

    const claims = await Promise.all(
      [a, b].map(() =>
        s.settle(s.page(tenant, id, { slug: "new", parentPage: a.id })),
      ),
    );

    expect(claims.filter((m) => m.ok)).toHaveLength(1);
    expect(claims.find((m) => !m.ok)).toMatchObject({ paths: ["slug"] });
  });
});
