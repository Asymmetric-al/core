// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkersReviewSummary } from "../../../../../../apps/admin/features/mission-control/components/tiles/workers-review-summary";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { UNREVIEWED_WORKERS_COUNT_QUERY_KEY } from "../../../../../../packages/database/hooks/workers-review";

function mount(count?: number, failed = false) {
  const client = new QueryClient();

  if (count !== undefined) {
    client.setQueryData(UNREVIEWED_WORKERS_COUNT_QUERY_KEY, count);
  }

  const pending = Promise.withResolvers<Response>();

  const request = vi.fn(async (url: string) => {
    if (url !== "/api/admin/workers/unreviewed-count") {
      throw new Error(`Unexpected request ${url}`);
    }

    if (count === undefined) {
      return await pending.promise;
    }

    return failed
      ? new Response(null, { status: 500 })
      : Response.json({ count });
  });

  vi.stubGlobal("fetch", request);

  const view = render(
    <QueryClientProvider client={client}>
      <WorkersReviewSummary />
    </QueryClientProvider>,
  );

  return { ...view, request };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AL-2678 r2b1: Home's Security level unreviewed summary (Q12)", () => {
  it("shows nothing while loading and nothing at 0", () => {
    const loading = mount();
    expect(loading.container.textContent).toBe("");
    loading.unmount();
    const zero = mount(0);
    expect(zero.container.textContent).toBe("");
  });

  it.each([
    [1, "Security level unreviewed: 1 worker"],
    [3, "Security level unreviewed: 3 workers"],
  ])("links %i to the unreviewed filter with no name", (value, text) => {
    mount(value);
    const link = screen.getByRole("link");
    expect(link.textContent).toBe(text);
    expect(link.getAttribute("href")).toBe("/workers?review=unreviewed");
  });

  it("on a failed read says so with Retry, and never shows 0", async () => {
    const view = mount(0, true);
    await view.findByRole("button", { name: "Retry" });
    expect(view.request).toHaveBeenCalledOnce();
    expect(view.container.textContent).toContain(
      "Couldn't check workers' security levels.",
    );
    expect(view.container.textContent).not.toMatch(/\b0\b/);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(view.request).toHaveBeenCalledTimes(2));
  });
});
