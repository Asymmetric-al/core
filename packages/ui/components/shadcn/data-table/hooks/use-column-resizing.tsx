"use client";

import { documentStorageKey } from "@asym/database/document-storage";
import { cn } from "@asym/ui/lib/utils";
import { useCallback, useReducer, useState, useEffect } from "react";

import { isCallable, isNumeric, isObjectValue } from "../../../../lib/guards";

import type { ColumnSizingState, RowData, Header } from "../tanstack";
import type { ColumnResizingOptions } from "./column-resizing-options";

export interface UseColumnResizingReturn {
  columnSizing: ColumnSizingState;
  setColumnSizing: (sizing: ColumnSizingState) => void;
  resetColumnSizing: () => void;
  getResizeHandleProps: <TData extends RowData>(
    header: Header<TData>,
  ) => ColumnResizeHandleProps;
  getResizeHandler: <TData extends RowData>(
    header: Header<TData>,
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

function hasResizeRange(width: number, minWidth: number, maxWidth: number) {
  return (
    Number.isFinite(width) &&
    Number.isFinite(minWidth) &&
    Number.isFinite(maxWidth) &&
    minWidth < maxWidth &&
    width >= minWidth &&
    width <= maxWidth
  );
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

  const getResizeHandleProps = useCallback(
    <TData extends RowData>(header: Header<TData>): ColumnResizeHandleProps => {
      const { column } = header;

      if (!enabled || !column.getCanResize()) {
        return {};
      }

      const { minSize, maxSize } = column.columnDef;
      const minWidth = Math.max(minColumnSize, minSize ?? minColumnSize);
      const maxWidth = Math.min(maxColumnSize, maxSize ?? maxColumnSize);
      const width = header.getSize();

      if (!hasResizeRange(width, minWidth, maxWidth)) {
        return {};
      }

      const resize = (nextWidth: number) => {
        dispatchSizing({
          type: "resize",
          id: column.id,
          width: Math.max(minWidth, Math.min(maxWidth, nextWidth)),
        });
      };

      const onResize = (e: React.MouseEvent | React.TouchEvent) => {
        e.preventDefault();
        e.stopPropagation();

        setIsResizing(true);

        const startX = pointerClientX(e);
        const startSize = header.getSize();

        const handleMove = (moveEvent: MouseEvent | TouchEvent) => {
          resize(startSize + pointerClientX(moveEvent) - startX);
        };

        const handleEnd = () => {
          setIsResizing(false);
          document.removeEventListener("mousemove", handleMove);
          document.removeEventListener("mouseup", handleEnd);
          document.removeEventListener("touchmove", handleMove);
          document.removeEventListener("touchend", handleEnd);
          document.removeEventListener("touchcancel", handleEnd);
        };

        document.addEventListener("mousemove", handleMove);
        document.addEventListener("mouseup", handleEnd);
        document.addEventListener("touchmove", handleMove, { passive: true });
        document.addEventListener("touchend", handleEnd, { passive: true });
        document.addEventListener("touchcancel", handleEnd, { passive: true });
      };

      return {
        width,
        minWidth,
        maxWidth,
        onResize,
        onKeyboardResize: (delta) => resize(width + delta),
      };
    },
    [enabled, minColumnSize, maxColumnSize],
  );

  const getResizeHandler = useCallback(
    <TData extends RowData>(header: Header<TData>) =>
      getResizeHandleProps(header).onResize ?? (() => undefined),
    [getResizeHandleProps],
  );

  return {
    columnSizing: columnSizingState,
    setColumnSizing,
    resetColumnSizing,
    getResizeHandler,
    getResizeHandleProps,
    isResizing,
  };
}

type ColumnResizeHandleProps = {
  className?: string;
} & (
  | {
      onResize?: (e: React.MouseEvent | React.TouchEvent) => void;
      onKeyboardResize: (deltaPx: number) => void;
      width: number;
      minWidth: number;
      maxWidth: number;
    }
  | { onResize?: undefined; onKeyboardResize?: undefined }
);

export function ColumnResizeHandle(props: ColumnResizeHandleProps) {
  const range =
    "width" in props &&
    isCallable(props.onKeyboardResize) &&
    hasResizeRange(props.width, props.minWidth, props.maxWidth)
      ? props
      : undefined;

  return (
    <div
      onMouseDown={range?.onResize}
      onTouchStart={range?.onResize}
      onKeyDown={(e) => {
        if (!range || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) {
          return;
        }

        e.preventDefault();
        e.stopPropagation();
        const step = e.shiftKey ? 50 : 10;
        range.onKeyboardResize(e.key === "ArrowRight" ? step : -step);
      }}
      role="separator"
      aria-label={range ? "Resize column" : undefined}
      aria-orientation="vertical"
      aria-valuenow={range?.width}
      aria-valuemin={range?.minWidth}
      aria-valuemax={range?.maxWidth}
      aria-valuetext={range && `${range.width} pixels`}
      tabIndex={range ? 0 : undefined}
      className={cn(
        "translate-x-1/2",
        props.className ??
          (range
            ? "absolute right-0 top-0 z-10 h-full w-1 cursor-col-resize select-none touch-none bg-transparent hover:bg-primary/50 active:bg-primary focus-visible:ring-2 focus-visible:ring-ring transition-colors after:absolute after:inset-y-0 after:-inset-x-2.5 pointer-coarse:after:-inset-x-5"
            : "pointer-events-none absolute right-0 top-0 h-full w-1"),
      )}
    />
  );
}
