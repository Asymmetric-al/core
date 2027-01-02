import { readFileSync } from "node:fs";
import { z } from "zod";

import { budgetLimit } from "../../packages/lib/cms/capacity-profile.ts";
import {
  DONOR_ROOT_STATIC_FILES,
  PERMANENT_PUBLIC_PAGE_SEGMENTS,
  hasReservedPagePrefix,
  isPublicSiteScreen,
  isReservedPublicPageSlug,
  sanitizePublicCmsHref,
} from "../../packages/lib/cms/public-page.ts";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { queryJson } from "../release/lib/postgres.mjs";
import {
  assertTarget,
  readReleaseSettings,
  withDatabaseCaFile,
} from "../release/release-database.mjs";

const scope = z.object({ tenant: z.guid(), site: z.guid() });

const inventorySchema = z.object({
  treeInstalled: z.boolean(),
  sites: z.array(scope),
  closedTenants: z.array(z.guid()).default([]),
  total: z.int().nonnegative(),
  pages: z.int().nonnegative(),
  claims: z.array(
    z.object({
      tenant: z.string().nullable(),
      site: z.string().nullable(),
      locale: z.string(),
      kind: z.enum(["draft", "stored", "release", "head", "menu", "literal"]),
      source: z.string(),
      page: z.string().nullable(),
      path: z.string().nullable(),
      live: z.boolean(),
      currentPath: z.string().nullish(),
      displaced: z.boolean().optional(),
      subjectKind: z.string().nullable().default("standard"),
      known: z.boolean(),
      issue: z.string().nullable(),
    }),
  ),
});

const legacySchema = z.array(
  scope
    .extend({
      locale: z.literal("en"),
      source: z.string().min(1),
      path: z.string().min(1),
      page: z.guid().nullable(),
      retired: z.boolean(),
    })
    .strict(),
);

const reserved = [
  ...PERMANENT_PUBLIC_PAGE_SEGMENTS,
  ...DONOR_ROOT_STATIC_FILES,
  "index",
].map((name) => `/${name}`);

function key(row, value) {
  return JSON.stringify([row.tenant, row.site, row.locale, value]);
}

function validPath(path, draft) {
  if (path === "/") {
    return true;
  }

  if (
    !path?.startsWith("/") ||
    path.length - 1 > budgetLimit("page.addressCharacters")
  ) {
    return false;
  }

  const parts = path.slice(1).split("/");

  return (
    parts.length <= (draft ? 1 : budgetLimit("page.addressParts")) &&
    parts.every(
      (part) =>
        part.length <= budgetLimit("page.addressPartCharacters") &&
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(part),
    )
  );
}

function reservedPath(path) {
  return (
    path !== "/" &&
    (reserved.includes(path) ||
      isPublicSiteScreen(path) ||
      isReservedPublicPageSlug(path.slice(1)) ||
      hasReservedPagePrefix(path.slice(1)))
  );
}

function missingPage(row, existingPages) {
  return row.kind === "release" && !existingPages.has(key(row, row.page));
}

function reservesAddress(row) {
  return row.subjectKind === "standard" || row.subjectKind === "article";
}

function routeIndex(rows) {
  const routes = new Map();

  for (const row of rows) {
    if (row.kind !== "draft" && row.kind !== "release") {
      continue;
    }

    const address = key(row, row.path);

    const route = routes.get(address) ?? {
      drafts: new Set(),
      history: new Set(),
      live: new Set(),
    };

    if (row.live) {
      route.live.add(row.page);
    }

    if (row.kind === "draft") {
      route.drafts.add(row.page);
    } else if (row.path !== "/" && reservesAddress(row)) {
      route.history.add(row.page);
    }

    routes.set(address, route);
  }

  return routes;
}

function quarantine(reason) {
  return { disposition: "quarantined", reason };
}

function unassigned(reason) {
  return { disposition: "unassigned", reason };
}

function mapped(reason, page) {
  return { disposition: "mapped", reason, page };
}

function retired(reason) {
  return { disposition: "retired", reason };
}

function classifyRoute(row, route) {
  if (route.live.size > 1) {
    return quarantine("multiple live owners");
  }

  if (route.live.size === 1) {
    if (!route.live.has(row.page)) {
      return row.kind === "release"
        ? retired("another page is live")
        : quarantine("another page is live");
    }

    return mapped("live owner", row.page);
  }

  if (row.kind === "draft" && route.drafts.size > 1) {
    return quarantine("competing drafts without a live owner");
  }

  if (route.history.size > 1) {
    return row.kind === "draft"
      ? quarantine("disputed history")
      : unassigned("disputed history");
  }

  if (row.kind === "draft" && route.history.size) {
    if (!route.history.has(row.page)) {
      return quarantine("reserved by another page's history");
    }

    if (row.path !== row.currentPath) {
      return quarantine("page has left this address");
    }
  }

  return mapped(
    row.kind === "draft" ? "draft address" : "same-page history",
    row.page,
  );
}

function routeDisposition(row, routes, existingPages) {
  const past = row.kind === "release" && !row.live;

  if (past && row.known && row.locale !== "en") {
    return unassigned("past release in another language");
  }

  if (!row.known || row.locale !== "en" || row.issue) {
    return quarantine(row.issue ?? "unknown site or locale");
  }

  if (missingPage(row, existingPages)) {
    return row.live
      ? quarantine("page no longer exists")
      : unassigned("page no longer exists");
  }

  if (row.kind === "stored") {
    return retired("superseded stored spelling");
  }

  if (row.kind === "draft" && !row.path) {
    return unassigned("missing draft address");
  }

  const invalid = past || row.kind === "draft" ? unassigned : quarantine;

  if (!validPath(row.path, row.kind === "draft")) {
    return invalid("invalid address");
  }

  if (reservedPath(row.path)) {
    return invalid("reserved or source-owned route");
  }

  if (row.displaced) {
    return quarantine("stored address of a page with no draft address");
  }

  if (past && row.path === "/") {
    return unassigned("past home pages do not reserve this address");
  }

  if (past && !reservesAddress(row)) {
    return unassigned("this page kind does not reserve past addresses");
  }

  return classifyRoute(row, routes.get(key(row, row.path)));
}

function legacyDisposition(row, sites, targets) {
  if (!sites.has(key(row, null))) {
    return quarantine("unknown site or locale");
  }

  const owner = targets.get(key(row, row.path));

  if (
    row.retired &&
    !row.page &&
    !owner &&
    validPath(row.path, false) &&
    !reservedPath(row.path)
  ) {
    return retired("explicit retirement");
  }

  if (!row.page) {
    return quarantine("no declared owner");
  }

  return !row.retired && owner === row.page
    ? mapped("exact address", owner)
    : quarantine("unresolved or conflicting destination");
}

function linkDisposition(row, pages, targets) {
  const missing = unassigned("not matched to one page on this list");

  if (!row.known || row.issue) {
    return missing;
  }

  const href = sanitizePublicCmsHref(row.path);
  const owner = href && targets.get(key(row, href.split(/[?#]/u)[0]));

  if (row.kind === "menu" && row.page) {
    return (!row.path || owner === row.page) && pages.has(key(row, row.page))
      ? mapped("page reference", row.page)
      : missing;
  }

  if (href?.startsWith("#")) {
    return { disposition: "fragment", reason: "same page" };
  }

  if (href && !href.startsWith("/")) {
    const { protocol } = new URL(href);

    if (protocol === "mailto:") {
      return { disposition: "mail", reason: "email address" };
    }

    if (protocol === "tel:") {
      return { disposition: "phone", reason: "phone number" };
    }

    return { disposition: "external", reason: "external website" };
  }

  return owner ? mapped("exact address", owner) : missing;
}

class UpgradeStartedError extends Error {
  name = "UpgradeStartedError";
}

export function reconcilePageTree(input, extra = []) {
  const inventory = inventorySchema.parse(input);

  if (inventory.treeInstalled) {
    throw new UpgradeStartedError(
      "The page tree upgrade has already started. Run the check on a backup from before the first Core migration.",
    );
  }

  if (inventory.total !== inventory.claims.length) {
    throw new Error("Expected the complete flat page inventory.");
  }

  const existingPages = new Set(
    inventory.claims
      .filter((row) => row.kind === "draft" && row.page)
      .map((row) => key(row, row.page)),
  );

  const closedTenants = new Set(inventory.closedTenants);
  const routes = routeIndex(inventory.claims);
  const pages = new Set();
  const seenPages = new Set();
  const targets = new Map();
  const claims = [];
  const references = [];

  const totals = {
    mapped: 0,
    retired: 0,
    quarantined: 0,
    unassigned: 0,
    external: 0,
    mail: 0,
    phone: 0,
    fragment: 0,
  };

  const counts = new Map();

  function record(row, result) {
    const { tenant, site, locale, kind, source, page } = row;
    const path = sanitizePublicCmsHref(row.path);

    claims.push({
      tenant,
      site,
      locale,
      kind,
      source,
      page,
      path: path?.startsWith("/") ? path.split(/[?#]/u)[0] : null,
      ...result,
    });
    totals[result.disposition] += 1;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }

  const sites = new Set();

  for (const site of inventory.sites) {
    const row = { ...site, locale: "en", kind: "reserved" };
    sites.add(key(row, null));

    for (const path of reserved) {
      record({ ...row, source: path, path }, mapped("reserved route", null));
    }
  }

  for (const row of inventory.claims) {
    if (row.kind === "menu" || row.kind === "literal") {
      references.push(row);
      continue;
    }

    if (row.kind === "draft" && row.page) {
      seenPages.add(row.page);
    }

    const result = routeDisposition(row, routes, existingPages);

    if (
      row.kind === "draft" &&
      closedTenants.has(row.tenant) &&
      result.disposition === "quarantined"
    ) {
      record(row, unassigned(result.reason));
      continue;
    }

    record(row, result);

    if (result.disposition === "mapped") {
      targets.set(key(row, row.path), row.page);

      if (row.kind === "draft" || row.live) {
        pages.add(key(row, row.page));
      }
    }
  }

  for (const row of references) {
    record(row, linkDisposition(row, pages, targets));
  }

  const legacy = legacySchema.parse(extra);

  for (const row of legacy) {
    record({ ...row, kind: "legacy" }, legacyDisposition(row, sites, targets));
  }

  const total =
    inventory.total + legacy.length + inventory.sites.length * reserved.length;

  if (
    seenPages.size !== inventory.pages ||
    total !== claims.length ||
    total !== Object.values(totals).reduce((sum, value) => sum + value, 0)
  ) {
    throw new Error("The inventory does not reconcile.");
  }

  const blocked = totals.quarantined > 0;

  return {
    exitCode: blocked ? 1 : 0,
    message: blocked
      ? "Stop. Resolve the quarantined claims before migrating."
      : "All claims accounted for.",
    pages: inventory.pages,
    counts: Object.fromEntries(counts),
    totals: { ...totals, total },
    blocking: claims.filter((claim) => claim.disposition === "quarantined"),
    unassigned: claims.filter((claim) => claim.disposition === "unassigned"),
    claims,
  };
}

function checkPageTree() {
  const settings = readReleaseSettings();
  assertTarget(settings);
  const legacy = JSON.parse(readFileSync(process.argv[2], "utf-8"));

  const query = readFileSync(
    new URL("lib/page-tree-claims.sql", import.meta.url),
    "utf-8",
  );

  const connection = withDatabaseCaFile(settings);

  try {
    const inventory = queryJson({
      databaseUrl: connection.settings.databaseUrl,
      sqlStateErrors: true,
      sql: `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
           SET LOCAL row_security = off;
           ${query}
           ROLLBACK;`,
    });

    return reconcilePageTree(inventory, legacy);
  } finally {
    connection.remove();
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    const report = checkPageTree();
    process.stdout.write(`${JSON.stringify(report)}\n`);
    process.exitCode = report.exitCode;
  } catch (error) {
    if (error instanceof UpgradeStartedError) {
      process.stderr.write(`${error.message}\n`);
    } else if (error.code === "ENOBUFS") {
      process.stderr.write(
        "The page inventory is too large for the output limit. Stop before migrating.\n",
      );
    } else {
      process.stderr.write(
        "Could not verify the page inventory. Check the release target, flat schema, read access and legacy route file. Stop before migrating.\n",
      );
    }

    process.exitCode = 2;
  }
}
