import { pictureAnswer, pictureLookup } from "@asym/api/cms/media/picture-use";
import { readPictureUses, recordPictureUse } from "@asym/api/cms/media/reads";
import { ApiHttpError } from "@asym/api/shared/http-errors";
import { z } from "zod";

import { readPublishingActor } from "./access/tenant-context";
import { isWebStudioUnavailable } from "./auth/web-studio-refusal";
import { readPayloadJsonBody } from "./payload-request-json";
import { actorFind, requireEditingActor } from "./ports/actor-port";
import { readWebsitesForEditor } from "./sites-endpoint";
import { openCoreSession } from "./tenancy/core-session";
import type { PictureUse } from "@asym/api/cms/media/picture-use";
import type { JsonBodyValue } from "../../lib/value-guards";
import type { StudioWebsite } from "./studio-websites";
import type { Endpoint, PayloadRequest } from "payload";

const request = z.union([pictureLookup, pictureAnswer]);

const json = (body: JsonBodyValue, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

const missing = () =>
  json({ error: "This picture or website isn’t available." }, 404);

export async function checkPagePictures(
  req: PayloadRequest,
  siteId: string,
  assetIds: string[],
) {
  const session = await openCoreSession(req);

  if (!session) {
    return [];
  }

  return await readPictureUses(
    session.client,
    session.tenantId,
    siteId,
    assetIds,
  );
}

function labelAsInTopBar(
  answers: PictureUse[],
  websites: readonly StudioWebsite[] | null,
): PictureUse[] {
  if (!websites) {
    return answers;
  }

  const placeOf = ({ siteId }: PictureUse) =>
    websites.findIndex(({ id }) => id === siteId);

  return [...answers]
    .sort((left, right) => placeOf(left) - placeOf(right))
    .map((answer) => ({
      ...answer,
      website: websites[placeOf(answer)]?.label ?? answer.website,
    }));
}

export function createPictureHandler(
  open: typeof openCoreSession,
  readWebsites: (
    req: PayloadRequest,
  ) => Promise<readonly StudioWebsite[] | null> = readWebsitesForEditor,
): Endpoint["handler"] {
  return async (req) => {
    const actor = requireEditingActor(req);
    const body = await readPayloadJsonBody(req, request, json);

    if (!body.ok) {
      return body.response;
    }

    const input = body.value;
    const ids = "assetIds" in input ? input.assetIds : [input.assetId];

    try {
      const session = await open(req);

      if (!session) {
        return isWebStudioUnavailable(req)
          ? json({ error: "We couldn’t check this picture. Try again." }, 503)
          : missing();
      }

      if (
        "action" in input &&
        input.action !== "save" &&
        !readPublishingActor(req)
      ) {
        return missing();
      }

      const [pictures, sites, websites] = await Promise.all([
        actorFind(req, {
          collection: "media",
          where: { id: { in: ids } },
          select: { id: true },
        }),
        actorFind(req, {
          collection: "site-presentations",
          where: input.siteId ? { id: { equals: input.siteId } } : undefined,
        }),
        readWebsites(req),
      ]);

      if (!sites.length || pictures.length !== new Set(ids).size) {
        return missing();
      }

      if ("action" in input) {
        const saved = await recordPictureUse(
          session.client,
          actor.tenantId,
          input,
        );

        return json(labelAsInTopBar([saved], websites)[0] ?? saved);
      }

      const answers = await readPictureUses(
        session.client,
        actor.tenantId,
        input.siteId,
        ids,
      );

      const visible = answers.filter((answer) =>
        sites.some((site) => site.id === answer.siteId),
      );

      return visible.length
        ? json(labelAsInTopBar(visible, websites))
        : missing();
    } catch (error) {
      if (error instanceof ApiHttpError && error.status === 409) {
        return json({ error: error.message }, 409);
      }

      if (error instanceof ApiHttpError && error.status === 404) {
        return missing();
      }

      return json({ error: "We couldn’t check this picture. Try again." }, 503);
    }
  };
}

export const pictureEndpoint: Endpoint = {
  method: "post",
  path: "/web-studio/media/answers",
  handler: createPictureHandler(openCoreSession),
};
