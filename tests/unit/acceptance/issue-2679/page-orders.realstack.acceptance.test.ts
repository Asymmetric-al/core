import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import type { CmsStack, Person } from "./cms-harness";

function pageOrder(wanted: string[], seen: string[] = []) {
  const positions = new Map(seen.map((id, index) => [id, index]));

  return wanted.map((id) => ({ id, position: positions.get(id) ?? null }));
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("Atomic endpoint-only page orders", () => {
  let s: CmsStack;
  let user: Person;
  let otherUser: Person;
  const tenant = randomUUID();
  const otherTenant = randomUUID();

  beforeAll(async () => {
    s = await bootCmsStack();
    user = await s.person(tenant);
    otherUser = await s.person(otherTenant);
  }, 120_000);

  afterAll(async () => {
    s.created.reverse();
    await s.cleanup();
  }, 120_000);

  async function readOrders(siteId: string, pageIds: readonly string[]) {
    const { rows } = await s.owner.query<{ page_id: string; position: string }>(
      "select page_id, position::text as position from cms.page_orders where tenant = $1 and site_id = $2 and page_id = any($3::uuid[]) order by cms.page_orders.position asc",
      [tenant, siteId, [...pageIds]],
    );

    return rows.map((row) => ({
      pageId: row.page_id.toLowerCase(),
      position: Number(row.position),
    }));
  }

  it("rolls back an empty page order table but protects saved orders", async () => {
    const file = readFileSync(
      "apps/admin/src/migrations/20261229_031000_page_orders.ts",
      "utf-8",
    );

    const [, down] = [...file.matchAll(/execute\(sql`([\s\S]+?)`\)/g)].map(
      (match) => match[1],
    );

    if (!down) {
      throw new Error("Missing page order rollback");
    }

    const site = await s.site(tenant);
    const page = await s.page(tenant, site.id);
    await s.admin.query("begin");

    try {
      await s.admin.query("delete from cms.page_orders");
      await s.admin.query("savepoint empty_orders");
      await s.admin.query(down);

      const dropped = await s.admin.query(
        "select to_regclass('cms.page_orders') as orders",
      );

      expect(dropped.rows).toEqual([{ orders: null }]);
      await s.admin.query("rollback to empty_orders");
      await s.admin.query(
        "insert into cms.page_orders(tenant,site_id,page_id) values($1,$2,$3)",
        [tenant, site.id, page.id],
      );
      await expect(s.admin.query(down)).rejects.toThrow(
        "Saved page orders still exist",
      );
    } finally {
      await s.admin.query("rollback");
    }
  });

  it("loads every saved position once across batches beside other websites", async () => {
    const { id: siteId } = await s.site(tenant);
    const editor = { ...user, selectedWebsite: siteId };

    const sites = [
      siteId,
      (await s.site(tenant)).id,
      (await s.site(tenant)).id,
    ];

    const { fetchSitePageOrders } =
      await import("../../../../apps/admin/src/cms-ui/web-studio/pages/shared/use-site-pages");

    const requests = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const path = input instanceof Request ? input.url : String(input);
        const { json, status } = await s.restAs(editor, "GET", path);

        return Response.json(json, { status });
      });

    try {
      await s.owner.query(
        `with pages as (
           insert into cms.pages(tenant,site_id,title,slug,family)
           select $1,site,'Page','item-' || n,'standard'
           from unnest($2::uuid[]) site cross join generate_series(1,1200) n
           returning id,site_id,slug
         )
         insert into cms.page_orders(tenant,site_id,page_id,position)
         select $1,site_id,id,split_part(slug,'-',2)::int - 1 from pages`,
        [tenant, sites],
      );

      await s.owner.query("analyze cms.page_orders");

      const saved = await s.owner.query<{ page_id: string; position: number }>(
        "select page_id,position::int from cms.page_orders where site_id=$1 order by id",
        [siteId],
      );

      const positions = await fetchSitePageOrders({
        apiRoute: "/web-studio/api",
        siteId,
      });

      expect(positions.size).toBe(1200);
      expect([...positions]).toEqual(
        saved.rows.map((row) => [row.page_id, row.position]),
      );
    } finally {
      requests.mockRestore();
      await s.owner.query(
        "delete from cms.pages where site_id=any($1::uuid[])",
        [sites],
      );
    }
  });

  it.each([
    ["older", "ffffffff-ffff-ffff-ffff", 1],
    ["equally recent", "00000000-0000-0000-0000", 0],
  ] as const)(
    "uses only the newest placement when an %s version is also marked latest",
    async (_, prefix, seconds) => {
      const { id: siteId } = await s.site(tenant);
      const editor = { ...user, selectedWebsite: siteId };
      const parent = await s.page(tenant, siteId);
      const peer = await s.page(tenant, siteId);
      const child = await s.page(tenant, siteId, { parentPage: parent.id });

      await s.owner.query(
        `insert into cms._pages_v(id,parent_id,version_tenant,version_site_id,version_slug,version_created_at,updated_at,latest)
         select $2,parent_id,version_tenant,version_site_id,version_slug,version_created_at - interval '1 second',
                updated_at - $3 * interval '1 second',true
           from cms._pages_v where parent_id=$1 and latest`,
        [child.id, `${prefix}-${child.id.slice(-12)}`, seconds],
      );

      await expect(
        s.restAs(editor, "POST", "/web-studio/api/web-studio/page-order", {
          siteId,
          pages: pageOrder([peer.id, parent.id]),
        }),
      ).resolves.toMatchObject({ status: 200 });
      await expect(
        s.restAs(editor, "POST", "/web-studio/api/web-studio/page-order", {
          siteId,
          parentPage: parent.id,
          pages: pageOrder([child.id]),
        }),
      ).resolves.toMatchObject({ status: 200 });
    },
  );

  it("rejects stale levels and positions, skips unchanged rows and accepts a retry", async () => {
    const { id: siteId } = await s.site(tenant);
    const editor = { ...user, selectedWebsite: siteId };
    const a = await s.page(tenant, siteId);
    const b = await s.page(tenant, siteId);
    const c = await s.page(tenant, siteId);
    const ids = [a.id, b.id, c.id];

    const order = (wanted: string[], seen: string[] = []) =>
      s.restAs(editor, "POST", "/web-studio/api/web-studio/page-order", {
        siteId,
        pages: pageOrder(wanted, seen),
      });

    const conflict = {
      status: 409,
      json: {
        error:
          "Somebody else changed these pages. Check the order, then move the page again.",
      },
    };

    await expect(order([b.id, a.id])).resolves.toMatchObject(conflict);
    await expect(readOrders(siteId, ids)).resolves.toEqual([]);
    await expect(order(ids)).resolves.toMatchObject({ status: 200 });

    const versions = async () =>
      (
        await s.owner.query<{ version: string }>(
          "select xmin::text as version from cms.page_orders where site_id=$1 order by position",
          [siteId],
        )
      ).rows;

    const before = await versions();
    const wanted = [b.id, a.id, c.id];
    await expect(order(wanted, ids)).resolves.toMatchObject({ status: 200 });
    const after = await versions();
    expect(after[2]).toEqual(before[2]);
    await expect(order(wanted, ids)).resolves.toMatchObject({ status: 200 });
    await expect(order([a.id, c.id, b.id], ids)).resolves.toMatchObject(
      conflict,
    );
    await expect(versions()).resolves.toEqual(after);
    const child = await s.page(tenant, siteId);
    await expect(order(wanted, wanted)).resolves.toMatchObject(conflict);

    const move = await s.restAs(
      editor,
      "PATCH",
      `/web-studio/api/pages/${child.id}?draft=true&depth=0`,
      { parentPage: a.id },
      {
        headers: {
          "x-asym-web-studio-loaded-at": z.string().parse(child.updatedAt),
        },
      },
    );

    expect(move.status).toBe(200);
    await expect(order(ids, wanted)).resolves.toMatchObject({ status: 200 });
    await s.service.serviceDelete(s.payload, {
      collection: "pages",
      id: child.id,
    });
    await expect(order(wanted, ids)).resolves.toMatchObject({ status: 200 });
  });

  it("refuses an article as the destination of a move or reorder and keeps the existing order", async () => {
    const { id: siteId } = await s.site(tenant);
    const editor = { ...user, selectedWebsite: siteId };
    const page = await s.page(tenant, siteId);
    const peer = await s.page(tenant, siteId);

    const article = await s.page(tenant, siteId, {
      family: "article",
      articleDate: "2026-12-01",
    });

    const order = (parentPage: string | null, orderedPageIds: string[]) =>
      s.restAs(editor, "POST", "/web-studio/api/web-studio/page-order", {
        siteId,
        parentPage,
        pages: pageOrder(orderedPageIds),
      });

    const ids = [page.id, peer.id, article.id];
    await expect(order(null, ids)).resolves.toMatchObject({ status: 200 });

    const snapshot = async () => {
      const result = await s.admin.query(
        `select p.parent_page_id, to_jsonb(v) as version from cms.pages p join cms._pages_v v on v.parent_id=p.id
           where p.site_id=$1 order by p.id, v.id`,
        [siteId],
      );

      return { pages: result.rows, positions: await readOrders(siteId, ids) };
    };

    const before = await snapshot();
    expect(before.positions).toHaveLength(3);

    const move = await s.restAs(
      editor,
      "PATCH",
      `/web-studio/api/pages/${page.id}?draft=true&depth=0`,
      { parentPage: article.id },
      {
        headers: {
          "x-asym-web-studio-loaded-at": z.string().parse(page.updatedAt),
        },
      },
    );

    expect(move.status, JSON.stringify(move.json)).toBe(400);
    expect(JSON.stringify(move.json)).toContain(
      "Choose an ordinary page on this website",
    );
    await expect(snapshot()).resolves.toEqual(before);
    await expect(order(article.id, [peer.id, page.id])).resolves.toMatchObject({
      status: 409,
      json: {
        error:
          "Somebody else changed these pages. Check the order, then move the page again.",
      },
    });
    await expect(snapshot()).resolves.toEqual(before);
  });

  it("refuses direct REST create, update, and delete on page-orders and allows ordering only via the dedicated endpoint", async () => {
    const siteA = await s.site(tenant);
    const siteB = await s.site(tenant);
    const foreignSite = await s.site(otherTenant);
    const editor = { ...user, selectedWebsite: siteA.id };

    const p1 = await s.page(tenant, siteA.id, { slug: "alpha" });
    const p2 = await s.page(tenant, siteA.id, { slug: "beta" });
    const otherSitePage = await s.page(tenant, siteB.id, { slug: "gamma" });

    const foreignPage = await s.page(otherTenant, foreignSite.id, {
      slug: "delta",
    });

    const directCreate = await s.providerRestAs(
      editor,
      "POST",
      "/web-studio/api/page-orders",
      {
        tenant,
        site: siteA.id,
        locale: "en",
        page: p1.id,
        position: 0,
      },
    );

    expect(directCreate.status).toBe(403);

    const crossSite = await s.restAs(
      editor,
      "POST",
      "/web-studio/api/web-studio/page-order",
      {
        siteId: siteA.id,
        parentPage: null,
        pages: pageOrder([p1.id, otherSitePage.id]),
      },
    );

    expect(crossSite).toMatchObject({
      status: 409,
      json: {
        error:
          "Somebody else changed these pages. Check the order, then move the page again.",
      },
    });

    const crossTenant = await s.restAs(
      { ...otherUser, selectedWebsite: foreignSite.id },
      "POST",
      "/web-studio/api/web-studio/page-order",
      {
        siteId: siteA.id,
        parentPage: null,
        pages: pageOrder([p1.id, p2.id]),
      },
    );

    expect(crossTenant.status).toBe(409);
    expect(crossTenant.refusal).toBe("site_mismatch");

    const mixedTenant = await s.restAs(
      editor,
      "POST",
      "/web-studio/api/web-studio/page-order",
      {
        siteId: siteA.id,
        parentPage: null,
        pages: pageOrder([p1.id, foreignPage.id]),
      },
    );

    expect(mixedTenant).toMatchObject({
      status: 409,
      json: {
        error:
          "Somebody else changed these pages. Check the order, then move the page again.",
      },
    });

    const beforeUpdatedAt = p1.updatedAt;

    const ordered = await s.restAs(
      editor,
      "POST",
      "/web-studio/api/web-studio/page-order",
      {
        siteId: siteA.id,
        parentPage: null,
        pages: pageOrder([p2.id, p1.id]),
      },
    );

    expect(ordered.status).toBe(200);
    await expect(readOrders(siteA.id, [p1.id, p2.id])).resolves.toEqual([
      { pageId: p2.id.toLowerCase(), position: 0 },
      { pageId: p1.id.toLowerCase(), position: 1 },
    ]);

    const afterPage = await s.payload.findByID({
      collection: "pages",
      id: p1.id,
      draft: true,
      depth: 0,
      overrideAccess: false,
      user,
    });

    expect(afterPage.updatedAt).toBe(beforeUpdatedAt);

    const existing = await s.restAs(
      editor,
      "GET",
      `/web-studio/api/page-orders?where[site][equals]=${siteA.id}`,
    );

    expect(existing.status).toBe(200);

    const list = z
      .object({ docs: z.array(z.object({ id: z.string() })).optional() })
      .parse(existing.json);

    const orderId = list.docs?.[0]?.id;
    expect(orderId).toBeTruthy();

    const directPatch = await s.providerRestAs(
      editor,
      "PATCH",
      `/web-studio/api/page-orders/${orderId}`,
      { position: 77 },
    );

    expect(directPatch.status).toBe(403);

    const directDelete = await s.providerRestAs(
      editor,
      "DELETE",
      `/web-studio/api/page-orders/${orderId}`,
    );

    expect(directDelete.status).toBe(403);
  });

  it("waits for a change to the page tree before saving the order", async () => {
    const { id: siteId } = await s.site(tenant);
    const first = await s.page(tenant, siteId);
    const second = await s.page(tenant, siteId);
    const pages = pageOrder([second.id, first.id]);

    await s.admin.query("begin");
    await s.admin.query(
      "select pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`page_tree:${siteId}`],
    );

    const request = s.restAs(
      { ...user, selectedWebsite: siteId },
      "POST",
      "/web-studio/api/web-studio/page-order",
      {
        siteId,
        pages,
      },
    );

    try {
      await expect
        .poll(
          async () => {
            const waiting = await s.admin.query(
              `select pid from pg_locks where locktype='advisory' and not granted
             and pg_backend_pid()=any(pg_blocking_pids(pid))`,
            );

            return waiting.rowCount;
          },
          { interval: 20, timeout: 3500 },
        )
        .toBe(1);
    } finally {
      await s.admin.query("rollback");
      await request;
    }

    await expect(request).resolves.toMatchObject({ status: 200 });
  });

  it("serializes concurrent level reorders without half-orders and rolls back cleanly on a mid-write fault", async () => {
    const site = await s.site(tenant);
    const editor = { ...user, selectedWebsite: site.id };
    const pages = [];

    for (let index = 0; index < 12; index += 1) {
      pages.push(await s.page(tenant, site.id, { slug: `item-${index + 1}` }));
    }

    const forward = pages.map((page) => page.id.toLowerCase());
    const reversed = [...forward].reverse();

    const colleague = {
      ...(await s.person(tenant)),
      selectedWebsite: site.id,
    };

    const seen = [...forward.slice(1), ...forward.slice(0, 1)];

    const order = (person: Person, wanted: string[], previous: string[]) =>
      s.restAs(person, "POST", "/web-studio/api/web-studio/page-order", {
        siteId: site.id,
        pages: pageOrder(wanted, previous),
      });

    await expect(order(editor, seen, [])).resolves.toMatchObject({
      status: 200,
    });
    await s.admin.query("begin; lock table cms.page_orders in share mode");

    const requests = Promise.all([
      order(editor, forward, seen),
      order(colleague, reversed, seen),
    ]);

    try {
      await expect
        .poll(
          async () => {
            const waiting = await s.admin.query(
              `with writers as (
             select pid from pg_locks where relation='cms.page_orders'::regclass
               and not granted and pg_backend_pid()=any(pg_blocking_pids(pid))
           )
           select pid from writers
           union
           select pid from pg_locks where not granted and locktype='advisory'
             and pg_blocking_pids(pid) && array(select pid from writers)`,
            );

            return waiting.rowCount;
          },
          { interval: 20, timeout: 3500 },
        )
        .toBe(2);
    } finally {
      await s.admin.query("rollback");
      await requests;
    }

    const [first, second] = await requests;

    expect(
      [first.status, second.status].sort((left, right) => left - right),
    ).toEqual([200, 409]);

    const afterConcurrent = await readOrders(site.id, forward);
    const storedIds = afterConcurrent.map((row) => row.pageId);

    expect(afterConcurrent.map((row) => row.position)).toEqual(
      Array.from({ length: 12 }, (_, index) => index),
    );
    expect(storedIds).toEqual(first.status === 200 ? forward : reversed);

    const reset = await order(editor, forward, storedIds);

    expect(reset.status).toBe(200);

    const triggerName = `fail_mid_order_${randomUUID().replaceAll("-", "_")}`;
    const fnName = `cms.${triggerName}_fn`;

    await s.owner.query(`
      create function ${fnName}() returns trigger language plpgsql as $$
      begin
        if new.site_id = '${site.id}'::uuid and new.position = 5 then
          raise exception 'simulated mid-write failure';
        end if;
        return new;
      end;
      $$;
      create trigger ${triggerName}
        before insert or update on cms.page_orders
        for each row execute function ${fnName}();
    `);

    try {
      const failed = await order(editor, reversed, forward);

      expect(failed.status).toBeGreaterThanOrEqual(500);
    } finally {
      await s.owner.query(
        `drop trigger if exists ${triggerName} on cms.page_orders; drop function if exists ${fnName}();`,
      );
    }

    const afterFault = await readOrders(site.id, forward);
    expect(afterFault.map((row) => row.pageId)).toEqual(forward);
    expect(afterFault.map((row) => row.position)).toEqual(
      Array.from({ length: 12 }, (_, index) => index),
    );
  });
});
