import { readFileSync } from "node:fs";
import { z } from "zod";

import { DONOR_CODE_ROUTE_PATHS } from "../../apps/donor/lib/code-route-paths.ts";
import { budgetLimit } from "../../packages/lib/cms/capacity-profile.ts";
import {
  DONOR_ROOT_STATIC_FILES,
  PERMANENT_PUBLIC_PAGE_SEGMENTS,
  hasReservedPagePrefix,
  isPublicSiteScreen,
  isReservedPublicPageSlug,
  resolvePublicCmsCtaHref,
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
      archived: z.boolean().default(false),
      superseded: z.boolean().default(false),
      subjectKind: z.string().nullable().default("standard"),
      cta: z
        .object({
          label: z.string().nullish(),
          family: z.string().nullish(),
          missionaryId: z.string().trim().pipe(z.guid()).nullish().catch(null),
          fundId: z.string().trim().pipe(z.guid()).nullish().catch(null),
        })
        .nullish(),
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
    } else if (reservesAddress(row)) {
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

  if (
    row.kind === "draft" &&
    route.history.size &&
    !route.history.has(row.page)
  ) {
    return quarantine("reserved by another page's history");
  }

  return mapped(
    row.kind === "draft" ? "draft address" : "same-page history",
    row.page,
  );
}

function routeDisposition(row, routes, existingPages) {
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

  const past = row.kind === "release" && !row.live;
  const invalid = past ? unassigned : quarantine;

  if (!validPath(row.path, row.kind === "draft")) {
    return invalid("invalid address");
  }

  if (reservedPath(row.path)) {
    return invalid("reserved or source-owned route");
  }

  if (past && !reservesAddress(row)) {
    return unassigned("this page kind does not reserve past addresses");
  }

  return classifyRoute(row, routes.get(key(row, row.path)));
}

function referenceHref(row) {
  if (row.kind === "legacy") {
    return row.path;
  }

  if (!row.cta) {
    return sanitizePublicCmsHref(row.path);
  }

  const { family, label, missionaryId, fundId } = row.cta;

  return resolvePublicCmsCtaHref({
    rawHref: row.path,
    pageType: family === "missionary" ? "missionary_giving" : family,
    label,
    missionaryId,
    fundId,
  });
}

function referenceDisposition(row, pages, targets) {
  if (row.kind === "literal" && row.superseded) {
    return retired("superseded stored link");
  }

  if (!row.known || row.locale !== "en" || row.issue) {
    return quarantine(row.issue ?? "unknown site or locale");
  }

  const unresolved = row.archived && !row.live ? unassigned : quarantine;

  const href = referenceHref(row);

  const path = row.kind === "legacy" ? href : href?.split(/[?#]/u)[0];

  if (row.kind === "menu" && row.page) {
    const samePage = !row.path || targets.get(key(row, path)) === row.page;

    return samePage && pages.has(key(row, row.page))
      ? mapped("page reference", row.page)
      : unresolved("unresolved menu page");
  }

  if (
    row.kind === "legacy" &&
    row.retired &&
    !row.page &&
    validPath(row.path, false) &&
    !targets.has(key(row, row.path)) &&
    !reservedPath(row.path)
  ) {
    return retired("explicit retirement");
  }

  if (row.kind === "legacy" && !row.page) {
    return quarantine("no declared owner");
  }

  if (row.kind !== "legacy" && href) {
    if (href.startsWith("#")) {
      return { disposition: "fragment", reason: "same page" };
    }

    if (!href.startsWith("/")) {
      const { protocol } = new URL(href);

      if (protocol === "mailto:") {
        return { disposition: "mail", reason: "email address" };
      }

      if (protocol === "tel:") {
        return { disposition: "phone", reason: "phone number" };
      }

      return { disposition: "external", reason: "external website" };
    }

    if (
      reserved.includes(path) ||
      isPublicSiteScreen(path) ||
      DONOR_CODE_ROUTE_PATHS.includes(path.replace(/\/$/u, ""))
    ) {
      return { disposition: "screen", reason: "site destination" };
    }
  }

  const owner = targets.get(key(row, path));

  if (!owner && !row.page && row.kind !== "legacy" && href?.startsWith("/#")) {
    return unassigned(
      "visitors get a not-found page because there is no home page",
    );
  }

  if (!owner || row.retired || (row.page && row.page !== owner)) {
    return unresolved("unresolved or conflicting destination");
  }

  return mapped("exact address", owner);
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
    screen: 0,
  };

  const counts = new Map();

  function record(row, result) {
    const { tenant, site, locale, kind, source, page, path } = row;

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
    record(row, result);

    if (result.disposition === "mapped") {
      targets.set(key(row, row.path), row.page);

      if (row.kind === "draft") {
        pages.add(key(row, row.page));
      }
    }
  }

  const legacy = legacySchema.parse(extra);

  for (const row of legacy) {
    references.push({
      ...row,
      kind: "legacy",
      known: sites.has(key(row, null)),
    });
  }

  for (const row of references) {
    record(row, referenceDisposition(row, pages, targets));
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
    process.stderr.write(
      error instanceof UpgradeStartedError
        ? `${error.message}\n`
        : "Could not verify the page inventory. Check the release target, flat schema, read access and legacy route file. Stop before migrating.\n",
    );
    process.exitCode = 2;
  }
}
