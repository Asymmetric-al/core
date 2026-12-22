"use client";

import { getNavItemsByRole } from "@asym/config/navigation";
import type { NavItem, NavSubItem, Role } from "@asym/config/navigation";
import { useOrganizationFundsSummary } from "@asym/database/hooks";
import {
  useShortcut,
  useShortcutHint,
} from "@asym/ui/components/primitives/shortcut";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@asym/ui/components/shadcn/command";
import { Kbd } from "@asym/ui/components/shadcn/kbd";
import { Landmark, Search } from "lucide-react";
import { useCallback, useRef, useState } from "react";

import {
  ALL_TIME_PERIOD,
  RESTRICTION_CLASS_LABELS,
  fundNetGivingText,
  fundsGivingHref,
  pinnedOrganizationFunds,
} from "./organization-fund-shortcuts";

import type { OrganizationFundSummary } from "@asym/database/types";

const SEARCH_SHORTCUT = "mod+k";

function OrganizationFundCommand({
  fund,
  onSelect,
}: {
  fund: OrganizationFundSummary;
  onSelect: (href: string) => void;
}) {
  return (
    <CommandItem
      value={`${fund.name} organization fund ${fund.id}`}
      keywords={["fund", "giving"]}
      onSelect={() => onSelect(fundsGivingHref(fund.id))}
    >
      <Landmark aria-hidden />
      <span className="flex min-w-0 flex-col wrap-anywhere">
        <span>{fund.name}</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {RESTRICTION_CLASS_LABELS[fund.restrictionClass]} ·{" "}
          {fundNetGivingText(fund)} all time
        </span>
      </span>
    </CommandItem>
  );
}

function OrganizationFundCommands({
  searching,
  onSelect,
}: {
  searching: boolean;
  onSelect: (href: string) => void;
}) {
  const { summary } = useOrganizationFundsSummary(ALL_TIME_PERIOD);

  if (!summary) {
    return null;
  }

  const pinned = pinnedOrganizationFunds(summary.funds);
  const pinnedIds = new Set(pinned.map((fund) => fund.id));
  const others = summary.funds.filter((fund) => !pinnedIds.has(fund.id));

  return (
    <>
      {pinned.length > 0 ? (
        <CommandGroup heading="Pinned organization funds">
          {pinned.map((fund) => (
            <OrganizationFundCommand
              key={fund.id}
              fund={fund}
              onSelect={onSelect}
            />
          ))}
        </CommandGroup>
      ) : null}
      {searching && others.length > 0 ? (
        <CommandGroup heading="Organization funds">
          {others.map((fund) => (
            <OrganizationFundCommand
              key={fund.id}
              fund={fund}
              onSelect={onSelect}
            />
          ))}
        </CommandGroup>
      ) : null}
    </>
  );
}

export function MissionControlNavigationSearch({
  role,
  capabilities,
  onNavigate,
}: {
  role: Role;
  capabilities?: readonly string[];
  onNavigate: (href: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const returnFocus = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const items: (NavItem & { keywords?: readonly string[] })[] =
    getNavItemsByRole(role, capabilities);

  const shortcut = useShortcutHint(SEARCH_SHORTCUT);
  const canSeeFunds = capabilities?.includes("admin.reports.view") ?? false;

  const openSearch = useCallback((origin: HTMLElement | null) => {
    returnFocus.current = origin;
    setQuery("");
    setOpen(true);
  }, []);

  // Support's container and Care's document handlers take their own keys
  // first; typing and other dialogs or menus keep theirs too.
  useShortcut(
    SEARCH_SHORTCUT,
    () => {
      if (open) {
        setOpen(false);

        return;
      }

      openSearch(
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null,
      );
    },
    { description: "Search Mission Control pages", overlay: inputRef },
  );

  return (
    <>
      <div className="hidden w-60 @xl/mc-header:block">
        <Button
          variant="outline"
          size="sm"
          className="w-full"
          aria-label="Search pages in Mission Control"
          aria-keyshortcuts={shortcut.ariaKeyshortcuts}
          onClick={(event) => openSearch(event.currentTarget)}
        >
          <span className="flex flex-1 items-center gap-2 text-muted-foreground">
            <Search aria-hidden className="size-4" />
            Search pages…
          </span>
          <Kbd aria-hidden>{shortcut.text}</Kbd>
        </Button>
      </div>
      <div className="@xl/mc-header:hidden">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Search pages in Mission Control"
          aria-keyshortcuts={shortcut.ariaKeyshortcuts}
          onClick={(event) => openSearch(event.currentTarget)}
        >
          <Search aria-hidden />
        </Button>
      </div>
      <CommandDialog
        title="Mission Control navigation"
        description="Search the pages available to your role."
        commandLabel="Search Mission Control pages"
        open={open}
        onOpenChange={setOpen}
        onOpenChangeComplete={(isOpen) => {
          if (!isOpen && returnFocus.current?.isConnected) {
            returnFocus.current.focus();
          }
        }}
      >
        <CommandInput
          ref={inputRef}
          aria-label="Search Mission Control pages"
          placeholder="Search pages…"
          value={query}
          onValueChange={setQuery}
        />
        <CommandList>
          <CommandEmpty>No matching pages. Try another page name.</CommandEmpty>
          {open && canSeeFunds ? (
            <OrganizationFundCommands
              searching={query.trim().length > 0}
              onSelect={(href) => {
                setOpen(false);
                onNavigate(href);
              }}
            />
          ) : null}
          <CommandGroup heading="Pages">
            {items.flatMap((item) => [
              <CommandItem
                key={item.id}
                value={`${item.title} ${item.href}`}
                keywords={[...(item.keywords ?? [])]}
                onSelect={() => {
                  setOpen(false);
                  onNavigate(item.href);
                }}
              >
                <item.icon aria-hidden />
                {item.title}
              </CommandItem>,
              // A module's sub-pages, except the one that is the module home.
              ...(item.items ?? [])
                .filter((sub) => sub.href !== item.href)
                .map((sub: NavSubItem & { keywords?: readonly string[] }) => (
                  <CommandItem
                    key={sub.id}
                    value={`${item.title} ${sub.title} ${sub.href}`}
                    keywords={[...(sub.keywords ?? [])]}
                    onSelect={() => {
                      setOpen(false);
                      onNavigate(sub.href);
                    }}
                  >
                    <item.icon aria-hidden />
                    <span>{`${item.title} › ${sub.title}`}</span>
                  </CommandItem>
                )),
            ])}
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </>
  );
}
