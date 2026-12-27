"use client";

import { isSupportedCurrency, minorUnitExponent } from "@asym/api/money";
import {
  useDonorHistoryTransactions,
  useDonorPortalSnapshot,
} from "@asym/database/hooks";
import { calendarStart, useCalendarNow } from "@asym/lib/hooks";
import { OFFLINE_GIFTS_NOT_SHOWN } from "@asym/lib/payments/payment-status-language";
import { foldForSearch } from "@asym/lib/search-text";
import { useWithinViewTransitionRouteLayer } from "@asym/lib/view-transitions";
import { DataGridSortSelect } from "@asym/ui/components/data-grid-panel";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import {
  DataTableResponsive,
  DEFAULT_PAGE_SIZES,
} from "@asym/ui/components/shadcn/data-table";
import { flexRender } from "@asym/ui/components/shadcn/data-table/tanstack";
import type {
  Row,
  SortingState,
} from "@asym/ui/components/shadcn/data-table/tanstack";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@asym/ui/components/shadcn/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useLoadRetry, useOwnApiDownload } from "@asym/ui/hooks";
import { cn } from "@asym/ui/lib/utils";
import { ChevronDown, Download, Search } from "lucide-react";
import dynamic from "next/dynamic";
import React, { useMemo, useReducer, useRef, useState } from "react";

import { columns, ReceiptLink } from "./columns";
import {
  HistoryFilterBar,
  HistoryHeader,
  HistorySkeleton,
  HistorySummaryFrame,
  historyLayoutClassName,
} from "./history-skeleton";
import { mergeHistoryYearOptions } from "./history-year-options";
import { MonthlyGivingTable } from "./monthly-giving-table";
import { GIFT_TYPE_LABELS } from "./types";
import type { Transaction } from "./types";

import type { MonthlyGivingPoint } from "./monthly-giving-chart";

import { makeDisplayDate } from "@/lib/dates";
import {
  formatGiftMoney,
  giftCurrencyTotals,
  isSettledGift,
  originalGiftUnits,
  settledGiftCents,
} from "@/lib/gift-status";

// Recharts loads only when the summary chart is on screen.
const MonthlyGivingChart = dynamic(() => import("./monthly-giving-chart"), {
  ssr: false,
  loading: () => <Skeleton className="size-full" />,
});

const LARGEST_PAGE = Math.max(...DEFAULT_PAGE_SIZES);

type HistoryFiltersState = {
  searchTerm: string;
  yearFilter: string;
  typeFilter: string;
  statusFilter: string;
};

type HistoryFiltersAction =
  | { type: "set_search_term"; value: string }
  | { type: "set_year_filter"; value: string }
  | { type: "set_type_filter"; value: string }
  | { type: "set_status_filter"; value: string }
  | { type: "clear_filters" };

function createDefaultHistoryFilters(currentYear: string): HistoryFiltersState {
  return {
    searchTerm: "",
    yearFilter: currentYear,
    typeFilter: "All",
    statusFilter: "All",
  };
}

function historyFiltersReducer(
  state: HistoryFiltersState,
  action: HistoryFiltersAction,
): HistoryFiltersState {
  switch (action.type) {
    case "set_search_term": {
      return { ...state, searchTerm: action.value };
    }

    case "set_year_filter": {
      return { ...state, yearFilter: action.value };
    }

    case "set_type_filter": {
      return { ...state, typeFilter: action.value };
    }

    case "set_status_filter": {
      return { ...state, statusFilter: action.value };
    }

    case "clear_filters": {
      return {
        ...state,
        searchTerm: "",
        typeFilter: "All",
        statusFilter: "All",
      };
    }

    default: {
      return state;
    }
  }
}

type FilterOption = {
  value: string;
  label: string;
  short?: string;
};

const TYPE_OPTIONS: FilterOption[] = [
  { value: "All", label: "All types" },
  { value: "Recurring", label: GIFT_TYPE_LABELS.Recurring, short: "Monthly" },
  { value: "One-Time", label: GIFT_TYPE_LABELS["One-Time"], short: "One-time" },
];

const STATUS_OPTIONS: FilterOption[] = [
  { value: "All", label: "All statuses" },
  { value: "Paid", label: "Paid" },
  {
    value: "Received",
    label: "Received, awaiting review",
    short: "Received",
  },
  { value: "Processing", label: "Processing" },
  { value: "Failed", label: "Failed" },
  { value: "Refunded", label: "Refunded" },
  { value: "Voided", label: "Voided" },
  { value: "Reversed", label: "Reversed" },
];

export function unsettledNote(
  transactions: { status: string }[],
): string | null {
  const count = (status: string) =>
    transactions.filter((t) => t.status === status).length;

  const entries: readonly [string, number][] = [
    ["received, awaiting review", count("Received")],
    ["processing", count("Processing")],
    ["failed", count("Failed")],
    ["refunded", count("Refunded")],
    ["voided", count("Voided")],
    ["reversed", count("Reversed")],
  ];

  const parts: string[] = [];

  for (const [label, n] of entries) {
    if (n > 0) {
      parts.push(`${n} ${label}`);
    }
  }

  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Paid giving for every month of `year`, zero-filled so one or two gifts read
 * as months rather than a block. Months use the same local calendar as the
 * year filter, so an evening gift on 31 December stays in December instead of
 * landing in the next year's January.
 */
export function monthlyGivingSeries(
  transactions: Pick<
    Transaction,
    | "date"
    | "amount"
    | "amountCents"
    | "refundedAmount"
    | "refundedAmountCents"
    | "reversedAmountCents"
    | "status"
  >[],
  year: string,
  currency = "USD",
): MonthlyGivingPoint[] {
  const totalsCents = Array.from({ length: 12 }, () => 0);

  for (const transaction of transactions) {
    if (!isSettledGift(transaction.status)) {
      continue;
    }

    const date = makeDisplayDate(transaction.date);

    if (Number.isNaN(date.getTime())) {
      continue;
    }

    if (date.getFullYear().toString() !== year) {
      continue;
    }

    const month = date.getMonth();
    totalsCents[month] =
      (totalsCents[month] ?? 0) + settledGiftCents(transaction);
  }

  return totalsCents.map((cents, monthIndex) => ({
    month: new Date(Number(year), monthIndex, 1).toLocaleString("en-US", {
      month: "short",
    }),
    amount: cents / 10 ** minorUnitExponent(currency),
  }));
}

/** "to Jordan Hale", "to Jordan Hale and Field Team 1", "… and 2 others". */
function recipientsPhrase(names: string[]) {
  if (names.length === 0) {
    return "";
  }

  if (names.length === 1) {
    return ` to ${names[0]}`;
  }

  if (names.length === 2) {
    return ` to ${names[0]} and ${names[1]}`;
  }

  return ` to ${names[0]} and ${names.length - 1} others`;
}

/** The year in one sentence: how many gifts, and to whom. */
export function yearSummary(
  transactions: Transaction[],
  year: string,
  currentYear: string,
): string {
  const paid = transactions.filter((t) => settledGiftCents(t) > 0);
  const isCurrent = year === currentYear;

  if (paid.length === 0) {
    if (transactions.length > 0) {
      return `No paid gifts in ${year}.`;
    }

    return isCurrent
      ? `You haven’t made a gift in ${year} yet.`
      : `You didn’t make any gifts in ${year}.`;
  }

  const gifts = `${paid.length} ${paid.length === 1 ? "gift" : "gifts"}`;
  // Most-supported first, so the sentence names who matters most.
  const byRecipient = new Map<string, number>();

  for (const t of paid) {
    const originalCents = originalGiftUnits(t);
    const settledCents = settledGiftCents(t);

    for (const { name, amountCents, keptCents } of t.purposes ?? [
      {
        name: t.recipient,
        amountCents: originalCents,
        keptCents: settledCents,
      },
    ]) {
      byRecipient.set(
        name,
        (byRecipient.get(name) ?? 0) +
          (keptCents ?? ((amountCents ?? 0) * settledCents) / originalCents),
      );
    }
  }

  const names = [...byRecipient.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);

  // The total is shown just above, so this says how many and to whom.
  return isCurrent
    ? `${gifts}${recipientsPhrase(names)} so far this year.`
    : `${gifts}${recipientsPhrase(names)} in ${year}.`;
}

function FilterMenu({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: FilterOption[];
  onChange: (value: string) => void;
}) {
  const selected = options.find((option) => option.value === value);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          // The visible text switches to the chosen value; the name keeps
          // saying which filter this is.
          <Button
            variant="outline"
            className="w-full"
            aria-label={`${label}: ${selected?.label ?? value}`}
          >
            <span className="min-w-0 flex-1 truncate text-left">
              {value === "All" ? label : (selected?.short ?? selected?.label)}
            </span>
            <ChevronDown data-icon="inline-end" aria-hidden />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{label}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
            {options.map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function YearSelect({
  value,
  onChange,
  years,
}: {
  value: string;
  onChange: (value: string) => void;
  years: string[];
}) {
  return (
    <Select
      items={years.map((year) => ({ value: year, label: year }))}
      value={value}
      onValueChange={(next) => {
        if (next !== null) {
          onChange(next);
        }
      }}
    >
      <SelectTrigger aria-label="Year" className="w-full">
        <SelectValue placeholder="Year" />
      </SelectTrigger>
      <SelectContent>
        {years.map((year) => (
          <SelectItem key={year} value={year}>
            {year}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function YearSummaryCard({
  year,
  currentYear,
  currentMonth,
  transactions,
  complete,
  exportAvailable,
}: {
  year: string;
  currentYear: string;
  currentMonth: number;
  transactions?: Transaction[];
  complete: boolean;
  exportAvailable: boolean;
}) {
  const [chosenCurrency, setChosenCurrency] = useState("USD");
  // The statement is an own-API download with the document's scope (WP2b).
  const { download, buttonProps: statementButtonProps } = useOwnApiDownload();

  if (!transactions) {
    return <HistorySummaryFrame year={year} />;
  }

  const totals = giftCurrencyTotals(transactions);

  const chartCurrencies = totals
    .filter(
      (entry) => isSupportedCurrency(entry.currency) && entry.paidUnits > 0,
    )
    .map((entry) => entry.currency);

  const currency = chartCurrencies.includes(chosenCurrency)
    ? chosenCurrency
    : (chartCurrencies[0] ?? "USD");

  const chartTransactions = transactions.filter(
    (gift) => (gift.currency?.toUpperCase() || "USD") === currency,
  );

  const showChart = complete && chartCurrencies.length > 0;
  const note = unsettledNote(transactions);

  const series = showChart
    ? monthlyGivingSeries(chartTransactions, year, currency)
    : [];

  const chartName = `Paid gifts by month in ${year}${totals.length > 1 ? ` (${currency})` : ""}`;

  let summaryDetail: React.ReactNode = null;

  if (!complete) {
    summaryDetail = (
      <p className="text-muted-foreground">
        Older gifts may be missing from the records shown for {year}.
      </p>
    );
  } else if (totals.length <= 1) {
    summaryDetail = (
      <p className="text-foreground">
        {yearSummary(transactions, year, currentYear)}
      </p>
    );
  }

  return (
    <HistorySummaryFrame
      year={year}
      label={complete ? `Paid in ${year}` : `Paid in the ${year} gifts shown`}
      amount={(totals.length
        ? totals
        : [{ currency: "USD", paidUnits: 0 }]
      ).map(({ currency: code, paidUnits }) => (
        <p key={code} className="break-words">
          {formatGiftMoney(paidUnits, code)}
          {totals.length > 1 && (
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {code}
            </span>
          )}
        </p>
      ))}
      details={
        <>
          {summaryDetail}
          {note ? (
            <p className="text-muted-foreground">Not counted: {note}.</p>
          ) : null}
        </>
      }
      action={
        exportAvailable ? (
          <Button
            variant="outline"
            {...statementButtonProps}
            onClick={() => {
              Promise.resolve(download(`/api/donor/statements/${year}`)).catch(
                () => undefined,
              );
            }}
          >
            <Download data-icon="inline-start" aria-hidden />
            Download {year} giving activity
          </Button>
        ) : null
      }
      chartHeader={
        showChart && chartCurrencies.length > 1 ? (
          <Select
            items={chartCurrencies.map((code) => ({
              value: code,
              label: code,
            }))}
            value={currency}
            onValueChange={(code) => {
              if (code) {
                setChosenCurrency(code);
              }
            }}
          >
            <SelectTrigger aria-label="Chart currency">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {chartCurrencies.map((code) => (
                <SelectItem key={code} value={code}>
                  {code}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null
      }
      chart={
        showChart ? (
          /* The picture is for sighted readers; the table below gives
             screen readers the same months and exact amounts. */
          <div aria-hidden="true" className="size-full">
            <MonthlyGivingChart
              data={series}
              currency={currency}
              currentMonth={year === currentYear ? currentMonth : 11}
            />
          </div>
        ) : (
          <div className="flex size-full items-center justify-center rounded-lg bg-muted text-sm text-muted-foreground">
            Nothing to chart for {year}.
          </div>
        )
      }
      chartFooter={
        showChart ? (
          <MonthlyGivingTable
            caption={chartName}
            year={year}
            data={series}
            currency={currency}
          />
        ) : null
      }
    />
  );
}

function renderHistoryTransactionCard(row: Row<Transaction>) {
  const renderCell = (columnId: string) => {
    const cell = row.getAllCells().find((item) => item.column.id === columnId);

    return cell
      ? flexRender(cell.column.columnDef.cell, cell.getContext())
      : null;
  };

  return (
    <Card role="article" aria-label={`Gift to ${row.original.recipient}`}>
      <CardContent className="grid grid-cols-1 gap-4 md:grid-cols-5 md:items-center">
        <div className="min-w-0 md:col-span-4">{renderCell("recipient")}</div>
        <dl className="grid grid-cols-2 gap-4 wrap-anywhere md:col-span-full md:row-start-2 md:grid-cols-5">
          <div className="flex flex-col gap-1">
            <dt className="text-sm text-muted-foreground">Date</dt>
            <dd>{renderCell("date")}</dd>
          </div>
          <div className="flex flex-col gap-1 text-right md:order-last">
            <dt className="text-sm text-muted-foreground">Amount</dt>
            <dd>{renderCell("amount")}</dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-sm text-muted-foreground">Fund</dt>
            <dd>{renderCell("fund")}</dd>
          </div>
          <div className="flex flex-col gap-1 text-right md:text-left">
            <dt className="text-sm text-muted-foreground">Status</dt>
            <dd>{renderCell("status")}</dd>
          </div>
          <div className="col-span-2 flex flex-col gap-1 md:col-span-1">
            <dt className="text-sm text-muted-foreground">Payment</dt>
            <dd className="wrap-anywhere text-sm text-muted-foreground">
              {row.original.method}
            </dd>
          </div>
        </dl>
        {row.original.status !== "Processing" &&
        row.original.status !== "Failed" ? (
          <div className="border-t border-border pt-3 md:col-start-5 md:row-start-1 md:justify-self-end md:border-0 md:pt-0">
            <ReceiptLink tx={row.original} />
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

const GIFT_SORT_OPTIONS = {
  "date:desc": "Newest first",
  "date:asc": "Oldest first",
  "amount:desc": "Highest amount",
  "amount:asc": "Lowest amount",
  "recipient:asc": "Recipient A–Z",
  "recipient:desc": "Recipient Z–A",
  "fund:asc": "Fund A–Z",
  "fund:desc": "Fund Z–A",
  "method:asc": "Payment A–Z",
  "method:desc": "Payment Z–A",
  "status:asc": "Status A–Z",
  "status:desc": "Status Z–A",
};

export function HistoryTransactionsCard({
  filteredTransactions,
  sorting,
  onSortingChange,
  isLoading,
  filtersActive = true,
  year,
  filterSummary,
  complete = true,
}: {
  filteredTransactions: Transaction[];
  sorting?: SortingState;
  onSortingChange?: (sorting: SortingState) => void;
  isLoading?: boolean;
  /** Search, type or status narrows the list (the year alone doesn't). */
  filtersActive?: boolean;
  year?: string;
  /** The type and status choices, such as "Monthly gift, Paid". */
  filterSummary?: string;
  complete?: boolean;
}) {
  const count = filteredTransactions.length;

  let emptyYear: string;

  if (!complete) {
    emptyYear = `No ${year} gifts among the records shown`;
  } else if (year) {
    emptyYear = `No gifts in ${year} yet`;
  } else {
    emptyYear = "No gifts yet";
  }

  const matchText =
    count === 0
      ? "No gifts match"
      : `${count} ${count === 1 ? "gift matches" : "gifts match"}`;

  // One live region, present from the first paint, speaks for the list: the
  // count while filters narrow it, or why it is empty. The year and filter
  // names change its text when a new choice leaves the same count, so that
  // count is said again; search text is left out, so typing stays quiet.
  let announcement = "";

  if (!isLoading) {
    if (filtersActive) {
      const yearSuffix = year ? ` in ${year}` : "";
      const completenessSuffix = complete ? "" : " among the records shown";
      const summarySuffix = filterSummary ? `: ${filterSummary}` : "";

      announcement = `${matchText}${yearSuffix}${completenessSuffix}${summarySuffix}`;
    } else if (count === 0) {
      announcement = emptyYear;
    }
  }

  return (
    <>
      <p role="status" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
      <DataTableResponsive
        label="Giving history"
        columns={columns}
        data={filteredTransactions}
        state={sorting ? { sorting } : undefined}
        onSortingChange={onSortingChange}
        isLoading={isLoading}
        mobileCardConfig={{ renderCard: renderHistoryTransactionCard }}
        // "Monthly gift" / "One-time gift" already sits under each name, so
        // the Type column starts hidden; the Type filter still works.
        initialState={{ columnVisibility: { type: false } }}
        config={{
          mobileBreakpoint: 1280,
          enableRowSelection: false,
          enableColumnVisibility: true,
          enablePagination: true,
          enableFilters: false,
          enableSorting: true,
          virtualization: {
            enabled: true,
            estimateSize: 72,
            overscan: LARGEST_PAGE,
            containerHeight: 640,
          },
        }}
        emptyState={
          <div className="flex flex-col items-center justify-center py-12 text-center">
            {filtersActive ? (
              <>
                <p className="font-medium text-foreground">No gifts match</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Try another search, or clear the filters.
                </p>
              </>
            ) : (
              <>
                <p className="font-medium text-foreground">{emptyYear}</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {complete
                    ? "Gifts you make will appear here with their receipts."
                    : "This list includes your most recent gifts."}
                </p>
              </>
            )}
          </div>
        }
      />
    </>
  );
}

type HistoryData = {
  data: Transaction[] | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: ReturnType<
    typeof useDonorHistoryTransactions
  >["collection"]["utils"]["refetch"];
};

export function DonorHistoryView({
  monthKey,
  transactionsQuery,
}: {
  monthKey: string;
  transactionsQuery: HistoryData;
}) {
  // Route VT owns the entrance when active; only animate on plain mounts.
  const withinRouteVt = useWithinViewTransitionRouteLayer();
  const thisMonth = useMemo(() => calendarStart(monthKey), [monthKey]);
  const currentYear = String(thisMonth.getFullYear());
  const [sorting, setSorting] = useState<SortingState>([]);

  const [filters, dispatchFilters] = useReducer(
    historyFiltersReducer,
    currentYear,
    createDefaultHistoryFilters,
  );

  const portalQuery = useDonorPortalSnapshot();
  // The collection keeps its error status until a refetch succeeds. However
  // the gifts recover, focus on the error view moves to the heading.
  const pageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const { failureView, ...historyRetry } = useLoadRetry({
    error: transactionsQuery.isError,
    loading: transactionsQuery.isLoading,
    onRetry: () => transactionsQuery.refetch(),
    landing: () => pageRef.current?.querySelector("h1"),
  });

  const { searchTerm, statusFilter, typeFilter, yearFilter } = filters;

  const filtersActive =
    searchTerm.trim() !== "" || typeFilter !== "All" || statusFilter !== "All";

  const transactions = useMemo(
    () => transactionsQuery.data ?? [],
    [transactionsQuery.data],
  );

  const donorName = portalQuery.data?.profile?.displayName?.trim() || null;
  const oldestLoaded = transactions.find((gift) => gift.olderGiftsOmitted);

  const complete =
    !oldestLoaded ||
    Number(oldestLoaded.olderGiftsCutDay?.slice(0, 4)) < Number(yearFilter);

  const statementYears = portalQuery.data?.summary?.statementYears;

  const years = useMemo(() => {
    const loadedYears: number[] = [];

    for (const gift of transactions) {
      loadedYears.push(makeDisplayDate(gift.date).getFullYear());

      if (gift.statementYear !== undefined && gift.statementYear !== null) {
        loadedYears.push(gift.statementYear);
      }
    }

    return mergeHistoryYearOptions({
      now: thisMonth,
      loadedYears,
      statementYears,
    });
  }, [thisMonth, transactions, statementYears]);

  const exportAvailable =
    !complete ||
    transactions.some(
      (gift) =>
        gift.statementYear === Number(yearFilter) ||
        (gift.statementYear === undefined &&
          isSettledGift(gift.status) &&
          makeDisplayDate(gift.date).getFullYear() === Number(yearFilter)),
    );

  // The summary describes the selected year, so it ignores the table's
  // search, type and status filters.
  const yearTransactions = useMemo(
    () =>
      transactions.filter(
        (t) => makeDisplayDate(t.date).getFullYear().toString() === yearFilter,
      ),
    [transactions, yearFilter],
  );

  const filteredTransactions = useMemo(() => {
    const search = searchTerm.trim();
    const nameSearch = foldForSearch(search);

    return [...yearTransactions, ...transactions.filter((t) => !t.date)]
      .filter((t) => {
        const matchesSearch =
          search.length === 0 ||
          foldForSearch(t.recipient).includes(nameSearch) ||
          (t.fund ? foldForSearch(t.fund).includes(nameSearch) : false) ||
          (t.purposes?.some((purpose) =>
            foldForSearch(purpose.name).includes(nameSearch),
          ) ??
            false) ||
          t.id.toLowerCase().includes(search.toLowerCase());

        const matchesType = typeFilter === "All" || t.type === typeFilter;

        const matchesStatus =
          statusFilter === "All" || t.status === statusFilter;

        return matchesSearch && matchesType && matchesStatus;
      })
      .sort(
        (a, b) =>
          Number(!a.date) - Number(!b.date) ||
          makeDisplayDate(b.date).getTime() - makeDisplayDate(a.date).getTime(),
      );
  }, [searchTerm, transactions, yearTransactions, typeFilter, statusFilter]);

  return (
    <div
      ref={pageRef}
      data-testid={
        transactionsQuery.isError
          ? "giving-history-unlinked"
          : "giving-history-live"
      }
      className={cn(
        historyLayoutClassName,
        !withinRouteVt && "animate-in fade-in duration-300",
      )}
    >
      <HistoryHeader
        description={
          oldestLoaded
            ? "Your most recent gifts, with available receipts and yearly activity downloads."
            : undefined
        }
      >
        <YearSelect
          value={yearFilter}
          years={years}
          onChange={(value) =>
            dispatchFilters({ type: "set_year_filter", value })
          }
        />
      </HistoryHeader>

      {transactionsQuery.isError ? (
        <Card ref={failureView}>
          <CardContent className="flex flex-col items-start gap-3">
            <p
              key={historyRetry.failedRetries}
              role="alert"
              className="text-sm text-foreground"
            >
              We couldn’t load your giving history.
            </p>
            <div className="min-w-28">
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                disabled={historyRetry.retrying}
                focusableWhenDisabled
                onClick={historyRetry.retry}
              >
                {historyRetry.retrying ? "Trying again…" : "Try again"}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <YearSummaryCard
            year={yearFilter}
            complete={complete}
            exportAvailable={exportAvailable}
            currentYear={currentYear}
            currentMonth={thisMonth.getMonth()}
            transactions={
              transactionsQuery.isLoading ? undefined : yearTransactions
            }
          />

          <HistoryFilterBar
            sort={
              <DataGridSortSelect
                label="Sort gifts"
                options={GIFT_SORT_OPTIONS}
                fallback="date:desc"
                sorting={sorting}
                onSortingChange={setSorting}
              />
            }
            search={
              <InputGroup>
                <InputGroupAddon>
                  <Search aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  ref={searchRef}
                  placeholder="Name, fund or gift ID"
                  aria-label="Search giving history"
                  value={searchTerm}
                  onChange={(event) =>
                    dispatchFilters({
                      type: "set_search_term",
                      value: event.target.value,
                    })
                  }
                />
              </InputGroup>
            }
            type={
              <FilterMenu
                label="Type"
                value={typeFilter}
                options={TYPE_OPTIONS}
                onChange={(value) =>
                  dispatchFilters({ type: "set_type_filter", value })
                }
              />
            }
            status={
              <FilterMenu
                label="Status"
                value={statusFilter}
                options={STATUS_OPTIONS}
                onChange={(value) =>
                  dispatchFilters({ type: "set_status_filter", value })
                }
              />
            }
            clear={
              filtersActive ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    dispatchFilters({ type: "clear_filters" });
                    searchRef.current?.focus();
                  }}
                >
                  Clear filters
                </Button>
              ) : null
            }
          />

          {!transactionsQuery.isLoading && (
            <div className="text-sm text-muted-foreground">
              {donorName && <p>Giving activity for {donorName}.</p>}
              <p>{OFFLINE_GIFTS_NOT_SHOWN}</p>
              {filtersActive && (
                <p>
                  Search and filters change only the list below. The{" "}
                  {yearFilter} summary stays the same.
                </p>
              )}
            </div>
          )}
          <HistoryTransactionsCard
            complete={complete}
            filteredTransactions={filteredTransactions}
            sorting={sorting}
            onSortingChange={setSorting}
            isLoading={transactionsQuery.isLoading}
            filtersActive={filtersActive}
            year={yearFilter}
            filterSummary={[
              TYPE_OPTIONS.find((option) => option.value === typeFilter),
              STATUS_OPTIONS.find((option) => option.value === statusFilter),
            ]
              .flatMap((option) =>
                option && option.value !== "All" ? [option.label] : [],
              )
              .join(", ")}
          />
        </>
      )}
    </div>
  );
}

function LoadedHistory({ monthKey }: { monthKey: string }) {
  const transactions = useDonorHistoryTransactions();

  return (
    <DonorHistoryView
      monthKey={monthKey}
      transactionsQuery={{
        data: transactions.data,
        isLoading: transactions.isLoading,
        isError: transactions.isError,
        refetch: () => transactions.collection.utils.refetch(),
      }}
    />
  );
}

export default function DonorHistoryPage() {
  const monthKey = useCalendarNow("month");

  return monthKey === null ? (
    <HistorySkeleton />
  ) : (
    <LoadedHistory monthKey={monthKey} />
  );
}
