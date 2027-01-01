import { afterEach, expect, test, vi } from "vitest";

import { loadWebStudioDashboardData } from "../../../../apps/admin/src/cms-ui/web-studio/dashboard/load-dashboard-data";
import {
  coreSession,
  fakePayload,
  LATEST_PAGE,
} from "./web-studio-dashboard-payload";

const HIDDEN_PAGE = "6b222222-2222-4222-8222-222222222222";

afterEach(() => {
  vi.restoreAllMocks();
});

test("answers that the pages to check could not be checked when their titles cannot be read, and reports the read", async () => {
  const fixture = await fakePayload();
  const cause = new Error("titles unavailable");

  fixture.find.mockImplementation(async ({ where }) => {
    if (where?.and) {
      throw cause;
    }

    return fixture.emptyPage;
  });

  const { pagesToCheck } = await loadWebStudioDashboardData({
    payload: fixture.payload,
    req: fixture.req,
    open: coreSession({ [LATEST_PAGE]: "shown", [HIDDEN_PAGE]: "not_shown" }),
    permissions: undefined,
  });

  expect(pagesToCheck).toEqual({ items: [], more: 0, unchecked: "all" });
  expect(fixture.error).toHaveBeenCalledExactlyOnceWith(
    { err: cause },
    "Web Studio dashboard: the pages to check read failed",
  );
});
