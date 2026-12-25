import { useEffect, useRef } from "react";
import type { RefObject } from "react";

export function useShowMore(
  items: RefObject<HTMLElement | null>,
  shown: number,
  fetchNextPage: () => Promise<{ isFetchNextPageError: boolean }>,
) {
  const firstNew = useRef<number | null>(null);

  useEffect(() => {
    if (firstNew.current === null || firstNew.current >= shown) {
      return;
    }

    const added = items.current?.children.item(firstNew.current);
    firstNew.current = null;

    if (added instanceof HTMLElement) {
      added.focus();
    }
  }, [items, shown]);

  return async () => {
    firstNew.current = shown;

    const { isFetchNextPageError } = await fetchNextPage();

    if (isFetchNextPageError) {
      firstNew.current = null;
    }
  };
}
