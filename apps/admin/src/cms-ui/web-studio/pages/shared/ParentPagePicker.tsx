"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@asym/ui/components/shadcn/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@asym/ui/components/shadcn/popover";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { cn } from "@asym/ui/lib/utils";
import { CheckIcon, ChevronDownIcon, SearchIcon } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { buildPageAddressMap } from "../../../../cms/page-address";
import { evaluateParentChoices } from "./page-tree-model";

import type { SitePageSummary } from "./page-tree-model";
import type { KeyboardEvent } from "react";

const PAGE_LIMIT = 100;

export type ParentPagePickerProps = {
  id: string;
  value: string | null;
  pages: readonly SitePageSummary[];
  subjectId?: string | null;
  loading?: boolean;
  loadError?: string | null;
  onRetryLoad?: () => void;
  disabled?: boolean;
  invalid?: boolean;
  "aria-describedby"?: string;
  "aria-labelledby"?: string;
  onOpenChange?: (open: boolean) => void;
  onChange: (parentId: string | null) => void;
};

export function ParentPagePicker({
  id,
  value,
  pages,
  subjectId,
  loading = false,
  loadError = null,
  onRetryLoad,
  disabled = false,
  invalid = false,
  "aria-describedby": ariaDescribedBy,
  "aria-labelledby": ariaLabelledBy,
  onOpenChange,
  onChange,
}: ParentPagePickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE_LIMIT);
  const listboxId = useId();
  const valueId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);

  const normalizedValue = value?.trim().toLowerCase() || null;

  const addresses = useMemo(() => buildPageAddressMap(pages), [pages]);

  const currentParent = useMemo(() => {
    if (!normalizedValue) {
      return null;
    }

    const found = pages.find(
      (page) => page.id.trim().toLowerCase() === normalizedValue,
    );

    if (!found) {
      return null;
    }

    return {
      title: found.title.trim() || found.slug,
      address: addresses.get(normalizedValue) ?? null,
    };
  }, [addresses, normalizedValue, pages]);

  const { eligible, ineligible } = useMemo(
    () => evaluateParentChoices({ pages, subjectId, search }),
    [pages, search, subjectId],
  );

  const query = search.trim().toLowerCase();

  const showTopLevel =
    !query || "top level".includes(query) || "/".includes(query);

  const shownEligible = eligible.slice(0, limit);
  const hasMore = eligible.length > shownEligible.length;
  const shownIneligible = query ? ineligible.slice(0, 20) : [];
  const remaining = ineligible.length - shownIneligible.length;

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);

    if (!nextOpen) {
      setSearch("");
      setLimit(PAGE_LIMIT);
    }

    onOpenChange?.(nextOpen);
  }

  function selectOption(nextValue: string | null) {
    onChange(nextValue);
    handleOpenChange(false);
  }

  function optionButtons(): HTMLButtonElement[] {
    const container = listboxRef.current;

    if (!container) {
      return [];
    }

    return [
      ...container.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ];
  }

  function showMore() {
    const shown = optionButtons().length;

    flushSync(() => setLimit(limit + PAGE_LIMIT));
    optionButtons().at(shown)?.focus();
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      const first = optionButtons().at(0);

      if (first) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  function onOptionKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const buttons = optionButtons();
    const index = buttons.indexOf(event.currentTarget);

    if (index === -1) {
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = buttons.at(index + 1) ?? buttons.at(0);
      next?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();

      if (index === 0) {
        searchRef.current?.focus();
      } else {
        buttons.at(index - 1)?.focus();
      }
    } else if (event.key === "Home") {
      event.preventDefault();
      buttons.at(0)?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      buttons.at(-1)?.focus();
    }
  }

  let triggerLabel = "Top level";

  if (normalizedValue) {
    if (currentParent) {
      triggerLabel = currentParent.address
        ? `${currentParent.title} (${currentParent.address})`
        : currentParent.title;
    } else if (loading) {
      triggerLabel = "Loading parent…";
    } else {
      triggerLabel = "Current parent";
    }
  }

  const triggerLabelledBy = ariaLabelledBy
    ? `${ariaLabelledBy} ${valueId}`
    : undefined;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            id={id}
            type="button"
            variant="outline"
            disabled={disabled}
            aria-invalid={invalid || undefined}
            aria-describedby={ariaDescribedBy}
            aria-labelledby={triggerLabelledBy}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={
              open && (showTopLevel || shownEligible.length > 0)
                ? listboxId
                : undefined
            }
            className="w-full"
          >
            <span className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left font-normal">
              <span id={valueId} className="min-w-0 flex-1 truncate">
                {triggerLabel}
              </span>
              <ChevronDownIcon
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
            </span>
          </Button>
        }
      />
      <PopoverContent align="start" className="w-80 max-w-(--available-width)">
        <InputGroup>
          <InputGroupAddon align="inline-start">
            <SearchIcon aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            ref={searchRef}
            autoFocus
            value={search}
            aria-label="Search parent pages"
            placeholder="Search pages…"
            onChange={(event) => {
              setSearch(event.target.value);
              setLimit(PAGE_LIMIT);
            }}
            onKeyDown={onSearchKeyDown}
          />
        </InputGroup>
        {loading ? (
          <div
            role="status"
            className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground"
          >
            <Spinner />
            Loading pages…
          </div>
        ) : null}
        {loadError ? (
          <div className="mt-2">
            <Alert variant="destructive">
              <AlertDescription>
                <div className="flex flex-col gap-2">
                  <span>{loadError}</span>
                  {onRetryLoad ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="self-start"
                      onClick={onRetryLoad}
                    >
                      Try again
                    </Button>
                  ) : null}
                </div>
              </AlertDescription>
            </Alert>
          </div>
        ) : null}
        {showTopLevel || shownEligible.length > 0 ? (
          <div
            ref={listboxRef}
            id={listboxId}
            role="listbox"
            aria-label="Parent page options"
            className="mt-2 flex max-h-60 flex-col gap-0.5 overflow-y-auto p-0.5"
          >
            {showTopLevel ? (
              <button
                type="button"
                role="option"
                aria-selected={normalizedValue === null}
                className={cn(
                  "flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  normalizedValue === null && "bg-accent/60 font-medium",
                )}
                onClick={() => selectOption(null)}
                onKeyDown={onOptionKeyDown}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="wrap-anywhere">Top level</span>
                  <span className="text-xs text-muted-foreground">/</span>
                </span>
                {normalizedValue === null ? (
                  <CheckIcon aria-hidden="true" className="size-4 shrink-0" />
                ) : null}
              </button>
            ) : null}
            {shownEligible.map((option) => {
              const isSelected =
                option.id.trim().toLowerCase() === normalizedValue;

              return (
                <button
                  key={option.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={cn(
                    "flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    isSelected && "bg-accent/60 font-medium",
                  )}
                  onClick={() => selectOption(option.id)}
                  onKeyDown={onOptionKeyDown}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="wrap-anywhere">{option.title}</span>
                    <span className="text-xs text-muted-foreground wrap-anywhere">
                      {option.address}
                    </span>
                  </span>
                  {isSelected ? (
                    <CheckIcon aria-hidden="true" className="size-4 shrink-0" />
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
        {!loading && !showTopLevel && shownEligible.length === 0 ? (
          <p
            role="status"
            className="mt-2 px-2 py-2 text-xs text-muted-foreground"
          >
            No pages can be chosen for “{search.trim()}”.
          </p>
        ) : null}
        {hasMore ? (
          <div className="mt-1 border-t pt-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full"
              onClick={showMore}
            >
              Show more ({eligible.length - shownEligible.length} left)
            </Button>
          </div>
        ) : null}
        {shownIneligible.length > 0 ? (
          <div
            role="region"
            aria-label="Pages that can’t be chosen as a parent"
            className="mt-2 border-t pt-2"
          >
            <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">
              Can’t be chosen
            </p>
            <ul className="m-0 flex max-h-40 list-none flex-col gap-1 overflow-y-auto px-2 py-0">
              {shownIneligible.map((item) => (
                <li key={item.id} className="text-xs">
                  <span className="font-medium wrap-anywhere">
                    {item.title}
                  </span>
                  {item.address ? (
                    <span className="ml-1 text-muted-foreground wrap-anywhere">
                      {item.address}
                    </span>
                  ) : null}
                  <p className="text-muted-foreground">{item.reason}</p>
                </li>
              ))}
            </ul>
            {remaining > 0 && (
              <p className="px-2 pt-1 text-xs text-muted-foreground">
                {remaining} more {remaining === 1 ? "page" : "pages"} can’t be
                chosen. Narrow your search to see more.
              </p>
            )}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
