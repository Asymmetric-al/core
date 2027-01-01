import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";
import { isString } from "../../../../apps/admin/lib/value-guards";
import { handleFormStateLocking } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/handleFormStateLocking.js";
import { withOrganizationLocks } from "../../../../apps/admin/src/cms/document-locks";
import { loadWithLimits } from "../../../fixtures/cms-capacity";
import {
  readColumn,
  readRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";

import type { PgQueryPool } from "../../../../apps/admin/src/cms/ports/service-port";
import type { HistorySelection } from "../../../../apps/admin/src/cms/ports/page-history-port";
import type { CmsStack, Person } from "./cms-harness";

const tenant = randomUUID();
const site = randomUUID();
const otherSite = randomUUID();
const loaded = "x-asym-web-studio-loaded-at";
const saveKey = "x-asym-web-studio-save-key";

test.skipIf(!IN_MIGRATE_JOB)("migrate supplies its database", () => {
  expect(ADMIN_URL).not.toBe("");
});

function planRows(input: unknown): number {
  const node = readRow(input);
  const children = node.Plans;

  const rows = Object.hasOwn(node, "Relation Name")
    ? (Number(node["Actual Rows"]) +
        Number(node["Rows Removed by Filter"] ?? 0)) *
      Number(node["Actual Loops"])
    : 0;

  return (
    rows +
    (Array.isArray(children)
      ? children.reduce<number>(
          (sum, child: unknown) => sum + planRows(child),
          0,
        )
      : 0)
  );
}

function readHistoryEntries(result: unknown): unknown[] {
  const entries: unknown = readColumn(result, "entries");

  if (!Array.isArray(entries)) {
    throw new TypeError("Expected history entries");
  }

  return entries;
}

describe.skipIf(!ADMIN_URL)("Page history through Payload REST", () => {
  let s: CmsStack;
  let ana: Person;
  let ben: Person;

  beforeAll(async () => {
    s = await bootCmsStack();
    ana = { ...(await s.person(tenant)), selectedWebsite: site };
    ben = { ...(await s.person(tenant)), selectedWebsite: site };
    await s.site(tenant, site);
    await s.site(tenant, otherSite);
  }, 120_000);

  afterAll(async () => {
    await s?.admin.query("delete from cms.save_receipts where tenant=$1", [
      tenant,
    ]);
    await s?.cleanup();
  });

  async function latest(page: string) {
    const result = await s.admin.query<{
      id: string;
      title: string;
      slug: string;
      saved: Date;
    }>(
      "select id, version_title as title, version_slug as slug, version_updated_at as saved from cms._pages_v where parent_id=$1 and latest",
      [page],
    );

    expect(result.rows).toHaveLength(1);
    const [row] = result.rows;

    if (!row) {
      throw new Error("No draft");
    }

    return row;
  }

  async function save(
    person: Person,
    id: string,
    title: string,
    autosave = true,
  ) {
    const { saved } = await latest(id);

    const reply = await s.restAs(
      person,
      "PATCH",
      `/web-studio/api/pages/${id}?depth=0&draft=true&autosave=${autosave}`,
      { title, slug: `today-${id}` },
      { headers: { [loaded]: saved.toISOString(), [saveKey]: randomUUID() } },
    );

    expect(reply.status, JSON.stringify(reply.json)).toBe(200);

    return await latest(id);
  }

  const restore = (
    person: Person,
    version: string,
    saved: Date,
    key = randomUUID(),
  ) =>
    s.restAs(
      person,
      "POST",
      `/web-studio/api/pages/versions/${version}?draft=true`,
      undefined,
      {
        headers: { [loaded]: saved.toISOString(), [saveKey]: key },
      },
    );

  const editorCall = "x-asym-web-studio-editor-call";
  const generationHeader = "x-asym-web-studio-lock-generation";

  async function enterPage(person: Person, id: string, tab: string) {
    const check = withOrganizationLocks(
      async (
        args: Parameters<typeof handleFormStateLocking>[0] & {
          returnLockStatus: boolean;
        },
      ) => (args.returnLockStatus ? await handleFormStateLocking(args) : null),
    );

    return await check({
      req: await s.reqFor(person, new Headers({ [editorCall]: `${tab}:1` })),
      collectionSlug: "pages",
      id,
      returnLockStatus: true,
      updateLastEdited: true,
    });
  }

  async function waitForBlock(depth: number) {
    const deadline = Date.now() + 5000;

    while (Date.now() < deadline) {
      await s.admin.query("select pg_stat_clear_snapshot()");

      const { rows } = await s.admin.query(
        `with recursive waiting(pid,depth) as (
          select pg_backend_pid(),0 union all
          select a.pid,w.depth+1 from pg_stat_activity a join waiting w on w.pid=any(pg_blocking_pids(a.pid))
          where w.depth<$1) select 1 from waiting where depth=$1`,
        [depth],
      );

      if (rows.length) {
        return;
      }

      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
    }

    throw new Error("The editor did not reach the lock");
  }

  it("orders a single page deletion and a takeover waiting for the same page", async () => {
    const { id } = await s.page(tenant, site);
    const tab = randomUUID();
    const { saved } = await latest(id);
    await enterPage(ana, id, tab);

    const lock = readRowId(
      (
        await s.admin.query(
          "select parent_id as id from cms.payload_locked_documents_rels where pages_id=$1",
          [id],
        )
      ).rows[0],
    );

    await s.admin.query("begin");

    try {
      await s.admin.query(
        "select id from cms.pages where id=$1 for no key update",
        [id],
      );

      const deleting = s.service.serviceDelete(s.payload, {
        collection: "pages",
        id,
      });

      await waitForBlock(1);

      const taking = s.restAs(
        ben,
        "PATCH",
        `/web-studio/api/payload-locked-documents/${lock}`,
        {},
        {
          headers: {
            [editorCall]: `${randomUUID()}:2`,
            [loaded]: saved.toISOString(),
            [generationHeader]: "0",
          },
        },
      );

      await waitForBlock(2);
      await s.admin.query("commit");
      const [, refused] = await Promise.all([deleting, taking]);
      expect(refused.status, JSON.stringify(refused.json)).toBe(409);
      expect(JSON.stringify(refused.json)).toContain(
        "Reload before taking over",
      );

      const remaining = await s.admin.query(
        "select 1 from cms.pages where id=$1",
        [id],
      );

      expect(remaining.rows).toHaveLength(0);
    } finally {
      await s.admin.query("rollback");
    }
  });

  it("orders an autosave and a takeover when the save has already claimed the lock", async () => {
    const { id } = await s.page(tenant, site);
    const tab = randomUUID();
    const { saved } = await latest(id);
    await enterPage(ana, id, tab);

    const lock = readRowId(
      (
        await s.admin.query(
          "select parent_id as id from cms.payload_locked_documents_rels where pages_id=$1",
          [id],
        )
      ).rows[0],
    );

    const trigger = `pause_${id.replaceAll("-", "")}`;

    await s.admin
      .query(`create function cms.${trigger}() returns trigger language plpgsql as $$
      begin perform pg_advisory_xact_lock(hashtext('${id}')); return old; end; $$;
      create trigger ${trigger} after delete on cms.payload_locked_documents for each row
      when (old.id='${lock}') execute function cms.${trigger}()`);

    await s.admin.query("select pg_advisory_lock(hashtext($1))", [id]);

    try {
      const writing = s.restAs(
        ana,
        "PATCH",
        `/web-studio/api/pages/${id}?draft=true&autosave=true`,
        { title: "From Ana" },
        {
          headers: {
            [loaded]: saved.toISOString(),
            [saveKey]: randomUUID(),
            [editorCall]: `${tab}:2`,
          },
        },
      );

      await waitForBlock(1);

      const taking = s.restAs(
        ben,
        "PATCH",
        `/web-studio/api/payload-locked-documents/${lock}`,
        {},
        {
          headers: {
            [editorCall]: `${randomUUID()}:2`,
            [loaded]: saved.toISOString(),
            [generationHeader]: "0",
          },
        },
      );

      await waitForBlock(2);
      await s.admin.query("select pg_advisory_unlock(hashtext($1))", [id]);
      const answers = await Promise.all([writing, taking]);

      expect(answers.map(({ status }) => status)).toEqual([200, 409]);
      await expect(latest(id)).resolves.toMatchObject({ title: "From Ana" });
    } finally {
      await s.admin.query("select pg_advisory_unlock_all()");
      await s.admin.query(`drop function cms.${trigger}() cascade`);
    }
  });

  it("reports another editor while their lease outlasts the lock timestamp", async () => {
    const { id } = await s.page(tenant, site);
    await enterPage(ana, id, randomUUID());
    const before = await latest(id);

    await s.admin.query(
      `update cms.payload_locked_documents set updated_at=clock_timestamp()-interval '301 seconds'
       where id in (select parent_id from cms.payload_locked_documents_rels where pages_id=$1)`,
      [id],
    );

    const reply = await s.restAs(
      ben,
      "PATCH",
      `/web-studio/api/pages/${id}?depth=0&draft=true&autosave=true`,
      { title: "From another editor" },
      {
        headers: {
          [loaded]: before.saved.toISOString(),
          [saveKey]: randomUUID(),
          [editorCall]: `${randomUUID()}:1`,
        },
      },
    );

    expect(reply.status, JSON.stringify(reply.json)).toBe(423);
    expect(JSON.stringify(reply.json)).not.toContain("another tab");
    await expect(latest(id)).resolves.toEqual(before);
  });

  it("explains an editing tab on a page command sent from the list", async () => {
    const { id } = await s.page(tenant, site);
    await enterPage(ana, id, randomUUID());
    const before = await latest(id);

    const reply = await s.restAs(
      ana,
      "PATCH",
      `/web-studio/api/pages/${id}?draft=true&depth=0`,
      { parentPage: null },
      {
        headers: {
          [loaded]: before.saved.toISOString(),
          [editorCall]: `${randomUUID()}:1`,
        },
      },
    );

    expect(reply.status).toBe(409);
    expect(reply.json).toMatchObject({
      errors: [
        {
          message:
            "You have this page open for editing in another tab. Save and close it there, then try again.",
          data: { code: "editing_moved" },
        },
      ],
    });
    await expect(latest(id)).resolves.toEqual(before);
  });

  it("shows a second tab who holds the page after a first autosave", async () => {
    const { id } = await s.page(tenant, site);
    const tab = randomUUID();
    await enterPage(ana, id, tab);
    const { saved } = await latest(id);

    const reply = await s.restAs(
      ana,
      "PATCH",
      `/web-studio/api/pages/${id}?depth=0&draft=true&autosave=true`,
      { title: "In progress" },
      {
        headers: {
          [loaded]: saved.toISOString(),
          [saveKey]: randomUUID(),
          [editorCall]: `${tab}:2`,
        },
      },
    );

    expect(reply.status, JSON.stringify(reply.json)).toBe(200);

    const locks = await s.restAs(
      ana,
      "GET",
      `/web-studio/api/payload-locked-documents?depth=0&where[document.value][equals]=${id}`,
      undefined,
      { headers: { [editorCall]: `${randomUUID()}:1` } },
    );

    expect(locks.json).toMatchObject({
      docs: [{ anotherTab: true, editorGeneration: 0 }],
    });
  });

  it.each(["same person", "different person", "departing person"])(
    "seals the current draft in the transfer transaction for a second tab of the %s",
    async (who) => {
      const { id } = await s.page(tenant, site);
      const current = await save(ana, id, "Before transfer");
      const editor = who === "same person" ? ana : ben;
      const tab = randomUUID();

      const lockId = readRowId(
        await s.payload.db.create({
          collection: "payload-locked-documents",
          data: {
            document: { relationTo: "pages", value: id },
            user: { relationTo: "principal-links", value: ana.id },
          },
          req: await s.reqFor(ana),
        }),
      );

      const path = `/web-studio/api/payload-locked-documents/${lockId}`;

      const transfer = (generation: number, saved = current.saved) =>
        s.restAs(
          editor,
          "PATCH",
          path,
          {},
          {
            headers: {
              [loaded]: saved.toISOString(),
              "x-asym-web-studio-editor-call": `${tab}:2`,
              "x-asym-web-studio-lock-generation": String(generation),
            },
          },
        );

      const state = async () =>
        (
          await s.admin.query<{
            autosave: boolean;
            actor: string | null;
            holder: string;
          }>(
            `select v.autosave, c.actor, u.principal_links_id as holder
       from cms._pages_v v left join cms.page_checkpoints c on c.version_id=v.id and c.cause='taken_over'
       cross join cms.payload_locked_documents_rels u where v.id=$1 and u.parent_id=$2 and u.path='user'`,
            [current.id, lockId],
          )
        ).rows;

      const before = [{ autosave: true, actor: null, holder: ana.id }];
      const trigger = `stop_${randomUUID().replaceAll("-", "")}`;

      try {
        await expect(transfer(0, new Date(0))).resolves.toMatchObject({
          status: 409,
        });
        await expect(state()).resolves.toEqual(before);

        for (const target of [
          `insert on cms.page_checkpoints for each row when (new.page_id='${id}' and new.cause='taken_over')`,
          `insert on cms.payload_kv for each row when (new.key='studio-lease:pages:${id}')`,
        ]) {
          await s.admin
            .query(`create function cms.${trigger}() returns trigger language plpgsql as $$
            begin raise exception 'Stop transfer'; end; $$;
          create trigger ${trigger} after ${target} execute function cms.${trigger}()`);

          try {
            await expect(transfer(0)).resolves.toMatchObject({ status: 500 });
          } finally {
            await s.admin.query(`drop function cms.${trigger}() cascade`);
          }

          await expect(state()).resolves.toEqual(before);
        }

        const accepted = await transfer(0);
        expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
        expect(accepted.json).toMatchObject({ doc: { editorGeneration: 1 } });
        await expect(state()).resolves.toEqual([
          { autosave: false, actor: editor.id, holder: editor.id },
        ]);
        await expect(transfer(0)).resolves.toMatchObject({ status: 409 });
        const locks = `/web-studio/api/payload-locked-documents?depth=0&where[document.value][equals]=${id}&where[document.relationTo][equals]=pages&where[user.value][equals]=${editor.id}`;
        const leftTab = randomUUID();

        const otherTab = await s.restAs(editor, "GET", locks, undefined, {
          headers: { "x-asym-web-studio-editor-call": `${leftTab}:1` },
        });

        expect(otherTab.json).toMatchObject({
          docs: [{ id: lockId, editorGeneration: 1, anotherTab: true }],
        });
        await s.restAs(editor, "DELETE", locks, undefined, {
          headers: { "x-asym-web-studio-editor-left": `${leftTab}:2` },
        });
        await expect(state()).resolves.toEqual([
          { autosave: false, actor: editor.id, holder: editor.id },
        ]);

        const edit = (session: string, generation: number) =>
          s.restAs(
            editor,
            "PATCH",
            `/web-studio/api/pages/${id}?depth=0&draft=true&autosave=true`,
            { title: "After transfer" },
            {
              headers: {
                [loaded]: current.saved.toISOString(),
                [saveKey]: randomUUID(),
                "x-asym-web-studio-editor-call": `${session}:3`,
                "x-asym-web-studio-lock-generation": String(generation),
              },
            },
          );

        await expect(edit(randomUUID(), 1)).resolves.toMatchObject({
          status: 409,
          json: {
            errors: [
              {
                data: {
                  code: "editing_moved",
                  savedAt: current.saved.toISOString(),
                  loadedAt: current.saved.toISOString(),
                },
              },
            ],
          },
        });
        await expect(edit(tab, 0)).resolves.toMatchObject({ status: 409 });
        await expect(edit(tab, 1)).resolves.toMatchObject({ status: 200 });
        const newest = await latest(id);
        expect(newest.id).not.toBe(current.id);
        const returning = randomUUID();
        const status = await enterPage(ana, id, returning);
        const holder: unknown = status?.user;
        expect(isString(holder) ? holder : readRowId(holder)).toBe(editor.id);

        const open = await s.restAs(ana, "GET", locks, undefined, {
          headers: { [editorCall]: `${returning}:2` },
        });

        expect(open.json).toMatchObject({
          docs: [
            { id: lockId, editorGeneration: 1, anotherTab: editor === ana },
          ],
        });

        const response =
          who === "departing person"
            ? await s.restAs(ben, "DELETE", locks, undefined, {
                headers: { "x-asym-web-studio-editor-left": `${tab}:4` },
              })
            : await s.restAs(
                ana,
                "PATCH",
                path,
                {},
                {
                  headers: {
                    [editorCall]: `${returning}:3`,
                    [loaded]: newest.saved.toISOString(),
                    [generationHeader]: "1",
                  },
                },
              );

        expect(response.status, JSON.stringify(response.json)).toBe(200);

        if (who === "departing person") {
          await save(ana, id, "Next writer");
        }
      } finally {
        await s.admin.query(
          "delete from cms.payload_locked_documents where id=$1",
          [lockId],
        );
      }
    },
  );

  it("looks through an autosave per draft for publication keys and stops at the candidate limit", async () => {
    const { pageHistoryKeys } =
      await import("../../../../apps/admin/src/cms/ports/page-history-port");

    const { id } = await s.page(tenant, site);
    const scope = { pageId: id, tenantId: tenant, siteId: site };

    await s.admin.query(
      `insert into cms._pages_v(parent_id,version_tenant,version_site_id,version_title,updated_at,autosave)
       select $1,$2,$3,'Save '||i,date_trunc('milliseconds',now())+interval '1 day'-i*interval '1 minute',i%2=0
       from generate_series(1,100) i`,
      [id, tenant, site],
    );

    const { rows } = await s.admin.query<{ id: string; updated_at: Date }>(
      "select id,updated_at from cms._pages_v where parent_id=$1 order by updated_at desc,id desc limit 80",
      [id],
    );

    const ids = rows.map((row) => row.id);
    const chosen = rows[38];

    if (!chosen) {
      throw new Error("Expected twenty saves and their autosaves");
    }

    const keys = (selection?: HistorySelection) =>
      s.service.readPageHistoryKeys(s.payload, scope, selection);

    await expect.soft(keys()).resolves.toEqual(ids.slice(0, 40));
    await expect
      .soft(keys({ version: chosen.id }))
      .resolves.toEqual(ids.slice(38, 40));

    const next: HistorySelection = {
      before: [chosen.updated_at.toISOString(), chosen.id],
    };

    await expect.soft(keys(next)).resolves.toEqual(ids.slice(39, 80));

    await s.admin.query(
      "update cms._pages_v set autosave=true where parent_id=$1",
      [id],
    );

    const counts: number[] = [];

    const measured: PgQueryPool = {
      async query(sql, params) {
        const result = await s.admin.query(sql, [...params]);
        counts.push(result.rows.length);

        return result;
      },
    };

    await expect(pageHistoryKeys(measured, scope)).resolves.toBeNull();
    await expect(
      pageHistoryKeys(measured, scope, { version: chosen.id }),
    ).resolves.toBeNull();
    expect(counts).toEqual([42, 4]);
  });

  it("bounds the rows visited for the first, next and selected history reads", async () => {
    const { menuHistoryRows, pageHistoryKeys, pageHistoryRows } =
      await import("../../../../apps/admin/src/cms/ports/page-history-port");

    const page = await s.page(tenant, site);
    const second = await s.page(tenant, site);
    const menuSite = randomUUID();
    await s.site(tenant, menuSite);
    const menu = await s.navigation(tenant, menuSite);

    await s.admin.query(
      `with saved as (
         insert into cms._pages_v (parent_id, version_tenant, version_site_id, version_title, updated_at)
         select p,$1,$2,'Save '||i,date_trunc('milliseconds',now())-(i+case when p=$3 then 6000 else 0 end)*interval '1 minute'
         from generate_series(1,6000) i cross join unnest(array[$3,$4]::uuid[]) p
         returning id, parent_id
       ) insert into cms.page_checkpoints (tenant,page_id,version_id,cause,actor)
         select $1,parent_id,id,'saved',$5 from saved`,
      [tenant, site, page.id, second.id, ana.id],
    );
    await s.admin.query(
      `insert into cms.menu_checkpoints (tenant,site_id,menu_id,saved_at,cause,snapshot)
       select n.tenant,n.site_id,n.id,n.updated_at-i*interval '1 minute',event,
         jsonb_build_object('schemaVersion',1,'label','Menu '||i,'purpose',n.purpose,'items','[]'::jsonb)
       from cms.navigation n cross join generate_series(1,6000) i
       cross join unnest(array['saved','conflict']) event where n.id=$1`,
      [menu.id],
    );
    await s.admin.query(
      "analyze cms._pages_v, cms.page_checkpoints, cms.menu_checkpoints",
    );
    const visit = { rows: 0 };

    const measured: PgQueryPool = {
      async query(sql, params) {
        const { rows } = await s.admin.query(
          `explain (analyze, timing off, format json) ${sql}`,
          [...params],
        );

        const plans = readColumn(rows[0], "QUERY PLAN");

        if (!Array.isArray(plans)) {
          throw new TypeError("Expected a PostgreSQL plan");
        }

        visit.rows += planRows(readColumn(plans[0], "Plan"));

        return await s.admin.query(sql, [...params]);
      },
    };

    for (const kind of ["page", "menu"]) {
      const counts: number[] = [];

      const read = async (selection?: HistorySelection) => {
        visit.rows = 0;
        const scope = { tenantId: tenant, siteId: site, pageId: page.id };

        if (kind === "page") {
          await pageHistoryKeys(measured, scope, selection);
        }

        const rows =
          kind === "page"
            ? await pageHistoryRows(measured, scope, new Map(), selection)
            : await menuHistoryRows(
                measured,
                { tenantId: tenant, siteId: menuSite, menuId: menu.id },
                selection,
              );

        counts.push(visit.rows);

        return rows;
      };

      const first = await read();
      expect(first).toHaveLength(20);
      const end = first.at(-1);

      if (!end) {
        throw new Error("Expected a history cursor");
      }

      const date = "updated_at" in end ? end.updated_at : end.saved;
      const next = await read({ before: [date.toISOString(), end.id] });
      expect(next).toHaveLength(20);
      expect(next[0]?.id).toBe(end.previous);
      const chosen = await read({ version: end.id });
      expect(chosen).toHaveLength(1);
      expect(chosen[0]?.id).toBe(end.id);
      expect(chosen[0]?.previous).toBe(end.previous);

      const [initial, older, single] = counts;
      expect.soft(initial, `${kind} first`).toBeGreaterThan(0);
      expect.soft(initial, `${kind} first`).toBeLessThanOrEqual(200);
      expect.soft(older, `${kind} next`).toBeLessThanOrEqual(200);
      expect.soft(single, `${kind} selected`).toBeLessThanOrEqual(20);
    }
  });

  it("pages a protected menu history without skipping a save or losing the preceding summary", async () => {
    const menuSite = randomUUID();
    await s.site(tenant, menuSite);
    const person = { ...ana, selectedWebsite: menuSite };
    const menu = await s.navigation(tenant, menuSite);
    const scope = { tenantId: tenant, siteId: menuSite, menuId: menu.id };

    await s.admin.query(
      `insert into cms.menu_checkpoints (tenant,site_id,menu_id,saved_at,cause,snapshot)
       select n.tenant,n.site_id,n.id,n.updated_at-i*interval '1 minute',event,
         jsonb_build_object('schemaVersion',1,'label','Menu '||i,'purpose',n.purpose,'items','[]'::jsonb)
       from cms.navigation n cross join generate_series(1,143) i
       cross join unnest(array['saved','conflict']) event where n.id=$1`,
      [menu.id],
    );
    await s.service.pruneMenuVersions(s.payload, scope, new Set());

    const { rows } = await s.admin.query<{ id: string }>(
      "select id from cms.menu_checkpoints where menu_id=$1 and cause='saved' order by saved_at desc",
      [menu.id],
    );

    expect(rows).toHaveLength(143);
    const url = `/web-studio/api/web-studio/menu-history?menu=${menu.id}`;
    const first = await s.restAs(person, "GET", url);
    expect(first.status).toBe(200);
    const firstBatch = readHistoryEntries(first.json);
    expect(firstBatch).toHaveLength(20);
    expect(firstBatch.at(-1)).toMatchObject({
      title: "Menu 20",
      summary: "Changed name",
    });
    const cursor = readText(readColumn(first.json, "before"));
    expect(cursor.split(",")[1]).toBe(rows[19]?.id);
    const second = `${url}&before=${encodeURIComponent(cursor)}`;
    const next = await s.restAs(person, "GET", second);
    expect(readHistoryEntries(next.json)[0]).toMatchObject({
      title: "Menu 21",
    });
    await expect(s.restAs(person, "GET", second)).resolves.toEqual(next);
    const seen = firstBatch.map((row) => readRowId(row));
    let batch = next;

    for (let page = 2; page <= 8; page += 1) {
      const entries = readHistoryEntries(batch.json);
      expect(entries).toHaveLength(page === 8 ? 3 : 20);
      seen.push(...entries.map((row) => readRowId(row)));
      expect(entries.at(-1)).toMatchObject({
        summary: page === 8 ? "Earliest saved version" : "Changed name",
      });
      const before = readColumn(batch.json, "before");

      if (page < 8) {
        batch = await s.restAs(
          person,
          "GET",
          `${url}&before=${encodeURIComponent(readText(before))}`,
        );
      }
    }

    expect(readColumn(batch.json, "before")).toBeNull();
    expect(seen).toEqual(rows.map(({ id }) => id));
    const version = readRowId(rows[39]);
    const selected = await s.restAs(person, "GET", `${url}&version=${version}`);
    expect(selected.json).toMatchObject({
      before: null,
      entries: [{ id: version, title: "Menu 40", summary: "Changed name" }],
      selected: { label: "Menu 40" },
    });
    await expect(
      s.service.readMenuHistory(s.payload, scope, { version }),
    ).resolves.toMatchObject([{ id: version, selected: { label: "Menu 40" } }]);
    await expect(
      s.restAs(person, "GET", `${url}&before=invalid`),
    ).resolves.toMatchObject({ status: 404 });
  });

  it("keeps menu versions private and appends a restored draft only once", async () => {
    const menu = await s.navigation(tenant, site, [
      {
        kind: "group",
        label: "Find",
        links: [{ label: "About", href: "https://harbor.example/about" }],
      },
    ]);

    const path = `/web-studio/api/navigation/${menu.id}?depth=0`;
    const history = `/web-studio/api/web-studio/menu-history?menu=${menu.id}`;
    const original = readText(menu.updatedAt);

    const edit = (
      person: Person,
      data:
        | { label: string; items?: { label: string; sitePath: string }[] }
        | { restoreVersion: string },
      time: string,
      key = randomUUID(),
    ) =>
      s.restAs(person, "PATCH", path, data, {
        headers: { [loaded]: time, [saveKey]: key },
      });

    const saved = await edit(
      ana,
      { label: "Second", items: [{ label: "New", sitePath: "/" }] },
      original,
    );

    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    const stamp = readText(readColumn(saved.json, "doc", "updatedAt"));
    await expect(
      edit(ben, { label: "Third" }, original),
    ).resolves.toMatchObject({ status: 409 });
    const conflict = await s.restAs(ben, "GET", `${history}&currentOnly=true`);
    expect(Object.keys(readRow(conflict.json))).toEqual(["current"]);
    expect(readColumn(conflict.json, "current", "label")).toBe("Second");
    const answer = await s.restAs(ben, "GET", history);
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    expect(answer.json).toMatchObject({
      current: { label: "Second" },
      entries: [
        {
          title: "Second",
          cause: "Saved during a conflict",
          schema: "Menu schema 1",
          summary: "Changed name, links",
        },
        { title: "Menu" },
      ],
    });

    const first = readText(
      readColumn(readHistoryEntries(answer.json)[1], "id"),
    );

    const show = `${history}&version=${first}`;

    for (const person of [
      { ...ben, selectedWebsite: otherSite },
      await s.person(randomUUID()),
    ]) {
      for (const url of [history, show]) {
        await expect(s.restAs(person, "GET", url)).resolves.toMatchObject({
          status: 404,
        });
      }

      const refused = await edit(person, { restoreVersion: first }, stamp);
      expect([403, 404]).toContain(refused.status);
      expect(JSON.stringify(refused.json)).not.toContain("Find");
    }

    const selected = await s.restAs(ben, "GET", show);
    expect(selected.json).toMatchObject({
      selected: {
        label: "Menu",
        items: [{ label: "Find", links: [{ label: "About" }] }],
      },
    });
    await expect(
      edit(ben, { restoreVersion: randomUUID() }, stamp),
    ).resolves.toMatchObject({ status: 404 });
    await expect(
      edit(ben, { restoreVersion: first }, original),
    ).resolves.toMatchObject({ status: 409 });
    const key = randomUUID();
    const restoreMenu = () => edit(ben, { restoreVersion: first }, stamp, key);
    const restored = await restoreMenu();
    expect(restored.status, JSON.stringify(restored.json)).toBe(200);
    await expect(restoreMenu()).resolves.toEqual(restored);
    const after = await s.restAs(ben, "GET", history);
    expect(after.json).toMatchObject({
      current: {
        label: "Menu",
        items: [{ label: "Find", links: [{ label: "About" }] }],
      },
      entries: [
        { title: "Menu", by: "You", cause: "Restored as a draft" },
        { title: "Second", cause: "Before an older version was restored" },
        { id: first, title: "Menu" },
      ],
    });

    const receipts = await s.admin.query(
      "select operation from cms.save_receipts where save_key=$1",
      [key],
    );

    expect(receipts.rows).toEqual([{ operation: "restore" }]);

    const lockId = readRowId(
      await s.payload.db.create({
        collection: "payload-locked-documents",
        data: {
          document: { relationTo: "navigation", value: menu.id },
          user: { relationTo: "principal-links", value: ben.id },
        },
        req: await s.reqFor(ben),
      }),
    );

    try {
      const transfer = await s.restAs(
        ana,
        "PATCH",
        `/web-studio/api/payload-locked-documents/${lockId}`,
        {},
        {
          headers: {
            [loaded]: readText(readColumn(after.json, "current", "updatedAt")),
            "x-asym-web-studio-editor-call": `${randomUUID()}:1`,
            "x-asym-web-studio-lock-generation": "0",
          },
        },
      );

      expect(transfer.status).toBe(200);
      const changed = await s.restAs(ana, "GET", history);
      expect(readColumn(readHistoryEntries(changed.json)[0], "cause")).toBe(
        "Before you took over",
      );
    } finally {
      await s.admin.query(
        "delete from cms.payload_locked_documents where id=$1",
        [lockId],
      );
    }
  });

  it("rolls one person's autosave and keeps their last words before another editor takes over", async () => {
    const { id } = await s.page(tenant, site);
    const first = await save(ana, id, "One");
    const second = await save(ana, id, "Two");
    expect(second.id).toBe(first.id);
    const next = await save(ben, id, "Three");
    expect(next.id).not.toBe(second.id);

    const previous = await s.admin.query(
      `select version_title, autosave, actor from cms._pages_v v join cms.page_checkpoints c on c.version_id=v.id
       where v.id=$1 and c.cause='taken_over'`,
      [second.id],
    );

    expect(previous.rows).toEqual([
      { version_title: "Two", autosave: false, actor: ben.id },
    ]);
  });

  it("appends the old text at today's address and preserves the rolling draft once across replay", async () => {
    const { id } = await s.page(tenant, site, {
      title: "Earlier",
      slug: "then",
    });

    const original = await latest(id);
    const now = await save(ana, id, "Today");
    const key = randomUUID();
    const first = await restore(ana, original.id, now.saved, key);
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    await expect(restore(ana, original.id, now.saved, key)).resolves.toEqual(
      first,
    );
    const restored = await latest(id);
    expect(restored).toMatchObject({ title: "Earlier", slug: `today-${id}` });
    expect(restored.id).not.toBe(original.id);

    const result = await s.admin.query(
      `select version_id, cause, actor from cms.page_checkpoints where page_id=$1 and cause <> 'autosave' order by cause`,
      [id],
    );

    expect(result.rows).toEqual([
      { version_id: now.id, cause: "before_restore", actor: ana.id },
      { version_id: restored.id, cause: "restored", actor: ana.id },
    ]);
  });

  it("admits just one restore when two people compared against the same draft", async () => {
    const { id } = await s.page(tenant, site);
    const first = await latest(id);
    const second = await save(ana, id, "Second", false);
    const current = await save(ana, id, "Last");

    const replies = await Promise.all([
      restore(ana, first.id, current.saved),
      restore(ben, second.id, current.saved),
    ]);

    expect(
      replies.map(({ status }) => status).toSorted((a, b) => a - b),
    ).toEqual([200, 409]);

    const events = await s.admin.query(
      "select cause from cms.page_checkpoints where page_id=$1 and cause in ('before_restore','restored') order by cause",
      [id],
    );

    expect(events.rows).toEqual([
      { cause: "before_restore" },
      { cause: "restored" },
    ]);
  });

  it("keeps the conflicting draft even when its author continues autosaving", async () => {
    const { id } = await s.page(tenant, site);
    const original = await latest(id);
    const current = await save(ana, id, "Preserve this");
    const conflict = await restore(ben, original.id, original.saved);
    expect(conflict.status).toBe(409);
    const next = await save(ana, id, "Keep working");
    expect(next.id).not.toBe(current.id);

    const result = await s.admin.query(
      "select version_title from cms._pages_v v join cms.page_checkpoints c on c.version_id=v.id where c.cause='conflict' and v.parent_id=$1",
      [id],
    );

    expect(result.rows).toEqual([{ version_title: "Preserve this" }]);
  });

  it("does not label a late confirmation as a conflict", async () => {
    const { id } = await s.page(tenant, site);
    const original = await latest(id);
    const current = await save(ana, id, "Second", false);
    const key = randomUUID();
    const send = () => restore(ana, original.id, current.saved, key);
    const first = await send();
    expect(first.status).toBe(200);
    const restored = await latest(id);
    await save(ben, id, "Later", false);
    const confirmed = await send();
    expect(confirmed.status).toBe(409);
    expect(confirmed.json).toMatchObject({
      errors: [
        {
          data: {
            code: "stale_document",
            acknowledgedAt: restored.saved.toISOString(),
          },
        },
      ],
    });

    const result = await s.admin.query(
      "select version_id from cms.page_checkpoints where page_id=$1 and cause='conflict'",
      [id],
    );

    expect(result.rows).toEqual([]);
  });

  it("seals an older autosave without inventing a change of author", async () => {
    const { id } = await s.page(tenant, site);
    const first = await save(ana, id, "Earlier draft");

    await s.admin.query(
      "delete from cms.page_checkpoints where version_id=$1 and cause='autosave'",
      [first.id],
    );

    const next = await save(ana, id, "Same author");
    expect(next.id).not.toBe(first.id);

    const history = await s.restAs(
      ana,
      "GET",
      `/web-studio/api/web-studio/page-history?page=${id}`,
    );

    expect(history.status).toBe(200);
    expect(readColumn(history.json, "entries")).toContainEqual(
      expect.objectContaining({
        id: first.id,
        title: "Earlier draft",
        cause: "Saved",
        by: null,
      }),
    );
  });

  it("keeps direct checkpoint deletion with the owner while allowing the runtime to record events", async () => {
    const { rows } = await s.admin.query(
      `select has_table_privilege('cms_runtime','cms.page_checkpoints','DELETE') as direct,
       has_table_privilege('cms_runtime','cms.page_checkpoints','INSERT') as allowed`,
    );

    expect(rows).toEqual([{ direct: false, allowed: true }]);
  });

  it("checks publication times against the profile before serializing them", async () => {
    const { readPageHistory } = await loadWithLimits(
      [
        ["history.pageRows", 2],
        ["history.protectedVersions", 2],
      ],
      () => import("../../../../apps/admin/src/cms/ports/service-port"),
    );

    const { id } = await s.page(tenant, site);
    const scope = { pageId: id, tenantId: tenant, siteId: site };

    await s.admin.query(
      `insert into cms._pages_v (parent_id, version_tenant, version_site_id, version_title, updated_at)
       select $1, $2, $3, 'Save ' || i, now() - i * interval '1 minute' from generate_series(1,3) i`,
      [id, tenant, site],
    );

    const times = new Map([
      [randomUUID(), Date.now()],
      [randomUUID(), Date.now()],
    ]);

    await expect(
      readPageHistory(s.payload, scope, times, {}),
    ).resolves.toHaveLength(2);

    times.set(randomUUID(), Date.now());
    const iterate = vi.spyOn(times, Symbol.iterator);
    await expect(
      readPageHistory(s.payload, scope, times),
    ).rejects.toMatchObject({ name: "ZodError" });
    expect(iterate).not.toHaveBeenCalled();
  });

  it("uses the profile for both cleanup decisions, the checkpoint age and each deletion batch", async () => {
    const { pageNeedsPruning, prunePageVersions } = await loadWithLimits(
      [
        ["history.pruneAbove", 4],
        ["history.keepVersions", 2],
        ["history.batchRows", 3],
        ["history.checkpointDays", 7],
      ],
      () => import("../../../../apps/admin/src/cms/ports/service-port"),
    );

    const { id } = await s.page(tenant, site);
    const scope = { pageId: id, tenantId: tenant, siteId: site };
    await s.admin.query(
      `insert into cms._pages_v (parent_id, version_tenant, version_site_id, version_title, updated_at)
       select $1, $2, $3, 'Save ' || i, now() - i * interval '1 minute' from generate_series(1,9) i`,
      [id, tenant, site],
    );
    await s.admin.query(
      `insert into cms.page_checkpoints (tenant, page_id, version_id, actor, cause, created_at)
       select version_tenant, parent_id, id, $2, 'conflict',
         now() - case version_title when 'Save 9' then interval '6 days' else interval '8 days' end
       from cms._pages_v where parent_id=$1 and version_title in ('Save 8', 'Save 9')`,
      [id, ben.id],
    );

    const kept = async () => {
      const { rows } = await s.admin.query<{ title: string }>(
        "select version_title as title from cms._pages_v where parent_id=$1 and latest is not true order by version_title",
        [id],
      );

      return rows.map(({ title }) => title);
    };

    await expect(pageNeedsPruning(s.payload, scope)).resolves.toBe(true);
    await prunePageVersions(s.payload, scope, new Set());
    await expect(kept()).resolves.toEqual([
      "Save 1",
      "Save 2",
      "Save 3",
      "Save 4",
      "Save 5",
      "Save 9",
    ]);
    await prunePageVersions(s.payload, scope, new Set());
    await expect(kept()).resolves.toEqual(["Save 1", "Save 2", "Save 9"]);
    await expect(pageNeedsPruning(s.payload, scope)).resolves.toBe(false);
  });

  it("counts ordinary history separately from protected saves and recent work", async () => {
    const { id } = await s.page(tenant, site);
    const scope = { pageId: id, tenantId: tenant, siteId: site };

    const needsPruning = async (protectedVersions?: ReadonlySet<string>) =>
      await s.service.pageNeedsPruning(s.payload, scope, protectedVersions);

    const current = await latest(id);

    async function addVersions(count: number) {
      await s.admin.query(
        `insert into cms._pages_v (parent_id, version_tenant, version_site_id, version_title, updated_at)
         select $1, $2, $3, 'Save ' || i, now() - i * interval '1 minute' from generate_series(1,$4::integer) i`,
        [id, tenant, site, count],
      );
    }

    await addVersions(145);

    await s.admin.query(
      `insert into cms.page_checkpoints (tenant, page_id, version_id, actor, cause, created_at)
       select version_tenant, parent_id, id, $2, case when version_title='Save 145' then 'conflict' else 'taken_over' end,
        now() - interval '29 days' from cms._pages_v
       where parent_id=$1 and version_title in (select 'Save ' || i from generate_series(121,145) i)`,
      [id, ben.id],
    );

    await expect(needsPruning()).resolves.toBe(false);
    await addVersions(2);

    const releases = await s.admin.query<{ id: string }>(
      "select id from cms._pages_v where parent_id=$1 and version_title in ('Save 119', 'Save 120')",
      [id],
    );

    const protectedIds = new Set(releases.rows.map((row) => row.id));
    expect(protectedIds.size).toBe(2);
    await expect(needsPruning()).resolves.toBe(true);
    await expect(needsPruning(protectedIds)).resolves.toBe(false);
    await addVersions(1);
    await expect(needsPruning(protectedIds)).resolves.toBe(true);
    await s.service.prunePageVersions(s.payload, scope, protectedIds);

    const kept = await s.admin.query<{ id: string; title: string }>(
      "select id, version_title as title from cms._pages_v where parent_id=$1",
      [id],
    );

    expect(kept.rows).toHaveLength(100 + 25 + 2 + 1);
    expect(kept.rows.map((row) => row.id)).toEqual(
      expect.arrayContaining([current.id, ...protectedIds]),
    );

    expect(kept.rows.map((row) => row.title)).toEqual(
      expect.arrayContaining(["Save 145", "Save 121"]),
    );

    await expect(needsPruning(protectedIds)).resolves.toBe(false);
  });

  it.each([
    ["Welcome", "Our team", "Changed title, summary"],
    ["Home", null, "Same page content"],
    ["Welcome", null, "Changed title"],
  ] as const)(
    "compares %s and %s with the previous visible page",
    async (title, summary, expected) => {
      const { id } = await s.page(tenant, site);
      const first = await save(ana, id, "Home", false);
      const hidden = await save(ana, id, "Welcome");

      const result = await s.restAs(
        ana,
        "PATCH",
        `/web-studio/api/pages/${id}?depth=0&draft=true`,
        summary ? { title, summary } : { title },
        {
          headers: {
            [loaded]: hidden.saved.toISOString(),
            [saveKey]: randomUUID(),
          },
        },
      );

      expect(result.status, JSON.stringify(result.json)).toBe(200);

      const reply = await s.restAs(
        ana,
        "GET",
        `/web-studio/api/web-studio/page-history?page=${id}`,
      );

      const entries = readColumn(reply.json, "entries");
      expect(entries).toMatchObject([
        { title, summary: expected },
        { id: first.id },
        { cause: "Saved" },
      ]);
      expect(JSON.stringify(entries)).not.toContain(hidden.id);
    },
  );

  it("summarizes each saved page against its predecessor with its recorded schema", async () => {
    const { id } = await s.page(tenant, site, { title: "Home" });
    const original = await latest(id);
    const second = await save(ana, id, "New name", false);
    await s.admin.query(
      `update cms._pages_v set version_content='{"root":{"version":1}}',version_layout='[{"schemaVersion":1,"blockType":"hero"}]' where id=$1`,
      [second.id],
    );

    const reply = await s.restAs(
      ana,
      "GET",
      `/web-studio/api/web-studio/page-history?page=${id}`,
    );

    expect(reply.status).toBe(200);
    expect(readColumn(reply.json, "entries")).toMatchObject([
      {
        id: second.id,
        schema: "Section schema 1 · Text schema 1",
        summary: "Changed title, address, sections, body text",
      },
      {
        id: original.id,
        schema: "Schema not recorded",
        summary: "Earliest saved version",
      },
    ]);
  });

  it("refuses a history cursor outside the database calendar", async () => {
    const { id } = await s.page(tenant, site);
    const before = `0000-01-01T00:00:00.000Z,${id}`;

    const response = await s.restAs(
      ana,
      "GET",
      `/web-studio/api/web-studio/page-history?page=${id}&before=${encodeURIComponent(before)}`,
    );

    expect(response.status).toBe(404);
  });

  it("loads older history in order and keeps the predecessor across batches", async () => {
    const { id } = await s.page(tenant, site, { title: "Today" });

    await s.admin.query(
      `insert into cms._pages_v (parent_id, version_tenant, version_site_id, version_title, updated_at)
       select $1, $2, $3, 'Save ' || i, now() - i * interval '1 minute' from generate_series(1,21) i`,
      [id, tenant, site],
    );

    const url = `/web-studio/api/web-studio/page-history?page=${id}`;
    const first = await s.restAs(ana, "GET", url);
    expect(readColumn(first.json, "entries")).toHaveLength(20);
    const before = readText(readColumn(first.json, "before"));
    const last = readHistoryEntries(first.json)[19];
    expect(last).toMatchObject({
      title: "Save 19",
      summary: "Changed title",
    });
    expect(before.split(",")[1]).toBe(readRowId(last));
    const next = `${url}&before=${encodeURIComponent(before)}`;
    const older = await s.restAs(ana, "GET", next);
    expect(older.json).toMatchObject({
      before: null,
      entries: [
        { title: "Save 20", summary: "Changed title" },
        { title: "Save 21", summary: "Earliest saved version" },
      ],
    });

    const removed = await s.admin.query(
      "delete from cms._pages_v where id = $1 and parent_id = $2",
      [readText(readColumn(last, "id")), id],
    );

    expect(removed.rowCount).toBe(1);
    const afterTrim = await s.restAs(ana, "GET", next);
    expect(afterTrim.status).toBe(200);
    expect(readColumn(afterTrim.json, "entries")).toEqual(
      readHistoryEntries(older.json),
    );
    expect(readColumn(afterTrim.json, "before")).toBeNull();
  });

  it("loads only the current draft for conflicts on the selected site", async () => {
    const { id } = await s.page(tenant, site);
    await save(ana, id, "New draft");
    const url = `/web-studio/api/web-studio/page-history?page=${id}&currentOnly=true`;
    const result = await s.restAs(ana, "GET", url);
    expect(Object.keys(readRow(result.json))).toEqual(["current"]);
    expect(readColumn(result.json, "current", "title")).toBe("New draft");
    await expect(
      s.restAs({ ...ana, selectedWebsite: otherSite }, "GET", url),
    ).resolves.toMatchObject({ status: 404 });
  });

  it("lists saved text for staff in this organization only", async () => {
    const { id } = await s.page(tenant, site);
    const first = await save(ana, id, "First draft", false);
    const newest = await save(ana, id, "Hidden");
    const url = `/web-studio/api/web-studio/page-history?page=${id}`;

    for (const person of [
      { ...ana, selectedWebsite: otherSite },
      await s.person(randomUUID()),
    ]) {
      for (const path of [url, `${url}&version=${first.id}`]) {
        const denied = await s.restAs(person, "GET", path);
        expect(denied.status).toBe(404);
        expect(JSON.stringify(denied.json)).not.toContain("First draft");
      }

      const refused = await restore(person, first.id, newest.saved);
      expect([403, 404]).toContain(refused.status);
      expect(JSON.stringify(refused.json)).not.toContain("First draft");
    }

    const own = await s.restAs(ana, "GET", url);
    expect(own.status, JSON.stringify(own.json)).toBe(200);
    const selected = await s.restAs(ana, "GET", `${url}&version=${first.id}`);
    expect(selected.json).toMatchObject({ selected: { title: "First draft" } });
    const chosen = readHistoryEntries(selected.json);
    expect(chosen).toMatchObject([{ id: first.id }]);
    expect(readColumn(chosen[0], "summary")).toContain("title");
    const other = await s.page(tenant, site);
    const different = await latest(other.id);

    const mismatch = await s.restAs(
      ana,
      "GET",
      `${url}&version=${different.id}`,
    );

    expect(mismatch.status).toBe(404);
    const entries = readColumn(own.json, "entries");
    expect(entries).toHaveLength(2);
    expect(readText(readColumn(own.json, "current", "title"))).toBe("Hidden");
    expect(entries).toMatchObject([
      { title: "First draft", cause: "Saved", by: "You" },
      { cause: "Saved", by: null },
    ]);
  });
});
