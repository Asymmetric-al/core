import { assert } from "vitest";

import type { BasePayload } from "../../../apps/admin/node_modules/payload/dist/index.js";

export function preferenceEndpoint(
  payload: BasePayload,
  method: "get" | "post",
) {
  const endpoints =
    payload.collections["payload-preferences"]?.config.endpoints;

  const endpoint = Array.isArray(endpoints)
    ? endpoints.find(
        (entry) => entry.method === method && entry.path === "/:key",
      )
    : undefined;

  assert.isDefined(endpoint);

  return endpoint.handler;
}
