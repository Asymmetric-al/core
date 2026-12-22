// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";

import { useDataTableWithLiveQuery } from "../../../../packages/ui/components/shadcn/data-table/hooks/use-data-table-live-query";
import { createCollection } from "../../../../packages/ui/node_modules/@tanstack/db/dist/esm/index.js";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";

function pendingCollection(id: string, rows: { id: string }[]) {
  let finish: () => Promise<void>;

  const items = createCollection<{ id: string }>({
    id,
    getKey: (item) => item.id,
    sync: {
      sync({ begin, write, commit, markReady }) {
        finish = async () => {
          begin();

          for (const value of rows) {
            write({ type: "insert", value });
          }

          await commit();
          markReady();
        };
      },
    },
  });

  return { items, key: Object.freeze([id]), finish: () => finish() };
}

test.for(["explicit", "empty", "omitted"])(
  "reports loading for each new source and preserves stable subscriptions (%s key)",
  async (keyMode, { onTestFinished }) => {
    const client = new QueryClient();
    const first = pendingCollection("first", [{ id: "one" }]);
    const next = pendingCollection("next", []);
    const subscribers: number[] = [];

    const stop = first.items.on("subscribers:change", ({ subscriberCount }) => {
      subscribers.push(subscriberCount);
    });

    const fallback = keyMode === "empty" ? [] : undefined;

    const { result, rerender, unmount } = renderHook(
      ({ items, key }: typeof first) =>
        useDataTableWithLiveQuery({
          columns: [],
          queryKey: keyMode === "explicit" ? key : fallback,
          queryBuilder: (q) => q.from({ item: items }),
        }),
      {
        initialProps: first,
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );

    onTestFinished(() => {
      stop();
      unmount();
      client.clear();
    });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.data).toEqual([]);

    await act(first.finish);

    expect(result.current.isLoading).toBe(false);
    expect(result.current.data.map((item) => item.id)).toEqual(["one"]);

    rerender(first);
    rerender({ ...first, key: [...first.key] });
    expect(subscribers).toEqual([1]);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.data.map((item) => item.id)).toEqual(["one"]);

    rerender(next);
    expect(result.current.isLoading).toBe(true);
    expect(result.current.data).toEqual([]);

    await act(next.finish);

    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.data).toEqual([]);
  },
);
