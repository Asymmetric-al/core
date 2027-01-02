import { ApiHttpError } from "@asym/api/shared/http-errors";
import { z } from "zod";

import { outsideWebsite } from "../access/tenant-context";
import { webStudioRefusalResponse } from "../auth/web-studio-refusal";
import { parsePayloadJsonBody } from "../payload-request-json";
import { requireEditingActor } from "../ports/actor-port";
import {
  executeFolderCommand,
  folderCommandSchema,
  readFoldersState,
} from "./service";

import type { JsonBodyObject } from "../../../lib/value-guards";
import type { Endpoint } from "payload";

const NO_STORE = { "Cache-Control": "private, no-store" };

const HEX_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const singleParamSchema = z
  .string()
  .transform((value) => {
    const trimmed = value.trim();

    return trimmed.length > 0 ? trimmed : null;
  })
  .catch(null);

const queryParamsSchema = z
  .object({
    siteId: singleParamSchema.optional().default(null),
    pageId: singleParamSchema.optional().default(null),
    pageIds: singleParamSchema.optional().default(null),
  })
  .catch({ siteId: null, pageId: null, pageIds: null });

function json(body: JsonBodyObject, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}

const folderPorts = {
  read: readFoldersState,
  execute: executeFolderCommand,
};

export function createFoldersEndpoints(ports: typeof folderPorts) {
  const webStudioFoldersReadEndpoint: Endpoint = {
    method: "get",
    path: "/web-studio/folders",
    handler: async (req) => {
      requireEditingActor(req);

      const url = req.url ? new URL(req.url) : null;
      const queryParams = queryParamsSchema.parse(req.query);

      const rawSiteId =
        singleParamSchema.parse(url?.searchParams.get("siteId")) ??
        queryParams.siteId;

      if (rawSiteId !== null && !HEX_UUID.test(rawSiteId)) {
        return json(
          { code: "not_found", error: "That website isn’t available." },
          404,
        );
      }

      const rawPageId =
        singleParamSchema.parse(url?.searchParams.get("pageId")) ??
        queryParams.pageId;

      const rawPageIds =
        singleParamSchema.parse(url?.searchParams.get("pageIds")) ??
        queryParams.pageIds;

      const pageIds = [
        ...(rawPageId ? [rawPageId] : []),
        ...(rawPageIds ? rawPageIds.split(",").filter(Boolean) : []),
      ];

      const result = await ports.read(req, {
        siteId: rawSiteId,
        pageIds,
      });

      return json(result.body, result.status);
    },
  };

  const webStudioFoldersCommandEndpoint: Endpoint = {
    method: "post",
    path: "/web-studio/folders",
    handler: async (req) => {
      const actor = requireEditingActor(req);

      let command;

      try {
        command = await parsePayloadJsonBody(req, folderCommandSchema);
      } catch (error) {
        if (error instanceof ApiHttpError && error.status === 415) {
          return json({ errors: [{ message: error.message }] }, 415);
        }

        return json(
          { code: "invalid_request", error: "Invalid folder request." },
          400,
        );
      }

      if (outsideWebsite(actor, command.siteId)) {
        return webStudioRefusalResponse("site_mismatch");
      }

      const result = await ports.execute(req, command);

      return json(result.body, result.status);
    },
  };

  return {
    webStudioFoldersReadEndpoint,
    webStudioFoldersCommandEndpoint,
  };
}

export const { webStudioFoldersReadEndpoint, webStudioFoldersCommandEndpoint } =
  createFoldersEndpoints(folderPorts);
