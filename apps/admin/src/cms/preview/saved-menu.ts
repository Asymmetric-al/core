import { readMenuPreview } from "@asym/api/cms/publish/reads";
import type { MenuPurpose, PublicMenuItem } from "@asym/lib/cms/public-menu";
import type { PayloadRequest } from "payload";

import type { JsonBodyObject } from "../../../lib/value-guards";
import { actorFind } from "../ports/actor-port";
import { publicationAddresses } from "../publication-addresses";
import { serializeNavigationForPublish } from "../publish-serializer";
import {
  openCoreSession,
  readLiveSitePages,
  readPublishHosts,
} from "../tenancy/core-session";
import { idOf } from "../tenancy/reference-id";

import type { CoreSession } from "../tenancy/core-session";

type SavedMenu =
  | {
      status: "ready";
      siteId: string;
      body: ReturnType<typeof serializeNavigationForPublish>["body"];
    }
  | { status: "invalid" | "unavailable" };

async function readMenuAddresses(
  req: PayloadRequest,
  session: CoreSession,
  doc: JsonBodyObject,
  pageId?: string,
) {
  const siteId = idOf(doc.site);

  if (!siteId || idOf(doc.tenant) !== session.tenantId) {
    return null;
  }

  const [livePages, ownHosts] = await Promise.all([
    readLiveSitePages(session, siteId, "en"),
    readPublishHosts(session),
  ]);

  const addresses = await publicationAddresses({
    req,
    find: actorFind,
    session,
    siteId,
    livePages,
    pageId,
    navigation: doc,
    ownHosts,
  });

  return addresses.linkedHosts.uncheckedHosts.size > 0
    ? null
    : { ...addresses, siteId, livePages, ownHosts };
}

export async function readLinksToPage(
  req: PayloadRequest,
  session: CoreSession,
  doc: JsonBodyObject,
  pageId: string,
): Promise<ReadonlySet<string> | null> {
  const addresses = await readMenuAddresses(req, session, doc, pageId);

  return addresses?.pageLinks ?? null;
}

export async function readSavedMenu(
  req: PayloadRequest,
  session: CoreSession,
  doc: JsonBodyObject,
): Promise<SavedMenu> {
  const addresses = await readMenuAddresses(req, session, doc);

  if (!addresses) {
    return { status: "unavailable" };
  }

  const { siteId, livePages, ownHosts, linkedHosts, oldMenuLinks } = addresses;

  try {
    const { body } = serializeNavigationForPublish(
      doc,
      livePages,
      undefined,
      ownHosts,
      linkedHosts.siteHosts,
      oldMenuLinks,
    );

    return { status: "ready", siteId, body };
  } catch {
    return { status: "invalid" };
  }
}

export type SavedMenuPreview =
  | {
      status: "ready";
      purpose: MenuPurpose;
      items: readonly PublicMenuItem[];
      siteName: string | null;
    }
  | { status: "invalid" | "unavailable" };

export async function previewSavedMenu(
  req: PayloadRequest,
  doc: JsonBodyObject,
): Promise<SavedMenuPreview> {
  const unavailable = { status: "unavailable" } as const;

  try {
    const session = await openCoreSession(req);

    if (!session) {
      return unavailable;
    }

    const saved = await readSavedMenu(req, session, doc);

    if (saved.status !== "ready") {
      return { status: saved.status };
    }

    const purpose = saved.body.purpose === "footer" ? "footer" : "primary";

    const visible = await readMenuPreview(session.client, {
      tenantId: session.tenantId,
      siteId: saved.siteId,
      body: saved.body,
      purpose,
    });

    return visible ? { status: "ready", purpose, ...visible } : unavailable;
  } catch {
    return unavailable;
  }
}
