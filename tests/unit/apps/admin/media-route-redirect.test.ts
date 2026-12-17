import "../../helpers/isolated-next-config";
import { assert, expect, test } from "vitest";

import { nextConfig } from "../../../../apps/admin/next.config";

/**
 * Payload's media route moved from `/api/media/file/` to
 * `/web-studio/api/media/file/` (AL-2675). For the release that moved it,
 * the admin app sent the old address to the new one, so links that still
 * held it kept working while the apps were promoted one after another
 * (council round 2, CR3). A later release drops the old prefix: the admin
 * app sends nothing under `/api/media/file/` anywhere, and
 * `/web-studio/api/media/file/` stays Payload's media route.
 */
test("no longer sends the old media route anywhere", async () => {
  assert.isDefined(nextConfig.redirects);
  const redirects = await nextConfig.redirects();
  expect(
    redirects.filter(
      (redirect) =>
        redirect.source.toLowerCase().startsWith("/api/media") ||
        redirect.destination.includes("/web-studio/api/media/file"),
    ),
  ).toEqual([]);
});
