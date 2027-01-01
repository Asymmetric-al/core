import { readSitePageLinks } from "@asym/api/cms/publish/reads";
import { readLinkedPageAddress } from "@asym/lib/payments/checkout-designations";

import { isJsonBodyRecord, isString } from "../../lib/value-guards";
import type { actorFind } from "./ports/actor-port";
import {
  normalizeSitePagePath,
  PageAddressRefusalError,
  readLinkAddresses,
} from "./publish-serializer";
import { readLinkedSiteHosts } from "./tenancy/core-session";
import { idOf } from "./tenancy/reference-id";

import type { JsonBodyObject } from "../../lib/value-guards";
import type { CoreSession } from "./tenancy/core-session";
import type { PayloadRequest } from "payload";

export class ParentPageRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParentPageRequiredError";
  }
}

type AddressInput = {
  req: PayloadRequest;
  find: typeof actorFind;
  session: CoreSession;
  siteId: string;
  livePages: ReadonlyMap<string, string>;
  pageId?: string;
  page?: JsonBodyObject | null;
};

async function readDraftParent(
  { req, find, siteId }: Pick<AddressInput, "req" | "find" | "siteId">,
  parentId: string,
) {
  const [parent] = await find(req, {
    collection: "pages",
    draft: true,
    limit: 1,
    where: {
      and: [{ site: { equals: siteId } }, { id: { equals: parentId } }],
    },
  });

  return parent;
}

export async function plannedPageAddress({
  req,
  find,
  session,
  siteId,
  livePages,
  pageId,
  page,
}: AddressInput) {
  const parentId = idOf(page?.parentPage)?.toLowerCase();
  let parentPath = parentId ? livePages.get(parentId) : undefined;
  const current = pageId ? livePages.get(pageId) : undefined;

  const lookup =
    parentId && !parentPath && current
      ? await readSitePageLinks(session.client, {
          tenantId: session.tenantId,
          siteId,
          pageId,
          parentId,
          paths: [],
        })
      : undefined;

  if (
    parentId &&
    !parentPath &&
    current &&
    lookup?.unchangedParent &&
    current.slice(current.lastIndexOf("/") + 1) === page?.slug
  ) {
    parentPath = current.slice(0, current.lastIndexOf("/"));
  }

  if (parentId && (!parentPath || parentPath === "/")) {
    const parent = await readDraftParent({ req, find, siteId }, parentId);

    throw new ParentPageRequiredError(
      isString(parent?.title)
        ? `Publish “${parent.title}” first.`
        : "Choose a parent page on this website.",
    );
  }

  const path = page ? normalizeSitePagePath(page.slug, parentPath) : undefined;

  return { path, parentPath };
}

async function hasUnpublishedAddress(
  input: AddressInput & { pageId: string },
): Promise<boolean> {
  try {
    const { path } = await plannedPageAddress(input);

    return path !== input.livePages.get(input.pageId);
  } catch (error) {
    if (
      error instanceof ParentPageRequiredError ||
      error instanceof PageAddressRefusalError
    ) {
      return true;
    }

    throw error;
  }
}

export async function refusedAddressAdvice(
  input: AddressInput,
  refusal: PageAddressRefusalError,
): Promise<string> {
  const parentId = idOf(input.page?.parentPage)?.toLowerCase();

  const parent = parentId ? await readDraftParent(input, parentId) : undefined;

  return parentId &&
    isJsonBodyRecord(parent) &&
    isString(parent.title) &&
    (await hasUnpublishedAddress({ ...input, pageId: parentId, page: parent }))
    ? `Publish “${parent.title}” first.`
    : refusal.advice;
}

export async function publicationAddresses(
  input: AddressInput & {
    navigation?: JsonBodyObject | null;
    ownHosts?: ReadonlySet<string>;
  },
  plan?: Awaited<ReturnType<typeof plannedPageAddress>>,
) {
  const { session, siteId, livePages, pageId, page, navigation, ownHosts } =
    input;

  const { path, parentPath } = plan ?? (await plannedPageAddress(input));
  const current = pageId ? livePages.get(pageId) : undefined;
  const livePaths = new Set(livePages.values());

  const menuAddresses = new Set(
    readLinkAddresses(navigation).map((href) => href.trim()),
  );

  const addresses = ownHosts
    ? [...readLinkAddresses(page), ...menuAddresses]
    : [];

  const paths = new Map<string, string>();
  const ownLinks: string[] = [];

  const linkedHosts = await readLinkedSiteHosts(
    session,
    siteId,
    addresses,
    ownHosts ?? new Set(),
  );

  for (const href of addresses) {
    const linkedPath = readLinkedPageAddress(href, linkedHosts.siteHosts);

    if (linkedPath && linkedPath === current) {
      ownLinks.push(href);
    } else if (linkedPath && !livePaths.has(linkedPath)) {
      paths.set(href, linkedPath);
    }
  }

  const lookup =
    paths.size > 0
      ? await readSitePageLinks(session.client, {
          tenantId: session.tenantId,
          siteId,
          pageId,
          parentId: idOf(page?.parentPage)?.toLowerCase(),
          paths: [...new Set(paths.values())],
        })
      : undefined;

  const isReturning =
    Boolean(pageId) &&
    !current &&
    path !== undefined &&
    (page?.family === undefined ||
      page.family === "standard" ||
      page.family === "article");

  const links = new Map<string, string>();
  const menuLinks = new Map<string, string>();
  const redirects = new Set<string>();
  const replacedMenuPaths = new Set<string>();
  const pageLinks = new Set(current === "/" ? [] : ownLinks);

  const lead = (href: string, destination: string | undefined) => {
    const trimmed = href.trim();

    const parts = /^(https?:\/\/[^/?#]+)?\/(?!\/)[^?#]*([?#].*)?$/i.exec(
      trimmed,
    );

    if (destination && parts) {
      const replaced = (parts[1] ?? "") + destination + (parts[2] ?? "");

      for (const spelling of [href, trimmed]) {
        menuLinks.set(spelling, replaced);

        if (destination !== "/" || path === "/") {
          links.set(spelling, replaced);
        }
      }
    }
  };

  for (const [href, spelling] of paths) {
    const own = isReturning ? lookup?.returning.get(spelling) : undefined;
    const kind = own ?? lookup?.redirects.get(spelling);
    const found = lookup?.links[spelling];

    const isThisPage =
      own !== undefined || (found !== undefined && found === current);

    const destination = isThisPage ? (path ?? found) : found;

    if (
      lookup?.returning.has(spelling) ||
      (isThisPage && kind !== "replacement")
    ) {
      pageLinks.add(href);
    }

    if (kind !== "repair" && kind !== "replacement") {
      lead(href, destination);
      continue;
    }

    if (!page && kind === "replacement") {
      replacedMenuPaths.add(spelling);
    } else if (!page || destination !== "/") {
      redirects.add(spelling);
    }
  }

  if (current !== "/" && path !== current) {
    for (const href of ownLinks) {
      lead(href, path);
    }
  }

  return {
    linkedHosts,
    parentPath,
    path,
    page,
    oldLinks: links,
    oldMenuLinks: menuLinks,
    redirects,
    replacedMenuPaths,
    pageLinks,
  };
}
