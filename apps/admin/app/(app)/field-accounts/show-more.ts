import { useEffect, useRef } from "react";
import type { RefObject } from "react";

export function useShowMore(
  items: RefObject<HTMLElement | null>,
  shown: number,
  readMore: () => Promise<boolean>,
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

    if (!(await readMore())) {
      firstNew.current = null;
    }
  };
}
