import { Client } from "pg";
import { z } from "zod";

export const DB_LIMITS = {
  connectionTimeoutMillis: 10_000,
  statement_timeout: 30_000,
  query_timeout: 30_000,
};

async function readRows(statement: string, parameter: string) {
  const connectionString =
    process.env.PAYLOAD_DATABASE_URI || process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("Expected the Web Studio fixture database");
  }

  const client = new Client({ connectionString, ...DB_LIMITS });

  try {
    await client.connect();
    const result = await client.query(statement, [parameter]);

    return z.array(z.unknown()).parse(result.rows);
  } finally {
    await client.end();
  }
}

export async function storedNavigation(id: string) {
  const rows = await readRows(
    "select label, updated_at from cms.navigation where id = $1",
    id,
  );

  const document = z
    .object({ label: z.string(), updated_at: z.date() })
    .parse(rows[0]);

  return {
    label: document.label,
    updatedAt: document.updated_at.toISOString(),
  };
}

const storedLink = z.object({
  id: z.string(),
  label: z.string(),
  page: z.guid().nullable(),
  sitePath: z.string().nullable(),
  href: z.string().nullable(),
  openInNewTab: z.boolean().nullable(),
});

const storedMenu = z.object({
  id: z.guid(),
  site: z.guid(),
  purpose: z.enum(["primary", "footer"]),
  updatedAt: z.date().transform((date) => date.toISOString()),
  items: z.array(
    storedLink.extend({
      kind: z.enum(["link", "group"]),
      prominent: z.boolean().nullable(),
      links: z.array(storedLink),
    }),
  ),
});

const MENUS = `select menu.id, menu.site_id as site, menu.purpose, menu.updated_at as "updatedAt",
  (select coalesce(json_agg(json_build_object(
      'id', item.id, 'kind', item.kind, 'label', item.label, 'page', item.page_id,
      'sitePath', item.site_path, 'href', item.href, 'openInNewTab', item.open_in_new_tab,
      'prominent', item.prominent,
      'links', (select coalesce(json_agg(json_build_object(
          'id', link.id, 'label', link.label, 'page', link.page_id,
          'sitePath', link.site_path, 'href', link.href, 'openInNewTab', link.open_in_new_tab
        ) order by link._order), '[]')
        from cms.navigation_items_links link where link._parent_id = item.id)
    ) order by item._order), '[]')
    from cms.navigation_items item where item._parent_id = menu.id) as items
  from cms.navigation menu where`;

export async function storedMenus(site: string) {
  const rows = await readRows(`${MENUS} menu.site_id = $1`, site);

  return z.array(storedMenu).parse(rows);
}

export async function storedMenuItems(id: string) {
  const rows = await readRows(`${MENUS} menu.id = $1`, id);

  return storedMenu.parse(rows[0]).items;
}

export async function documentLocks(
  collection: "navigation" | "pages",
  id: string,
) {
  const column = `${collection}_id`;

  const rows = await readRows(
    `select from cms.payload_locked_documents_rels where path = 'document' and ${column} = $1`,
    id,
  );

  return rows.length;
}

export async function documentTurns(
  collection: "navigation" | "pages",
  id: string,
) {
  const rows = await readRows(
    "select from cms.payload_kv where key = $1",
    `studio-lease:${collection}:${id}`,
  );

  return rows.length;
}

export async function newestPageTitle(id: string) {
  const rows = await readRows(
    "select version_title as title from cms._pages_v where parent_id = $1 and latest",
    id,
  );

  return z.object({ title: z.string() }).parse(rows[0]).title;
}

export async function firstPageVersion(id: string) {
  const rows = await readRows(
    "select id from cms._pages_v where parent_id = $1 order by created_at, id limit 1",
    id,
  );

  return z.object({ id: z.string() }).parse(rows[0]).id;
}

export async function preferencesContaining(stamp: string) {
  const rows = await readRows(
    "select key, value from cms.payload_preferences where strpos(value::text, $1) > 0",
    stamp,
  );

  return z
    .array(z.object({ key: z.string().nullable(), value: z.unknown() }))
    .parse(rows);
}
