import { describe, expect, it, vi } from "vitest";

import { withOrganizationLocks } from "../../../apps/admin/src/cms/document-locks";

describe("Web Studio document lock IDs", () => {
  it.each([
    { requested: 0, returned: "0", allowed: true },
    { requested: "17", returned: 17, allowed: true },
    { requested: 17, returned: "017", allowed: false },
    { requested: "17", returned: "18", allowed: false },
    { requested: "17", returned: null, allowed: false },
  ])(
    "checks $requested against the readable document $returned in the selected organization",
    async ({ requested, returned, allowed }) => {
      const find = vi.fn(async () => ({
        docs: returned === null ? [] : [{ id: returned }],
      }));

      const req = {
        user: { id: "editor", tenantId: "selected" },
        payload: {
          collections: {
            pages: {
              config: { slug: "pages", flattenedFields: [{ name: "tenant" }] },
            },
          },
          find,
        },
      };

      const input = {
        req,
        collectionSlug: "pages",
        id: requested,
        returnLockStatus: true,
        updateLastEdited: true,
      };

      const readState = withOrganizationLocks(
        async (args: typeof input) => args,
      );

      await expect(readState(input)).resolves.toStrictEqual({
        ...input,
        returnLockStatus: allowed,
        updateLastEdited: allowed,
      });
      expect(find).toHaveBeenCalledExactlyOnceWith({
        collection: "pages",
        depth: 0,
        limit: 0,
        pagination: false,
        overrideAccess: false,
        req,
        where: {
          and: [
            { id: { in: [requested] } },
            { tenant: { equals: "selected" } },
          ],
        },
      });
    },
  );
});
