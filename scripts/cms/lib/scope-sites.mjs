import { z } from "zod";

import { CMS_SCOPE } from "./local-data.mjs";
import { queryJson } from "./postgres.mjs";

const scopeRow = z.object({
  siteId: z.guid(),
  tenantId: z.guid(),
  host: z.string(),
  marker: z.string(),
  pageId: z.guid(),
  menuId: z.guid(),
  mediaId: z.guid(),
});

export function checkScopeRows(rows) {
  const resolved = {};

  for (const [key, site] of Object.entries(CMS_SCOPE.sites)) {
    const matches = rows.filter((row) => row.siteId === site.siteId);
    const parsed = scopeRow.safeParse(matches[0]);

    if (
      matches.length !== 1 ||
      !parsed.success ||
      Object.entries(site).some(
        ([field, value]) => parsed.data[field] !== value,
      )
    ) {
      throw new Error(
        `Expected exactly one ${key} fixture with its own organization, active website, presentation, page, menu and picture.`,
      );
    }

    resolved[key] = parsed.data;
  }

  const sites = z
    .object({ A1: scopeRow, A2: scopeRow, B1: scopeRow })
    .parse(resolved);

  const entries = Object.values(sites);

  if (new Set(entries.map((row) => row.pageId)).size !== entries.length) {
    throw new Error("Strict CMS scope websites must not share a page.");
  }

  if (new Set(entries.map((row) => row.menuId)).size !== entries.length) {
    throw new Error("Strict CMS scope websites must not share a menu.");
  }

  return sites;
}

export function readScopeSites(databaseUrl) {
  return checkScopeRows(
    queryJson(
      `
    select coalesce(json_agg(fixture),'[]') from (
      select s.id "siteId", s.tenant_id "tenantId", d.host, p.version_summary marker,
        p.parent_id "pageId", n.id "menuId", m.id "mediaId"
      from public.sites s
      join public.site_domains d on d.site_id=s.id and d.tenant_id=s.tenant_id and d.state='active' and 'website'=any(d.surfaces)
      join cms.site_presentations sp on sp.id=s.id and sp.tenant=s.tenant_id::text
      join cms._pages_v p on p.version_site_id=sp.id and p.version_tenant=sp.tenant and p.latest
      join cms.navigation n on n.site_id=s.id and n.tenant=s.tenant_id::text and n.label=p.version_summary
      join cms.navigation_items i on i._parent_id=n.id and i.page_id=p.parent_id
      join cms.media m on m.tenant=s.tenant_id::text and m.alt=p.version_summary and m.id::text=p.version_layout->0->>'backgroundImage'
      join public.media_assets a on a.id=m.id and a.tenant_id=s.tenant_id and a.status='ready'
      where s.status='active' and p.version_slug='${CMS_SCOPE.slug}'
    ) fixture
  `,
      { databaseUrl },
    ),
  );
}
