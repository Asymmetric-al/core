import {
  assertSupabaseDatasourceAllowedForE2EBypass,
  isE2EAuthBypassEnabled,
} from "@asym/auth/e2e-auth";
import { headers } from "next/headers";
import { createPayloadRequest } from "payload";
import { cache } from "react";

import { PRINCIPAL_LINKS_SLUG } from "./access/tenant-context";
import { actorFind } from "./ports/actor-port";
import { readStudioWebsites } from "./studio-websites";
import { isString } from "../../lib/value-guards";
import { webStudioPage } from "./web-studio-operations";
import { readWebsitesForEditor } from "./sites-endpoint";

import type { StudioWebsite } from "./studio-websites";
import type { ActiveAssignment } from "@asym/auth/principal";
import type { BasePayload } from "payload";

export type StudioDirectory = (
  assignment: ActiveAssignment,
) => Promise<readonly StudioWebsite[] | null>;

async function createWebsiteRequest(
  assignment: ActiveAssignment,
  payload: BasePayload,
  requestHeaders: Headers,
) {
  if (assignment.membershipRole !== "staff") {
    return null;
  }

  const collection: typeof PRINCIPAL_LINKS_SLUG = PRINCIPAL_LINKS_SLUG;

  const user = {
    collection,
    id: assignment.userId,
    createdAt: "",
    updatedAt: "",
    tenantId: assignment.tenantId,
    assignmentId: assignment.assignmentId,
    staffRole: assignment.staffRole,
    isTenantAdmin: assignment.isTenantAdmin,
  };

  return await createPayloadRequest({
    payload,
    req: { headers: requestHeaders },
    user,
  });
}

export async function readAssignmentWebsites(
  assignment: ActiveAssignment,
  payload: BasePayload,
  requestHeaders: Headers,
) {
  const req = await createWebsiteRequest(assignment, payload, requestHeaders);

  if (!req) {
    return null;
  }

  if (assignment.revision === "e2e-bypass" && isE2EAuthBypassEnabled()) {
    assertSupabaseDatasourceAllowedForE2EBypass(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
    );
    const rows = actorFind(req, { collection: "site-presentations" });

    return await readStudioWebsites({
      active: async () => (await rows).map(({ id }) => ({ id, host: null })),
      presentations: async () =>
        (await rows).map(({ id, createdAt }) => ({
          id,
          createdAt: isString(createdAt) ? createdAt : "",
        })),
    });
  }

  return await readWebsitesForEditor(req);
}

type RenderDirectoryEntry = { sites?: ReturnType<StudioDirectory> };

export function shareWebsiteReadInRender(
  read: StudioDirectory,
): StudioDirectory {
  const lookup = cache((_key: string): RenderDirectoryEntry => ({}));

  return (row) => {
    const entry = lookup(
      JSON.stringify([
        row.userId,
        row.tenantId,
        row.assignmentId,
        row.revision,
        row.membershipRole,
        row.staffRole,
        row.isTenantAdmin,
      ]),
    );

    entry.sites ??= read(row);

    return entry.sites;
  };
}

export const readServerWebsites = shareWebsiteReadInRender(
  async (assignment: ActiveAssignment) => {
    try {
      const { getPayloadClient } = await import("./get-payload");

      return await readAssignmentWebsites(
        assignment,
        await getPayloadClient(),
        await headers(),
      );
    } catch {
      return null;
    }
  },
);

export type OtherWebsites = {
  assignment: ActiveAssignment;
  websites: readonly StudioWebsite[];
};

export async function findLinkedWebsite(
  others: OtherWebsites | undefined,
  collection: string | undefined,
  missingId: string | string[] | undefined,
) {
  if (
    !others ||
    (collection !== "pages" &&
      collection !== "navigation" &&
      collection !== "forms") ||
    !isString(missingId) ||
    webStudioPage(["collections", collection, missingId]) !== "document"
  ) {
    return null;
  }

  const { assignment, websites } = others;
  const documentId = missingId.toLowerCase();

  try {
    const { getPayloadClient } = await import("./get-payload");

    const req = await createWebsiteRequest(
      assignment,
      await getPayloadClient(),
      await headers(),
    );

    if (!req) {
      return null;
    }

    const [row] = await actorFind(req, {
      collection,
      draft: collection === "pages",
      where: {
        id: { equals: documentId },
        site: { in: websites.map(({ id }) => id) },
      },
      limit: 1,
      select: { site: true, tenant: true },
    });

    if (row?.id !== documentId || row.tenant !== assignment.tenantId) {
      return null;
    }

    const website = websites.find(({ id }) => id === row.site);

    return website ? ({ website, collection, documentId } as const) : null;
  } catch {
    return null;
  }
}
