import { z } from "zod";

import { outsideWebsite, readEditingActor } from "../access/tenant-context";
import { readFolderPlacementPageIds } from "../ports/service-port";
import { CANONICAL_UUID } from "../tenancy/reference-guard";

import type { BaseFilter, Where } from "payload";

const IMPOSSIBLE_PAGE_ID = "00000000-0000-0000-0000-000000000000";

const queryValueSchema = z
  .union([z.string(), z.array(z.string())])
  .transform((value) => {
    const raw = Array.isArray(value) ? (value[0] ?? "") : value;
    const trimmed = raw.trim();

    return trimmed.length > 0 ? trimmed : null;
  })
  .catch(null);

const folderQuerySchema = z
  .object({
    folder: queryValueSchema.optional().default(null),
    search: queryValueSchema.optional().default(null),
    searchScope: queryValueSchema.optional().default(null),
    site: queryValueSchema.optional().default(null),
  })
  .catch({ folder: null, search: null, searchScope: null, site: null });

export const pagesBaseFilter: BaseFilter = async ({ req }) => {
  const actor = readEditingActor(req);

  if (!actor) {
    return null;
  }

  const {
    folder: rawFolder,
    search: rawSearch,
    searchScope: rawSearchScope,
    site: rawSite,
  } = folderQuerySchema.parse(req.query);

  if (!rawFolder) {
    return null;
  }

  if (rawSearch && rawSearchScope === "all") {
    return null;
  }

  const normalizedSite =
    rawSite !== null && CANONICAL_UUID.test(rawSite.toLowerCase())
      ? rawSite.toLowerCase()
      : null;

  if (rawSite !== null && normalizedSite === null) {
    return null;
  }

  if (
    actor.siteId === null ||
    (normalizedSite !== null && outsideWebsite(actor, normalizedSite))
  ) {
    return null;
  }

  const folder = rawFolder.toLowerCase();

  if (folder !== "unfiled" && !CANONICAL_UUID.test(folder)) {
    return null;
  }

  const lookup = await readFolderPlacementPageIds(req, {
    tenant: actor.tenantId.toLowerCase(),
    site: actor.siteId ?? normalizedSite,
    folderId: folder,
  });

  if (lookup.kind === "missing") {
    return null;
  }

  if (lookup.kind === "unfiled") {
    const clauses: Where[] = [{ family: { in: ["standard", "article"] } }];

    if (lookup.siteId !== null) {
      clauses.push({ site: { equals: lookup.siteId } });
    }

    if (lookup.filedPageIds.length > 0) {
      clauses.push({ id: { not_in: lookup.filedPageIds } });
    }

    return { and: clauses };
  }

  return {
    and: [
      { site: { equals: lookup.siteId } },
      { family: { in: ["standard", "article"] } },
      lookup.pageIds.length > 0
        ? { id: { in: lookup.pageIds } }
        : { id: { equals: IMPOSSIBLE_PAGE_ID } },
    ],
  };
};
