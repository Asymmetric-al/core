"use client";

import { getNavItemsByRole } from "@asym/config/navigation";
import type { NavItem, Role } from "@asym/config/navigation";
import { useFixedDocumentScope } from "@asym/database/document-scope";
import {
  useAdminCrmSearch,
  rememberCrmRecord,
  useOrganizationFundsSummary,
} from "@asym/database/hooks";
import { crmSearchPrefix } from "@asym/database/types";
import { foldForSearch } from "@asym/lib/search-text";
import {
  useShortcut,
  useShortcutHint,
} from "@asym/ui/components/primitives/shortcut";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  commandScore,
  useCommandState,
} from "@asym/ui/components/shadcn/command";
import { Kbd } from "@asym/ui/components/shadcn/kbd";
import { useLoadRetry } from "@asym/ui/hooks";
import {
  Building2,
  Church,
  History,
  House,
  Landmark,
  Search,
  UserRound,
  UsersRound,
} from "lucide-react";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { workersHref } from "../workers/worker-view";
import {
  ALL_TIME_PERIOD,
  RESTRICTION_CLASS_LABELS,
  fundNetGivingText,
  fundPeriodText,
  fundsGivingHref,
  pinnedOrganizationFunds,
} from "./organization-fund-shortcuts";

import type {
  CrmSearchGroup,
  CrmSearchRecord,
  OrganizationFundSummary,
} from "@asym/database/types";

const SEARCH_SHORTCUT = "mod+k";
const WITHOUT_ACCENTS_SCORE = 0.99;

interface NavigationCommand {
  title: string;
  parent?: string;
  href: string;
  icon: NavItem["icon"];
  keywords?: readonly string[];
  fund?: OrganizationFundSummary;
  record?: CrmSearchRecord;
}

function pageCommands(item: NavItem): NavigationCommand[] {
  return [
    item,
    // A module's sub-pages, except the one that is the module home.
    ...(item.items ?? [])
      .filter((sub) => sub.href !== item.href)
      .map((sub) => ({ ...sub, parent: item.title, icon: item.icon })),
  ];
}

function fundCommand(fund: OrganizationFundSummary): NavigationCommand {
  return {
    title: fund.name,
    href: fundsGivingHref(fund.id),
    icon: Landmark,
    keywords: ["fund", "giving"],
    fund,
  };
}

function textScore(
  title: string,
  value: string,
  query: string,
  keywords: readonly string[] = [],
) {
  if (!query || title.toLowerCase() === query.toLowerCase()) {
    return 1;
  }

  return commandScore(value, query, [...keywords]);
}

function matchScore(command: NavigationCommand, query: string) {
  const { title, parent, href, fund, keywords } = command;

  if (!fund) {
    const label = parent ? `${parent} ${title}` : title;

    return textScore(title, `${label} ${href}`, query, keywords);
  }

  const value = `${title} organization fund ${fund.id}`;

  return Math.max(
    textScore(title, value, query, keywords),
    WITHOUT_ACCENTS_SCORE *
      textScore(
        foldForSearch(title),
        foldForSearch(value),
        foldForSearch(query),
        keywords,
      ),
  );
}

function rankGroup(
  heading: string,
  commands: NavigationCommand[],
  query: string,
) {
  const matches = commands
    .flatMap((command) => {
      const score = matchScore(command, query);

      return score > 0 ? [{ command, score }] : [];
    })
    .sort((a, b) => b.score - a.score);

  return { heading, matches, score: matches[0]?.score ?? 0 };
}

interface FundResults {
  funds?: OrganizationFundSummary[];
  fundPeriod?: string;
  fundNotice?: ReactNode;
}

interface NavigationResultsProps {
  inputRef: RefObject<HTMLInputElement | null>;
  items: NavItem[];
  records?: boolean;
  query: string;
  onSelect: (href: string) => void;
}

function NavigationOption({
  command,
  fundPeriod,
  inputRef,
  onSelect,
}: Pick<NavigationResultsProps, "inputRef" | "onSelect"> &
  Pick<FundResults, "fundPeriod"> & {
    command: NavigationCommand;
  }) {
  const optionRef = useRef<HTMLDivElement>(null);
  const value = command.record?.id ?? command.href;
  const selected = useCommandState((state) => state.value === value);

  useLayoutEffect(() => {
    const input = inputRef.current;
    const option = optionRef.current;

    if (!selected || !input || !option) {
      return () => undefined;
    }

    input.setAttribute("aria-activedescendant", option.id);

    return () => input.removeAttribute("aria-activedescendant");
  }, [inputRef, selected]);

  return (
    <CommandItem
      ref={optionRef}
      value={value}
      disabled={!command.href}
      onSelect={() => {
        if (!command.href) {
          return;
        }

        if (command.record) {
          rememberCrmRecord(command.record.id);
        }

        onSelect(command.href);
      }}
    >
      <command.icon aria-hidden />
      {command.fund ? (
        <span className="flex min-w-0 flex-col wrap-anywhere">
          <span>{command.title}</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {RESTRICTION_CLASS_LABELS[command.fund.restrictionClass]} ·{" "}
            {fundNetGivingText(command.fund)} {fundPeriod}
          </span>
        </span>
      ) : (
        <span className="min-w-0 wrap-anywhere">
          {command.parent
            ? `${command.parent} › ${command.title}`
            : command.title}
        </span>
      )}
      {command.record?.lifecycleStatus === "archived" && (
        <Badge variant="secondary">Archived</Badge>
      )}
      {command.record && command.record.matchedBy !== "name" && (
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          {matchLabels[command.record.matchedBy]}
        </span>
      )}
    </CommandItem>
  );
}

const matchLabels = { email: "Email", phone: "Phone", recent: "Recent" };

const recordKinds = {
  people: { heading: "People", icon: UserRound },
  churches: { heading: "Churches", icon: Church },
  households: { heading: "Households", icon: House },
  organizations: { heading: "Organizations", icon: Building2 },
  unknown: { heading: "Kind not known", icon: UsersRound },
};

function recordHref(record: CrmSearchRecord) {
  if (record.donorId) {
    return `/crm?${new URLSearchParams({ donor: record.donorId })}`;
  }

  if (record.workerId) {
    return workersHref("all", record.workerId);
  }

  if (!record.canOpenList) {
    return "";
  }

  return `/crm?${new URLSearchParams({
    q: crmSearchPrefix(record.displayName.trim()),
    filter: JSON.stringify({ and: [] }),
  })}`;
}

function recordCommand(record: CrmSearchRecord, kind: CrmSearchGroup["kind"]) {
  return {
    record,
    title: record.displayName,
    href: recordHref(record),
    icon: record.matchedBy === "recent" ? History : recordKinds[kind].icon,
  };
}

function RecordResults({
  query,
  inputRef,
  onSelect,
}: Pick<NavigationResultsProps, "query" | "inputRef" | "onSelect">) {
  const { groups, recent, loading, failed } = useAdminCrmSearch(query);

  if (loading || failed) {
    return (
      <div role="status" className="px-3 py-2 text-sm text-muted-foreground">
        {failed ? "Couldn’t load records. Try again." : "Searching records…"}
      </div>
    );
  }

  const found = new Map(
    groups.flatMap(({ kind, records }) =>
      records.map((record) => [record.id, { kind, record }] as const),
    ),
  );

  const matches = recent.flatMap((id) => {
    const hit = found.get(id);

    return hit?.record.isRecent
      ? [recordCommand({ ...hit.record, matchedBy: "recent" }, hit.kind)]
      : [];
  });

  const option = (command: NavigationCommand) => (
    <NavigationOption
      key={command.record?.id}
      command={command}
      inputRef={inputRef}
      onSelect={onSelect}
    />
  );

  return (
    <>
      <CommandEmpty>No matching pages, funds or records.</CommandEmpty>
      {matches.length > 0 && (
        <CommandGroup heading="Recent records">
          {matches.map(option)}
        </CommandGroup>
      )}
      {[false, true].map((archived) =>
        groups.map(({ kind, records }) => {
          const others = records.filter(
            (record) =>
              !record.isRecent &&
              (record.lifecycleStatus === "archived") === archived,
          );

          const heading = archived
            ? `Archived ${recordKinds[kind].heading.toLowerCase()}`
            : recordKinds[kind].heading;

          return (
            others.length > 0 && (
              <CommandGroup key={kind} heading={heading}>
                {others.map((record) => option(recordCommand(record, kind)))}
              </CommandGroup>
            )
          );
        }),
      )}
    </>
  );
}

function NavigationResults({
  inputRef,
  items,
  query,
  onSelect,
  funds,
  fundPeriod,
  fundNotice,
  records,
}: NavigationResultsProps & FundResults) {
  const pinned = pinnedOrganizationFunds(funds ?? []);
  const pinnedIds = new Set(pinned.map((fund) => fund.id));
  const pages = rankGroup("Pages", items.flatMap(pageCommands), query);

  const pins = rankGroup(
    "Pinned organization funds",
    pinned.map(fundCommand),
    query,
  );

  const groups = query
    ? [
        pages,
        pins,
        rankGroup(
          "Organization funds",
          (funds ?? []).flatMap((fund) =>
            pinnedIds.has(fund.id) ? [] : [fundCommand(fund)],
          ),
          query,
        ),
      ].sort((a, b) => b.score - a.score)
    : [pins, pages];

  const hasFundMatches = groups.some(
    (group) => group !== pages && group.score > 0,
  );

  const options = groups
    .filter(({ score }) => score > 0)
    .map(({ heading, matches }) => (
      <CommandGroup key={heading} heading={heading}>
        {matches.map(({ command }) => (
          <NavigationOption
            key={command.href}
            command={command}
            fundPeriod={fundPeriod}
            inputRef={inputRef}
            onSelect={onSelect}
          />
        ))}
      </CommandGroup>
    ));

  return (
    <>
      {hasFundMatches && fundNotice}
      <CommandList>
        {options}
        {records ? (
          <RecordResults
            query={query}
            inputRef={inputRef}
            onSelect={onSelect}
          />
        ) : (
          <CommandEmpty>No matching pages. Try another page name.</CommandEmpty>
        )}
      </CommandList>
    </>
  );
}

function NavigationResultsWithFunds(props: NavigationResultsProps) {
  const noticeId = useId();

  const { summary, isError, isLoading, onRefresh } =
    useOrganizationFundsSummary(ALL_TIME_PERIOD);

  const { failureView, error, retry, retrying, failedRetries } = useLoadRetry({
    error: isError && summary !== null,
    loading: isLoading,
    onRetry: () => onRefresh({ cancelRefetch: false }),
    landing: () => props.inputRef.current,
  });

  const fundNotice = error ? (
    <div
      ref={failureView}
      className="flex shrink-0 items-center gap-2 border-b px-3 py-2 text-sm"
    >
      <span key={failedRetries} role="alert" id={noticeId}>
        Organization fund amounts may be out of date.
      </span>
      <Button
        variant="outline"
        size="sm"
        aria-describedby={noticeId}
        aria-busy={retrying}
        aria-disabled={retrying}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.stopPropagation();
          }
        }}
        onClick={retry}
      >
        {retrying ? "Retrying…" : "Retry"}
      </Button>
    </div>
  ) : null;

  return (
    <NavigationResults
      {...props}
      funds={summary?.funds}
      fundPeriod={fundPeriodText(summary?.completeness)}
      fundNotice={fundNotice}
    />
  );
}

export function MissionControlNavigationSearch({
  role,
  capabilities,
  granted,
  onNavigate,
}: {
  role: Role;
  capabilities?: readonly string[];
  granted?: readonly NavItem[];
  onNavigate: (href: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const returnFocus = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const items = getNavItemsByRole(role, capabilities, granted);

  const shortcut = useShortcutHint(SEARCH_SHORTCUT);
  const scope = useFixedDocumentScope();

  const canSeeRecords = Boolean(
    scope && capabilities?.includes("admin.crm.manage"),
  );

  const buttonLabel = canSeeRecords
    ? "Search pages and records in Mission Control"
    : "Search pages in Mission Control";

  const searchLabel = canSeeRecords
    ? "Search Mission Control pages and records"
    : "Search Mission Control pages";

  const placeholder = canSeeRecords
    ? "Search pages and records…"
    : "Search pages…";

  const canSeeFunds = capabilities?.includes("admin.reports.view") ?? false;

  const Results =
    open && canSeeFunds ? NavigationResultsWithFunds : NavigationResults;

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
    { description: searchLabel, overlay: inputRef },
  );

  return (
    <>
      <div className="hidden w-60 @xl/mc-header:block">
        <Button
          variant="outline"
          size="sm"
          className="w-full"
          aria-label={buttonLabel}
          aria-keyshortcuts={shortcut.ariaKeyshortcuts}
          onClick={(event) => openSearch(event.currentTarget)}
        >
          <span className="flex flex-1 items-center gap-2 text-muted-foreground">
            <Search aria-hidden className="size-4" />
            {canSeeRecords ? "Search…" : "Search pages…"}
          </span>
          <Kbd aria-hidden>{shortcut.text}</Kbd>
        </Button>
      </div>
      <div className="@xl/mc-header:hidden">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={buttonLabel}
          aria-keyshortcuts={shortcut.ariaKeyshortcuts}
          onClick={(event) => openSearch(event.currentTarget)}
        >
          <Search aria-hidden />
        </Button>
      </div>
      <CommandDialog
        title="Mission Control navigation"
        description={
          canSeeRecords
            ? "Search the pages and records available to your role."
            : "Search the pages available to your role."
        }
        listFit={canSeeRecords && query.trim() ? "dialog" : "default"}
        commandLabel={searchLabel}
        shouldFilter={false}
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
          aria-label={searchLabel}
          placeholder={placeholder}
          value={query}
          onValueChange={setQuery}
        />
        <Results
          records={open && canSeeRecords}
          inputRef={inputRef}
          items={items}
          query={query.trim()}
          onSelect={(href) => {
            setOpen(false);
            onNavigate(href);
          }}
        />
      </CommandDialog>
    </>
  );
}
