/** @vitest-environment jsdom */

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { OpenPartnerFromLink } from "../../../../apps/missionary/app/donors/open-partner-from-link";

const fixture = vi.hoisted(() => ({
  notSetUp: true,
  toast: { error: vi.fn(), success: vi.fn() },
  replace: vi.fn(),
  loadMore: vi.fn(async () => {}),
  selectById: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: fixture.toast }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("partner=gone-partner"),
}));
vi.mock("@asym/auth/tenant-navigation", () => ({
  useRoutePathname: () => "/donors",
  useTenantRouter: () => ({ replace: fixture.replace }),
}));
vi.mock("../../../../apps/missionary/app/donors/use-donors-page-view", () => ({
  useDonorsPageViewFields: () => ({
    donors: {
      all: [],
      hasMore: false,
      isLoadingMore: false,
      loadMore: fixture.loadMore,
      selectById: fixture.selectById,
    },
    status: { isLoading: false, error: null, notSetUp: fixture.notSetUp },
  }),
}));

beforeEach(() => {
  fixture.notSetUp = true;
  fixture.toast.error.mockReset();
  fixture.replace.mockReset();
  fixture.loadMore.mockReset();
});
afterEach(cleanup);

it("2884 F5: while the notice replaces Partners, a link to a partner raises no toast and starts nothing (red: “That partner isn’t in your list any more.” under the notice)", async () => {
  render(<OpenPartnerFromLink />);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(fixture.toast.error).not.toHaveBeenCalled();
  expect(fixture.loadMore).not.toHaveBeenCalled();
  expect(fixture.replace).not.toHaveBeenCalled();
});

it("2884 F5: once Partners is back, the same link is honoured", async () => {
  fixture.notSetUp = false;
  render(<OpenPartnerFromLink />);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(fixture.toast.error).toHaveBeenCalledWith(
    "That partner isn’t in your list any more.",
  );
});
