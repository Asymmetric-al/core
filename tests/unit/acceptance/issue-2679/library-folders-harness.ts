import { randomUUID } from "node:crypto";

import { expect, vi } from "vitest";
import { z } from "zod";

import { readRowId, readRows } from "../../../fixtures/pg-results";

import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import type { PoolClient } from "pg";

import type { CmsStack, Person } from "./cms-harness";

const FOLDERS_ENDPOINT = "/web-studio/api/web-studio/folders";

export const folderResponseSchema = z.object({
  folder: z.object({
    id: z.string(),
    siteId: z.string(),
    name: z.string().optional(),
    parentId: z.string().nullable(),
    revision: z.number(),
  }),
});

export const previewResponseSchema = z.object({
  action: z.literal("previewRemove"),
  generation: z.guid(),
  siteId: z.string(),
  folder: z.object({
    id: z.string(),
    name: z.string(),
    parentId: z.string().nullable(),
    revision: z.number(),
  }),
  destination: z.object({
    id: z.string().nullable(),
    name: z.string().nullable(),
  }),
  itemCount: z.number(),
  childFolderCount: z.number(),
  collisions: z.array(
    z.object({
      childFolderId: z.string(),
      childName: z.string(),
      existingFolderId: z.string(),
      existingName: z.string(),
    }),
  ),
  canRemove: z.boolean(),
  consequenceDigest: z.string(),
});

export const foldersStateSchema = z.object({
  generation: z.guid(),
  siteId: z.string().nullable(),
  folders: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      parentId: z.string().nullable(),
      revision: z.number(),
    }),
  ),
  placements: z.record(z.string(), z.string().nullable()),
});

export type RemovalPreview = Pick<
  z.infer<typeof previewResponseSchema>,
  "generation" | "consequenceDigest" | "folder" | "siteId"
>;

const commandSiteSchema = z.object({ siteId: z.string() });

const onWebsite = (user: Person, siteId: string | null): Person =>
  user.selectedWebsite === undefined && siteId !== null
    ? { ...user, selectedWebsite: siteId }
    : user;

export function folderCommands(stack: () => CmsStack) {
  const read = async (user: Person, query = "") =>
    await stack().restAs(
      onWebsite(user, new URLSearchParams(query).get("siteId")),
      "GET",
      query ? `${FOLDERS_ENDPOINT}?${query}` : FOLDERS_ENDPOINT,
    );

  const send = async (user: Person, body: JsonBodyObject) => {
    const { siteId } = commandSiteSchema.parse(body);
    const actor = onWebsite(user, siteId);
    let data = body;

    if (body.action !== "previewRemove" && !("expectedGeneration" in body)) {
      const state = await read(actor, `siteId=${siteId}`);

      data = {
        ...body,
        expectedGeneration:
          state.status === 200
            ? foldersStateSchema.parse(state.json).generation
            : randomUUID(),
      };
    }

    return await stack().restAs(actor, "POST", FOLDERS_ENDPOINT, data);
  };

  const create = async (
    user: Person,
    siteId: string,
    name: string,
    parentId: string | null = null,
    requestKey: string = randomUUID(),
  ) => {
    const res = await send(user, {
      action: "create",
      siteId,
      requestKey,
      name,
      parentId,
    });

    expect(res.status, JSON.stringify(res.json)).toBe(201);

    return folderResponseSchema.parse(res.json).folder;
  };

  const move = async (
    user: Person,
    siteId: string,
    pages: {
      ids: readonly string[];
      from: string | null;
      to: string | null;
      requestKey?: string;
      expectedGeneration?: string;
    },
  ) =>
    await send(user, {
      action: "moveItems",
      siteId,
      ...(pages.expectedGeneration && {
        expectedGeneration: pages.expectedGeneration,
      }),
      requestKey: pages.requestKey ?? randomUUID(),
      targetFolderId: pages.to,
      items: pages.ids.map((pageId) => ({
        pageId,
        expectedFolderId: pages.from,
      })),
    });

  const preview = async (user: Person, siteId: string, folderId: string) =>
    previewResponseSchema.parse(
      (await send(user, { action: "previewRemove", siteId, folderId })).json,
    );

  const remove = async (
    user: Person,
    seen: RemovalPreview,
    requestKey: string = randomUUID(),
  ) =>
    await send(user, {
      action: "remove",
      siteId: seen.siteId,
      requestKey,
      folderId: seen.folder.id,
      expectedGeneration: seen.generation,
      expectedRevision: seen.folder.revision,
      expectedConsequenceDigest: seen.consequenceDigest,
    });

  return { send, read, create, move, preview, remove };
}

type SeedScope = { tenantId: string; siteId: string };

export async function seedPages(
  { admin }: CmsStack,
  { tenantId, siteId }: SeedScope,
  count: number,
  folderId: string | null,
): Promise<string[]> {
  const mark = randomUUID().slice(0, 8);

  const { rows } = await admin.query(
    `insert into cms.pages (tenant, site_id, family, title, slug)
     select $1, $2, 'standard'::cms.enum_pages_family,
            'Seeded ' || g::text, $3::text || '-' || g::text
       from generate_series(1, $4::int) as g
     returning id`,
    [tenantId, siteId, `seeded-${mark}`, count],
  );

  const ids = readRows(rows).map(readRowId);

  await admin.query(
    `insert into cms._pages_v (parent_id, version_tenant, version_site_id, version_family, version_title, version_slug, version__status, latest)
     select id, tenant, site_id, 'standard'::cms.enum__pages_v_version_family, title, slug, 'draft'::cms.enum__pages_v_version_status, true
       from cms.pages
      where id = any($1::uuid[])`,
    [ids],
  );

  if (folderId !== null) {
    await admin.query(
      `insert into cms.library_placements (tenant, site_id, locale, page_id, folder_id)
       select $1, $2, 'en', id, $4 from unnest($3::uuid[]) as id`,
      [tenantId, siteId, ids, folderId],
    );
  }

  return ids;
}

export async function placesOf(
  { admin }: CmsStack,
  ids: readonly string[],
): Promise<{ folder: string | null; n: number }[]> {
  const { rows } = await admin.query<{ folder: string | null; n: number }>(
    `select p.folder_id as folder, count(*)::int as n
       from unnest($1::uuid[]) as wanted(page_id)
       left join cms.library_placements p on p.page_id = wanted.page_id
      group by p.folder_id order by p.folder_id`,
    [ids],
  );

  return rows;
}

export async function clearLibrary(
  { admin }: CmsStack,
  tenantIds: readonly string[],
) {
  const scope = [[...tenantIds]];

  for (const statement of [
    "delete from cms.library_placements where tenant = any($1::text[])",
    "update cms.library_folders set parent_id = null, normalized_name = id::text where tenant = any($1::text[])",
    "delete from cms.library_folders where tenant = any($1::text[])",
    "delete from cms.library_folder_audit where tenant = any($1::text[])",
    "delete from cms.save_receipts where tenant = any($1::text[])",
    "delete from cms.pages where tenant = any($1::text[])",
    "delete from cms._pages_v where version_tenant = any($1::text[])",
  ]) {
    await admin.query(statement, scope);
  }
}

export async function holdFolderTree<T>(
  { admin }: CmsStack,
  { tenantId, siteId }: SeedScope,
  waiting: number,
  run: () => Promise<T>,
): Promise<T> {
  const key = [`library_folders:${tenantId}:${siteId}`];

  await admin.query("select pg_advisory_lock(hashtextextended($1, 0))", key);
  const answer = run();

  try {
    await vi.waitFor(
      async () => {
        const { rows } = await admin.query(
          `select count(*)::int as n from pg_locks
            where locktype = 'advisory' and not granted
              and ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
          key,
        );

        expect(rows).toEqual([{ n: waiting }]);
      },
      { interval: 20, timeout: 10_000 },
    );
  } finally {
    await admin.query(
      "select pg_advisory_unlock(hashtextextended($1, 0))",
      key,
    );
    await answer;
  }

  return await answer;
}

export async function countQueries(
  { payload }: CmsStack,
  run: () => Promise<void>,
): Promise<number> {
  const { pool } = payload.db;

  const watched = new Map<
    PoolClient,
    { calls: () => number; end: () => void }
  >();

  const watch = (client: PoolClient) => {
    if (!watched.has(client)) {
      const spy = vi.spyOn(client, "query");

      watched.set(client, {
        calls: () => spy.mock.calls.length,
        end: () => spy.mockRestore(),
      });
    }
  };

  pool.on("acquire", watch);

  try {
    await run();

    let total = 0;

    for (const { calls } of watched.values()) {
      total += calls();
    }

    return total;
  } finally {
    pool.off("acquire", watch);

    for (const { end } of watched.values()) {
      end();
    }
  }
}
