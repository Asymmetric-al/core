import {
  pagePublicationState,
  readPagePublicationHeads,
} from "@asym/api/cms/publish/page-publication";
import { z } from "zod";

import { isCallable, isString } from "../../lib/value-guards";

import { pageVersionSave } from "./stale-document";

import type { CoreSession } from "./tenancy/core-session";
import type {
  PagePublicationState,
  PageVisibility,
} from "@asym/api/cms/publish/page-publication";
import type { PayloadRequest } from "payload";

export type PagePublicationAnswer = {
  states: Record<string, PagePublicationState>;
  visibility: Record<string, PageVisibility>;
  paths?: Record<string, string>;
};

const uuid = z.guid().toLowerCase();

const latestPageVersionSchema = z.object({
  id: uuid,
  parent: z.union([uuid, z.object({ id: uuid })]),
});

async function readLatestPageVersions(
  req: PayloadRequest,
  tenantId: string,
  ids: readonly string[],
): Promise<Map<string, { id: string; updatedAt: string }> | null> {
  if (!isCallable(req.payload?.findVersions)) {
    return null;
  }

  try {
    const result = await req.payload.findVersions({
      collection: "pages",
      depth: 0,
      limit: 0,
      overrideAccess: false,
      pagination: false,
      req,
      select: { parent: true, updatedAt: true, version: { updatedAt: true } },
      user: req.user,
      where: {
        and: [
          { parent: { in: [...ids] } },
          { latest: { equals: true } },
          { "version.tenant": { equals: tenantId } },
        ],
      },
    });

    return new Map(
      result.docs.flatMap((doc) => {
        const parsed = latestPageVersionSchema.safeParse(doc);
        const updatedAt = pageVersionSave.parse(doc);

        if (!parsed.success || updatedAt === null) {
          return [];
        }

        const { parent, id } = parsed.data;
        const parentId = isString(parent) ? parent : parent.id;

        return [[parentId, { id, updatedAt }]];
      }),
    );
  } catch {
    return null;
  }
}

export async function readPagePublication(
  req: PayloadRequest,
  session: CoreSession,
  input: { tenantId: string; ids: readonly string[]; locale: string },
): Promise<PagePublicationAnswer | null> {
  const [heads, latest] = await Promise.all([
    readPagePublicationHeads(session.client, {
      tenantId: input.tenantId,
      docIds: input.ids,
      locale: input.locale,
    }),
    readLatestPageVersions(req, input.tenantId, input.ids),
  ]);

  if (!heads.ok || !latest) {
    return null;
  }

  const paths: Record<string, string> = {};
  const answer: PagePublicationAnswer = { states: {}, visibility: {} };

  for (const [id, version] of latest) {
    const head = heads.value.get(id) ?? null;
    answer.states[id] = pagePublicationState(head, version);

    if (head?.status === "live") {
      answer.visibility[id] = head.visibility;

      if (head.path) {
        paths[id] = head.path;
      }
    }
  }

  if (Object.keys(paths).length > 0) {
    answer.paths = paths;
  }

  return answer;
}
