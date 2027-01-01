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

export async function readSavedMenu(
  req: PayloadRequest,
  session: CoreSession,
  doc: JsonBodyObject,
): Promise<SavedMenu> {
  const siteId = idOf(doc.site);

  if (!siteId || idOf(doc.tenant) !== session.tenantId) {
    return { status: "unavailable" };
  }

  const [livePages, ownHosts] = await Promise.all([
    readLiveSitePages(session, siteId, "en"),
    readPublishHosts(session),
  ]);

  const { linkedHosts, oldMenuLinks } = await publicationAddresses({
    req,
    find: actorFind,
    session,
    siteId,
    livePages,
    navigation: doc,
    ownHosts,
  });

  if (linkedHosts.uncheckedHosts.size > 0) {
    return { status: "unavailable" };
  }

  try {
    const { body } = serializeNavigationForPublish(
      doc,
      livePages,
      undefined,
      ownHosts,
      linkedHosts.siteHosts,
      oldMenuLinks,
      "preview",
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
