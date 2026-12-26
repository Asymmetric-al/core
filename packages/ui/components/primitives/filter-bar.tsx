"use client";

import { Search, X } from "lucide-react";
import * as React from "react";

import { cn } from "@asym/ui/lib/utils";

import { isEmptyNode } from "../../lib/react-node";

import { Badge } from "../shadcn/badge";
import { Button } from "../shadcn/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "../shadcn/input-group";

interface FilterBarProps {
  search?: {
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    label?: string;
    inputRef?: React.RefObject<HTMLInputElement | null>;
  };
  filters?: React.ReactNode;
  activeFilters?: {
    label: string;
    onRemove: () => void;
  }[];
  onReset?: () => void;
  actions?: React.ReactNode;
  className?: string;
}

type ActiveFilter = { label: string; onRemove: () => void };

type PendingFocus = {
  index: number;
  filters: readonly ActiveFilter[];
  searchValue: string | undefined;
};

const EMPTY_ACTIVE_FILTERS: ActiveFilter[] = [];

export function FilterBar({
  search,
  filters,
  activeFilters = EMPTY_ACTIVE_FILTERS,
  onReset,
  actions,
  className,
}: FilterBarProps) {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const fallbackSearchRef = React.useRef<HTMLInputElement | null>(null);
  const searchRef = search?.inputRef ?? fallbackSearchRef;
  const chipsRef = React.useRef<HTMLDivElement | null>(null);
  // Removing a chip (or Clear all) unmounts the focused button. Once the
  // filters update, move focus to the next chip's remove control, else the
  // search field, else the bar itself, so keyboard users keep their place.
  const pendingFocus = React.useRef<PendingFocus | null>(null);
  const searchValue = search?.value;

  React.useEffect(() => {
    const pending = pendingFocus.current;

    if (
      pending === null ||
      (pending.filters === activeFilters && pending.searchValue === searchValue)
    ) {
      return;
    }

    pendingFocus.current = null;

    const { index } = pending;

    const removeButtons =
      chipsRef.current?.querySelectorAll<HTMLButtonElement>(
        "button[data-filter-remove]",
      ) ?? [];

    const next = removeButtons[Math.min(index, removeButtons.length - 1)];
    (next ?? searchRef.current ?? rootRef.current)?.focus();
  }, [activeFilters, searchValue, searchRef]);

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className={cn(
        "@container/filters flex min-w-0 flex-col gap-4 w-full outline-none",
        className,
      )}
    >
      <div className="flex flex-col items-start gap-4 justify-between @3xl/filters:flex-row @3xl/filters:items-center">
        <div className="flex min-w-0 flex-1 flex-col items-start gap-3 w-full @3xl/filters:w-auto @3xl/filters:flex-row @3xl/filters:flex-wrap @3xl/filters:items-center">
          {search && (
            <div className="relative w-full @3xl/filters:w-80">
              <InputGroup>
                <InputGroupAddon>
                  <Search aria-hidden="true" />
                </InputGroupAddon>
                <InputGroupInput
                  ref={searchRef}
                  aria-label={search.label ?? "Search"}
                  placeholder={search.placeholder || "Search..."}
                  value={search.value}
                  onChange={(e) => search.onChange(e.target.value)}
                />
              </InputGroup>
            </div>
          )}

          {isEmptyNode(filters) ? null : (
            <div className="flex flex-wrap items-center gap-2">{filters}</div>
          )}
        </div>

        {isEmptyNode(actions) ? null : (
          <div className="flex w-full flex-wrap items-center justify-end gap-3 @3xl/filters:w-auto">
            {actions}
          </div>
        )}
      </div>

      {(activeFilters.length > 0 || onReset) && (
        <div ref={chipsRef} className="flex flex-wrap items-center gap-2">
          {activeFilters.map((filter, index) => {
            const handleFilterOnRemove = () => {
              pendingFocus.current = {
                index,
                filters: activeFilters,
                searchValue,
              };
              filter.onRemove();
            };

            return (
              <Badge key={filter.label} variant="secondary">
                {filter.label}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={handleFilterOnRemove}
                  aria-label={`Remove ${filter.label} filter`}
                  data-filter-remove=""
                  className="ml-1"
                >
                  <X className="size-3" />
                </Button>
              </Badge>
            );
          })}

          {onReset && (activeFilters.length > 0 || search?.value) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                pendingFocus.current = {
                  index: Number.MAX_SAFE_INTEGER,
                  filters: activeFilters,
                  searchValue,
                };
                onReset();
              }}
            >
              Reset filters
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
