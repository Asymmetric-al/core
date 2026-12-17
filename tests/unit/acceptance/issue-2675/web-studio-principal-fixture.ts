import { vi } from "vitest";
import { z } from "zod";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";

const principal = z.object({ id: z.string(), email: z.string().nullable() });
const filter = z.object({ id: z.object({ equals: z.string() }) });

export function webStudioPrincipalFixture() {
  const payload = new BasePayload();
  const store = new Map<string, z.infer<typeof principal>>();

  vi.spyOn(payload, "find").mockImplementation(
    async ({ collection, where }) => {
      if (collection !== "principal-links") {
        throw new Error(`Unexpected collection ${collection}`);
      }

      const row = store.get(filter.parse(where).id.equals);
      const docs = row ? [row] : [];

      return {
        docs,
        totalDocs: docs.length,
        hasNextPage: false,
        hasPrevPage: false,
        limit: 0,
        pagingCounter: 1,
        totalPages: 1,
      };
    },
  );

  vi.spyOn(payload, "create").mockImplementation(
    async ({ collection, data }) => {
      if (collection !== "principal-links") {
        throw new Error(`Unexpected collection ${collection}`);
      }

      const row = principal.parse(data);
      store.set(row.id, row);

      return row;
    },
  );

  vi.spyOn(payload, "update").mockImplementation(
    async ({ collection, id, data }) => {
      if (collection !== "principal-links") {
        throw new Error(`Unexpected collection ${collection}`);
      }

      const row = principal.parse({ ...store.get(String(id)), ...data });
      store.set(row.id, row);

      return row;
    },
  );

  return async (headers: Headers) => {
    payload.config = await (
      await import("../../../../apps/admin/payload.config")
    ).default;

    const req = await createPayloadRequest({
      payload,
      req: { method: "GET", headers, context: {} },
    });

    return { headers, payload, req };
  };
}
