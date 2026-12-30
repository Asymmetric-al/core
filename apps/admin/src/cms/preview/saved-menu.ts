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
    const siteId = idOf(doc.site);

    if (!session || !siteId || idOf(doc.tenant) !== session.tenantId) {
      return unavailable;
    }

    const [livePages, ownHosts] = await Promise.all([
      readLiveSitePages(session, siteId, "en"),
      readPublishHosts(session),
    ]);

    const { navigation, linkedHosts } = await publicationAddresses({
      req,
      find: actorFind,
      session,
      siteId,
      livePages,
      navigation: doc,
      ownHosts,
    });

    if (!navigation || linkedHosts.uncheckedHosts.size > 0) {
      return unavailable;
    }

    let serialized: ReturnType<typeof serializeNavigationForPublish>;

    try {
      serialized = serializeNavigationForPublish(
        navigation,
        livePages,
        undefined,
        ownHosts,
        linkedHosts.siteHosts,
      );
    } catch {
      return { status: "invalid" };
    }

    const purpose = serialized.body.purpose === "footer" ? "footer" : "primary";

    const visible = await readMenuPreview(session.client, {
      tenantId: session.tenantId,
      siteId,
      body: serialized.body,
      purpose,
    });

    return visible ? { status: "ready", purpose, ...visible } : unavailable;
  } catch {
    return unavailable;
  }
}
