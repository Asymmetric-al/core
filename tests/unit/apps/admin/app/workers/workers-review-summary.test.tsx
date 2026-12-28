// @vitest-environment jsdom
import {
  act,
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
import { getQueryClient } from "../../../../../../packages/database/providers/query-client";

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
  getQueryClient().clear();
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

  it.each(["Retry", "window focus"])(
    "joins a pending %s refresh and withdraws the count before recovery",
    async (trigger) => {
      const client = getQueryClient();
      const refusal = Promise.withResolvers<Response>();

      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ count: 3 }))
        .mockResolvedValueOnce(new Response(null, { status: 500 }))
        .mockReturnValueOnce(refusal.promise)
        .mockResolvedValueOnce(new Response(null, { status: 500 }))
        .mockResolvedValueOnce(Response.json({ count: 1 }));

      vi.stubGlobal("fetch", request);
      render(
        <QueryClientProvider client={client}>
          <WorkersReviewSummary />
        </QueryClientProvider>,
      );

      const link = await screen.findByRole("link", {
        name: "Security level unreviewed: 3 workers",
      });

      await act(() =>
        client.invalidateQueries({
          queryKey: UNREVIEWED_WORKERS_COUNT_QUERY_KEY,
        }),
      );

      const retry = await screen.findByRole("button", { name: "Retry" });
      expect(screen.getByRole("link")).toBe(link);
      expect(screen.getByRole("status").textContent).toMatch(
        /may be out of date/i,
      );
      expect(request).toHaveBeenCalledTimes(2);
      act(() => retry.focus());

      if (trigger === "window focus") {
        act(() => client.getQueryCache().onFocus());
      } else {
        fireEvent.click(retry);
      }

      expect(request).toHaveBeenCalledTimes(3);
      fireEvent.click(retry);
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      refusal.resolve(new Response(null, { status: 403 }));
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(request).toHaveBeenCalledTimes(3);
      await waitFor(() => expect(screen.queryByRole("link")).toBeNull());
      expect(
        client.getQueryData(UNREVIEWED_WORKERS_COUNT_QUERY_KEY),
      ).toBeUndefined();
      expect(document.activeElement).toBe(retry);
      fireEvent.click(retry);
      await waitFor(() =>
        expect(retry.getAttribute("aria-disabled")).not.toBe("true"),
      );
      expect(request).toHaveBeenCalledTimes(4);
      await screen.findByText("Couldn't check workers' security levels.");
      expect(screen.queryByRole("link")).toBeNull();
      expect(document.activeElement).toBe(retry);
      fireEvent.click(retry);

      const recovered = await screen.findByRole("link", {
        name: "Security level unreviewed: 1 worker",
      });

      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(document.activeElement).toBe(recovered);
    },
  );

  it.each([false, true])(
    "lands on the page when the count clears unless focus moved (moved: %s)",
    async (moveFocus) => {
      const client = getQueryClient();
      const recovery = Promise.withResolvers<Response>();
      client.setQueryData(UNREVIEWED_WORKERS_COUNT_QUERY_KEY, 2);
      vi.stubGlobal(
        "fetch",
        vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(new Response(null, { status: 500 }))
          .mockReturnValueOnce(recovery.promise),
      );
      render(
        <QueryClientProvider client={client}>
          <h1>Mission Control</h1>
          <button type="button">Elsewhere</button>
          <WorkersReviewSummary />
        </QueryClientProvider>,
      );
      const retry = await screen.findByRole("button", { name: "Retry" });
      act(() => retry.focus());
      fireEvent.click(retry);
      const elsewhere = screen.getByRole("button", { name: "Elsewhere" });

      if (moveFocus) {
        act(() => elsewhere.focus());
      }

      recovery.resolve(Response.json({ count: 0 }));
      await waitFor(() => expect(screen.queryByRole("link")).toBeNull());
      expect(document.activeElement).toBe(
        moveFocus ? elsewhere : screen.getByRole("heading"),
      );
    },
  );
});
