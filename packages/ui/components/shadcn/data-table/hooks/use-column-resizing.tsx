"use client";

import { documentStorageKey } from "@asym/database/document-storage";
import { useCallback, useReducer, useState, useEffect } from "react";

import { isNumeric, isObjectValue } from "../../../../lib/guards";

import type { ColumnSizingState, RowData, Header } from "../tanstack";
import type { ColumnResizingOptions } from "./column-resizing-options";

export interface UseColumnResizingReturn {
  columnSizing: ColumnSizingState;
  setColumnSizing: (sizing: ColumnSizingState) => void;
  resetColumnSizing: () => void;
  getResizeHandler: (
    header: Header<RowData>,
  ) => (e: React.MouseEvent | React.TouchEvent) => void;
  isResizing: boolean;
}

const STORAGE_PREFIX = "data-table-column-sizing-";

/**
 * The browser storage key for a table's column sizes: it carries the
 * document's person and tenant (`documentStorageKey`; plan 5.2, WP2b,
 * AL-2675), because storage outlives the document load that switching
 * organization performs. `null` for a document with no scope, which keeps
 * its sizes in memory and stores nothing.
 */
function storageKeyFor(persistKey: string): string | null {
  if (typeof window === "undefined") {
    return null;
  }

  return documentStorageKey(STORAGE_PREFIX + persistKey);
}

function isColumnSizing(value: unknown): value is ColumnSizingState {
  return (
    isObjectValue(value) &&
    !Array.isArray(value) &&
    Object.values(value).every(isNumeric)
  );
}

function loadFromStorage(persistKey: string): ColumnSizingState | null {
  const key = storageKeyFor(persistKey);

  if (!key) {
    return null;
  }

  try {
    const stored = localStorage.getItem(key);
    const parsed: unknown = stored ? JSON.parse(stored) : null;

    return isColumnSizing(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function saveToStorage(persistKey: string, sizing: ColumnSizingState): boolean {
  const key = storageKeyFor(persistKey);

  if (!key) {
    return false;
  }

  try {
    localStorage.setItem(key, JSON.stringify(sizing));

    return true;
  } catch {
    return false;
  }
}

function removeFromStorage(persistKey: string): boolean {
  const key = storageKeyFor(persistKey);

  if (!key) {
    return false;
  }

  try {
    localStorage.removeItem(key);

    return true;
  } catch {
    return false;
  }
}

type PointerSample =
  | { clientX: number }
  | { touches: ArrayLike<{ clientX: number }> };

function pointerClientX(event: PointerSample): number {
  return "touches" in event ? (event.touches[0]?.clientX ?? 0) : event.clientX;
}

type SizingChange =
  | { type: "replace"; sizes: ColumnSizingState }
  | { type: "resize"; id: string; width: number };

function updateSizing(
  sizes: ColumnSizingState,
  change: SizingChange,
): ColumnSizingState {
  return change.type === "replace"
    ? change.sizes
    : { ...sizes, [change.id]: change.width };
}

export function useColumnResizing(
  options: ColumnResizingOptions = {},
): UseColumnResizingReturn {
  const {
    enabled = true,
    minColumnSize = 50,
    maxColumnSize = 500,
    persistKey,
    onColumnSizeChange,
  } = options;

  const [columnSizingState, dispatchSizing] = useReducer(updateSizing, {});

  const [isResizing, setIsResizing] = useState(false);

  useEffect(() => {
    if (!persistKey) {
      return;
    }

    const stored = loadFromStorage(persistKey);

    if (stored) {
      dispatchSizing({ type: "replace", sizes: stored });
    }
  }, [persistKey]);

  useEffect(() => {
    if (persistKey && Object.keys(columnSizingState).length > 0) {
      saveToStorage(persistKey, columnSizingState);
    }
  }, [columnSizingState, persistKey]);

  const setColumnSizing = useCallback(
    (sizing: ColumnSizingState) => {
      dispatchSizing({ type: "replace", sizes: sizing });
      onColumnSizeChange?.(sizing);
    },
    [onColumnSizeChange],
  );

  const resetColumnSizing = useCallback(() => {
    dispatchSizing({ type: "replace", sizes: {} });

    if (persistKey) {
      removeFromStorage(persistKey);
    }

    onColumnSizeChange?.({});
  }, [persistKey, onColumnSizeChange]);

  const getResizeHandler = useCallback(
    (header: Header<RowData>) => {
      if (!enabled) {
        return () => undefined;
      }

      return (e: React.MouseEvent | React.TouchEvent) => {
        e.preventDefault();
        e.stopPropagation();

        setIsResizing(true);

        const startX = pointerClientX(e);

        const startSize = header.getSize();
        const columnId = header.column.id;

        const handleMove = (moveEvent: MouseEvent | TouchEvent) => {
          const currentX = pointerClientX(moveEvent);

          const delta = currentX - startX;

          const newSize = Math.max(
            minColumnSize,
            Math.min(maxColumnSize, startSize + delta),
          );

          dispatchSizing({ type: "resize", id: columnId, width: newSize });
        };

        const handleEnd = () => {
          setIsResizing(false);
          document.removeEventListener("mousemove", handleMove);
          document.removeEventListener("mouseup", handleEnd);
          document.removeEventListener("touchmove", handleMove);
          document.removeEventListener("touchend", handleEnd);
        };

        document.addEventListener("mousemove", handleMove);
        document.addEventListener("mouseup", handleEnd);
        document.addEventListener("touchmove", handleMove, { passive: true });
        document.addEventListener("touchend", handleEnd, { passive: true });
      };
    },
    [enabled, minColumnSize, maxColumnSize],
  );

  return {
    columnSizing: columnSizingState,
    setColumnSizing,
    resetColumnSizing,
    getResizeHandler,
    isResizing,
  };
}

export function ColumnResizeHandle({
  onResize,
  onKeyboardResize,
  className,
}: {
  onResize: (e: React.MouseEvent | React.TouchEvent) => void;
  /**
   * Keyboard alternative to dragging; receives the width delta in px
   * (ArrowLeft/ArrowRight move by 10px, 50px with Shift).
   */
  onKeyboardResize?: (deltaPx: number) => void;
  className?: string;
}) {
  return (
    <div
      onMouseDown={onResize}
      onTouchStart={onResize}
      onKeyDown={(e) => {
        if (!onKeyboardResize) {
          return;
        }

        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") {
          return;
        }

        e.preventDefault();
        const step = e.shiftKey ? 50 : 10;
        onKeyboardResize(e.key === "ArrowRight" ? step : -step);
      }}
      role="separator"
      aria-label="Resize column"
      aria-orientation="vertical"
      tabIndex={onKeyboardResize ? 0 : -1}
      className={
        className ??
        "absolute right-0 top-0 h-full w-1 cursor-col-resize select-none touch-none bg-transparent hover:bg-primary/50 active:bg-primary transition-colors"
      }
      style={{
        transform: "translateX(50%)",
      }}
    />
  );
}
