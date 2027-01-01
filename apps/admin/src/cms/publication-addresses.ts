import { readSitePageLinks } from "@asym/api/cms/publish/reads";
import { readLinkedPageAddress } from "@asym/lib/payments/checkout-designations";

import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../lib/value-guards";
import type { actorFind } from "./ports/actor-port";
import { normalizeSitePagePath, readLinkAddresses } from "./publish-serializer";
import { readLinkedSiteHosts } from "./tenancy/core-session";
import { idOf } from "./tenancy/reference-id";

import type { JsonBodyObject, JsonBodyValue } from "../../lib/value-guards";
import type { CoreSession } from "./tenancy/core-session";
import type { PayloadRequest } from "payload";

function replaceLinks(
  doc: JsonBodyObject,
  links: Map<string, string>,
): JsonBodyObject {
  function visit(value: JsonBodyValue, key = ""): JsonBodyValue {
    if (isString(value) && readLinkAddresses(value, key).length > 0) {
      return links.get(value) ?? value;
    }

    if (isJsonBodyArray(value)) {
      return value.map((item) => visit(item));
    }

    return isJsonBodyRecord(value) ? replaceLinks(value, links) : value;
  }

  return links.size === 0
    ? doc
    : Object.fromEntries(
        Object.entries(doc).map(([key, value]) => [key, visit(value, key)]),
      );
}

export class ParentPageRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParentPageRequiredError";
  }
}

export async function publicationAddresses(input: {
  req: PayloadRequest;
  find: typeof actorFind;
  session: CoreSession;
  siteId: string;
  livePages: ReadonlyMap<string, string>;
  pageId?: string;
  page?: JsonBodyObject | null;
  navigation?: JsonBodyObject | null;
  ownHosts?: ReadonlySet<string>;
}) {
  const {
    req,
    find,
    session,
    siteId,
    livePages,
    pageId,
    page,
    navigation,
    ownHosts,
  } = input;

  const parentId = idOf(page?.parentPage)?.toLowerCase();
  let parentPath = parentId ? livePages.get(parentId) : undefined;
  const current = pageId ? livePages.get(pageId) : undefined;
  const livePaths = new Set(livePages.values());

  const addresses = ownHosts
    ? [...readLinkAddresses(page), ...readLinkAddresses(navigation)]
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
    const path = readLinkedPageAddress(href, linkedHosts.siteHosts);

    if (path && path === current) {
      ownLinks.push(href);
    } else if (path && !livePaths.has(path)) {
      paths.set(href, path);
    }
  }

  const lookup =
    paths.size > 0 || (parentId && !parentPath && current)
      ? await readSitePageLinks(session.client, {
          tenantId: session.tenantId,
          siteId,
          pageId,
          parentId,
          paths: [...new Set(paths.values())],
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
    const [parent] = await find(req, {
      collection: "pages",
      draft: true,
      limit: 1,
      where: {
        and: [{ site: { equals: siteId } }, { id: { equals: parentId } }],
      },
    });

    throw new ParentPageRequiredError(
      isString(parent?.title)
        ? `Publish “${parent.title}” first.`
        : "Choose a parent page on this website.",
    );
  }

  const path = page ? normalizeSitePagePath(page.slug, parentPath) : undefined;
  const links = new Map<string, string>();

  const lead = (href: string, destination: string | undefined) => {
    const trimmed = href.trim();

    const parts = /^(https?:\/\/[^/?#]+)?\/(?!\/)[^?#]*([?#].*)?$/i.exec(
      trimmed,
    );

    if (destination && parts) {
      const replaced = (parts[1] ?? "") + destination + (parts[2] ?? "");
      links.set(href, replaced);
      links.set(trimmed, replaced);
    }
  };

  for (const [href, spelling] of paths) {
    const destination = lookup?.links[spelling];
    const isThisPage = destination !== undefined && destination === current;
    lead(href, isThisPage ? (path ?? destination) : destination);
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
    navigation: navigation ? replaceLinks(navigation, links) : null,
  };
}
