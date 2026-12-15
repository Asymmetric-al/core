/** @vitest-environment jsdom */

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { OpenPartnerFromLink } from "../../../../apps/missionary/app/donors/open-partner-from-link";

const fixture = vi.hoisted(() => ({
  notSetUp: true,
  hasMore: false,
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
      hasMore: fixture.hasMore,
      isLoadingMore: false,
      loadMore: fixture.loadMore,
      selectById: fixture.selectById,
    },
    status: { isLoading: false, error: null, notSetUp: fixture.notSetUp },
  }),
}));

beforeEach(() => {
  fixture.notSetUp = true;
  fixture.hasMore = false;
  fixture.toast.error.mockReset();
  fixture.replace.mockReset();
  fixture.loadMore.mockReset();
});

afterEach(cleanup);

test("2884 F5: while the notice replaces Partners, a link to a partner raises no toast and starts nothing (red: “That partner isn’t in your list any more.” under the notice)", async () => {
  render(<OpenPartnerFromLink />);
  await new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
  expect(fixture.toast.error).not.toHaveBeenCalled();
  expect(fixture.loadMore).not.toHaveBeenCalled();
  expect(fixture.replace).not.toHaveBeenCalled();
});

test("2884 F5: once Partners is back, the same link is honoured", async () => {
  fixture.notSetUp = false;
  render(<OpenPartnerFromLink />);
  await new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
  expect(fixture.toast.error).toHaveBeenCalledWith(
    "That partner isn’t in your list any more.",
  );
});

test("WP7 1e, issue 2835 point 5: a link whose page load the notice paused asks for that page again once Partners is back, with the same partners loaded", async () => {
  fixture.notSetUp = false;
  fixture.hasMore = true;
  const { rerender } = render(<OpenPartnerFromLink />);
  await new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
  expect(fixture.loadMore).toHaveBeenCalledOnce();
  fixture.notSetUp = true;
  rerender(<OpenPartnerFromLink />);
  fixture.notSetUp = false;
  rerender(<OpenPartnerFromLink />);
  await new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
  expect(fixture.loadMore).toHaveBeenCalledTimes(2);
});
