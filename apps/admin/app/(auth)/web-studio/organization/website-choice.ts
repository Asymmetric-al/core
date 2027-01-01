import "server-only";

import {
  safeWebStudioNext,
  webStudioChooserAddress,
  webStudioWebsiteChooserAddress,
} from "@asym/auth/web-studio";
import { cookies } from "next/headers";

import { readFormText } from "../../../(app)/_lib/route-guards";
import { clipboardResetCookie } from "@/src/cms/clipboard-reset";
import { chooseStudioWebsite } from "@/src/cms/studio-websites";
import { decideWebStudioRequest } from "@/src/cms/web-studio-access";
import { webStudioTenantCookie } from "@/src/cms/web-studio-tenant-cookie";
import { readServerWebsites } from "@/src/cms/website-directory";
import type { StudioDirectory } from "@/src/cms/website-directory";

export async function setChosenWebsite(
  data: FormData,
  directory: StudioDirectory = readServerWebsites,
): Promise<string> {
  const next = safeWebStudioNext(readFormText(data, "next"));
  const { signedIn, decision } = await decideWebStudioRequest();

  if (signedIn.kind === "signed_out") {
    return `/login?next=${encodeURIComponent(webStudioWebsiteChooserAddress(next))}`;
  }

  if (signedIn.kind === "unavailable") {
    return webStudioWebsiteChooserAddress(next);
  }

  if (decision?.kind !== "allow") {
    return webStudioChooserAddress(next, { refused: true });
  }

  const { assignment } = decision;
  const { tenantId, assignmentId } = assignment;

  if (
    tenantId !== readFormText(data, "tenant") ||
    assignmentId !== readFormText(data, "assignment")
  ) {
    return webStudioChooserAddress(next, { refused: true });
  }

  const choice = chooseStudioWebsite(
    await directory(assignment),
    readFormText(data, "website"),
  );

  if (choice.kind !== "selected") {
    return webStudioWebsiteChooserAddress(next, choice.kind !== "unavailable");
  }

  const store = await cookies();
  store.set(
    await webStudioTenantCookie({
      tenantId,
      assignmentId,
      siteId: choice.website.id,
    }),
  );
  store.set(clipboardResetCookie());

  return next;
}
