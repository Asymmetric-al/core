import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import {
  readOldAddresses,
  repairAddress,
  searchAddressTargets,
} from "@asym/api/cms/publish/reads";
import { z } from "zod";

import {
  addressHistory,
  addressTargets,
  repairReceipt,
} from "./address-contract";
import { readPayloadJsonBody } from "./payload-request-json";
import { normalizeSitePagePath } from "./publish-serializer";

import type { CoreSession } from "./tenancy/core-session";
import type { Endpoint, PayloadRequest } from "payload";
import type { JsonBodyValue } from "../../lib/value-guards";

const uuid = z.guid().transform((id) => id.toLowerCase());
const offset = z.coerce.number().int().min(0).max(2_147_483_647).default(0);
const historyQuery = z.strictObject({ siteId: uuid, docId: uuid, offset });

const targetQuery = z.strictObject({
  siteId: uuid,
  docId: uuid.optional(),
  search: z.string().max(budgetLimit("address.searchCharacters")).default(""),
  offset,
});

const repairBody = z.strictObject({
  siteId: uuid,
  path: z
    .string()
    .min(2)
    .max(budgetLimit("page.addressCharacters") + 1),
  targetReleaseId: uuid.nullable(),
  revision: uuid.nullable(),
  requestKey: uuid,
});

function exactAddress(path: string) {
  const end = path.lastIndexOf("/");

  try {
    return (
      normalizeSitePagePath(
        path.slice(end + 1),
        end > 0 ? path.slice(0, end) : undefined,
      ) === path
    );
  } catch {
    return false;
  }
}

function query(req: PayloadRequest) {
  return Object.fromEntries(
    new URL(req.url ?? "https://admin.local").searchParams,
  );
}

export function addressEndpoints(
  publisher: (
    req: PayloadRequest,
  ) => Promise<
    CoreSession & { refuseWebsite: (siteId: string) => Response | null }
  >,
  json: (body: JsonBodyValue, status?: number) => Response,
  refusal: (error: {
    code: string;
    hint?: string;
    message: string;
  }) => Response,
) {
  const webStudioAddressesEndpoint: Endpoint = {
    method: "get",
    path: "/web-studio/old-addresses",
    handler: async (req) => {
      const { client, tenantId, refuseWebsite } = await publisher(req);
      const input = historyQuery.safeParse(query(req));

      if (!input.success) {
        return json({ error: "Choose a page on this website." }, 400);
      }

      const outside = refuseWebsite(input.data.siteId);

      if (outside) {
        return outside;
      }

      const { data, error } = await readOldAddresses(client, {
        tenantId,
        ...input.data,
      });

      if (error) {
        return refusal(error);
      }

      const result = addressHistory.safeParse(data);

      return result.success
        ? json(result.data)
        : json({ error: "Could not check old web addresses." }, 503);
    },
  };

  const webStudioAddressTargetsEndpoint: Endpoint = {
    method: "get",
    path: "/web-studio/address-targets",
    handler: async (req) => {
      const { client, tenantId, refuseWebsite } = await publisher(req);
      const input = targetQuery.safeParse(query(req));

      if (!input.success) {
        return json(
          { error: "Search for a listed page on this website." },
          400,
        );
      }

      const outside = refuseWebsite(input.data.siteId);

      if (outside) {
        return outside;
      }

      const { data, error } = await searchAddressTargets(client, {
        tenantId,
        ...input.data,
      });

      if (error) {
        return refusal(error);
      }

      const result = addressTargets.safeParse(data);

      return result.success
        ? json(result.data)
        : json({ error: "Could not check listed pages." }, 503);
    },
  };

  const webStudioRepairEndpoint: Endpoint = {
    method: "post",
    path: "/web-studio/repair-address",
    handler: async (req) => {
      const { client, tenantId, refuseWebsite } = await publisher(req);
      const input = await readPayloadJsonBody(req, repairBody, json);

      if (!input.ok) {
        return input.response;
      }

      const outside = refuseWebsite(input.value.siteId);

      if (outside) {
        return outside;
      }

      if (
        !exactAddress(input.value.path) ||
        !(input.value.revision || input.value.targetReleaseId)
      ) {
        return json(
          {
            error:
              "Enter an unused web address beginning with /, using lowercase letters, numbers and hyphens.",
          },
          400,
        );
      }

      const { data, error } = await repairAddress(client, {
        tenantId,
        ...input.value,
      });

      if (error) {
        return refusal(error);
      }

      const result = repairReceipt.safeParse(data);

      return result.success && result.data.revision === input.value.requestKey
        ? json(result.data)
        : json({ error: "Could not confirm the change. Try again." }, 503);
    },
  };

  return {
    webStudioAddressesEndpoint,
    webStudioAddressTargetsEndpoint,
    webStudioRepairEndpoint,
  };
}
