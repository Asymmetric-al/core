import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import type { CmsStack, Person } from "./cms-harness";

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

  it("refuses direct REST create, update, and delete on page-orders and allows ordering only via the dedicated endpoint", async () => {
    const siteA = await s.site(tenant);
    const siteB = await s.site(tenant);
    const foreignSite = await s.site(otherTenant);

    const p1 = await s.page(tenant, siteA.id, { slug: "alpha" });
    const p2 = await s.page(tenant, siteA.id, { slug: "beta" });
    const otherSitePage = await s.page(tenant, siteB.id, { slug: "gamma" });

    const foreignPage = await s.page(otherTenant, foreignSite.id, {
      slug: "delta",
    });

    const directCreate = await s.restAs(
      user,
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
      user,
      "POST",
      "/web-studio/api/web-studio/page-order",
      {
        siteId: siteA.id,
        parentPage: null,
        orderedPageIds: [p1.id, otherSitePage.id],
      },
    );

    expect(crossSite.status).toBe(400);

    const crossTenant = await s.restAs(
      otherUser,
      "POST",
      "/web-studio/api/web-studio/page-order",
      {
        siteId: siteA.id,
        parentPage: null,
        orderedPageIds: [p1.id, p2.id],
      },
    );

    expect(crossTenant.status).toBe(400);

    const mixedTenant = await s.restAs(
      user,
      "POST",
      "/web-studio/api/web-studio/page-order",
      {
        siteId: siteA.id,
        parentPage: null,
        orderedPageIds: [p1.id, foreignPage.id],
      },
    );

    expect(mixedTenant.status).toBe(400);

    const beforeUpdatedAt = p1.updatedAt;

    const ordered = await s.restAs(
      user,
      "POST",
      "/web-studio/api/web-studio/page-order",
      {
        siteId: siteA.id,
        parentPage: null,
        orderedPageIds: [p2.id, p1.id],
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
      user,
      "GET",
      `/web-studio/api/page-orders?where[site][equals]=${siteA.id}`,
    );

    expect(existing.status).toBe(200);

    const list = z
      .object({ docs: z.array(z.object({ id: z.string() })).optional() })
      .parse(existing.json);

    const orderId = list.docs?.[0]?.id;
    expect(orderId).toBeTruthy();

    const directPatch = await s.restAs(
      user,
      "PATCH",
      `/web-studio/api/page-orders/${orderId}`,
      { position: 77 },
    );

    expect(directPatch.status).toBe(403);

    const directDelete = await s.restAs(
      user,
      "DELETE",
      `/web-studio/api/page-orders/${orderId}`,
    );

    expect(directDelete.status).toBe(403);
  });

  it("serializes concurrent level reorders without half-orders and rolls back cleanly on a mid-write fault", async () => {
    const site = await s.site(tenant);
    const pages = [];

    for (let index = 0; index < 12; index += 1) {
      pages.push(await s.page(tenant, site.id, { slug: `item-${index + 1}` }));
    }

    const forward = pages.map((page) => page.id.toLowerCase());
    const reversed = [...forward].reverse();

    const [first, second] = await Promise.all([
      s.restAs(user, "POST", "/web-studio/api/web-studio/page-order", {
        siteId: site.id,
        parentPage: null,
        orderedPageIds: forward,
      }),
      s.restAs(user, "POST", "/web-studio/api/web-studio/page-order", {
        siteId: site.id,
        parentPage: null,
        orderedPageIds: reversed,
      }),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);

    const afterConcurrent = await readOrders(site.id, forward);
    const storedIds = afterConcurrent.map((row) => row.pageId);

    expect(afterConcurrent.map((row) => row.position)).toEqual(
      Array.from({ length: 12 }, (_, index) => index),
    );
    expect([forward, reversed]).toContainEqual(storedIds);

    const reset = await s.restAs(
      user,
      "POST",
      "/web-studio/api/web-studio/page-order",
      {
        siteId: site.id,
        parentPage: null,
        orderedPageIds: forward,
      },
    );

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
      const failed = await s.restAs(
        user,
        "POST",
        "/web-studio/api/web-studio/page-order",
        {
          siteId: site.id,
          parentPage: null,
          orderedPageIds: reversed,
        },
      );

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
