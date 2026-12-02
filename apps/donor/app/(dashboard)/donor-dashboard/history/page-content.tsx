"use client";

import { isSupportedCurrency, minorUnitExponent } from "@asym/api/money";
import { useDonorHistoryTransactions } from "@asym/database/hooks";
import { useWithinViewTransitionRouteLayer } from "@asym/lib/view-transitions";
import { PageHeader } from "@asym/ui/components/page-header";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table";
import {
  flexRender,
  type Row,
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
import { getHistoryYearOptions } from "./history-year-options";
import { MonthlyGivingTable } from "./monthly-giving-table";
import { GIFT_TYPE_LABELS, type Transaction } from "./types";

import type { MonthlyGivingPoint } from "./monthly-giving-chart";

import { makeDisplayDate } from "@/lib/dates";
import {
  formatGiftMoney,
  giftCurrencyTotals,
  isSettledGift,
  settledGiftCents,
} from "@/lib/gift-status";

// Recharts loads only when the summary chart is on screen.
const MonthlyGivingChart = dynamic(() => import("./monthly-giving-chart"), {
  ssr: false,
  loading: () => <Skeleton className="size-full" />,
});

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

function createDefaultHistoryFilters(): HistoryFiltersState {
  return {
    searchTerm: "",
    yearFilter: getHistoryYearOptions()[0]!,
    typeFilter: "All",
    statusFilter: "All",
  };
}

function historyFiltersReducer(
  state: HistoryFiltersState,
  action: HistoryFiltersAction,
): HistoryFiltersState {
  switch (action.type) {
    case "set_search_term":
      return { ...state, searchTerm: action.value };
    case "set_year_filter":
      return { ...state, yearFilter: action.value };
    case "set_type_filter":
      return { ...state, typeFilter: action.value };
    case "set_status_filter":
      return { ...state, statusFilter: action.value };
    case "clear_filters":
      return {
        ...state,
        searchTerm: "",
        typeFilter: "All",
        statusFilter: "All",
      };
    default:
      return state;
  }
}

const TYPE_OPTIONS = [
  { value: "All", label: "All types" },
  { value: "Recurring", label: GIFT_TYPE_LABELS.Recurring },
  { value: "One-Time", label: GIFT_TYPE_LABELS["One-Time"] },
];

const STATUS_OPTIONS = [
  { value: "All", label: "All statuses" },
  { value: "Paid", label: "Paid" },
  { value: "Received", label: "Received, not yet receipted" },
  { value: "Processing", label: "Processing" },
  { value: "Failed", label: "Failed" },
  { value: "Refunded", label: "Refunded" },
];

export function receiptPendingNote(
  transactions: { status: string }[],
): string | null {
  const received = transactions.filter((t) => t.status === "Received").length;
  return received > 0 ? `${received} received, not yet receipted` : null;
}

/**
 * "1 processing · 1 failed" for gifts that are in the year but not in the
 * paid total or receipts; null when every gift was paid.
 */
export function unsettledNote(
  transactions: { status: string }[],
): string | null {
  const count = (status: string) =>
    transactions.filter((t) => t.status === status).length;
  const parts = [
    ["processing", count("Processing")],
    ["failed", count("Failed")],
    ["refunded", count("Refunded")],
  ]
    .filter(([, n]) => Number(n) > 0)
    .map(([label, n]) => `${n} ${label}`);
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
    | "status"
  >[],
  year: string,
  currency = "USD",
): MonthlyGivingPoint[] {
  const totalsCents = Array.from({ length: 12 }, () => 0);
  for (const transaction of transactions) {
    if (!isSettledGift(transaction.status)) continue;
    const date = makeDisplayDate(transaction.date);
    if (Number.isNaN(date.getTime())) continue;
    if (date.getFullYear().toString() !== year) continue;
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
  if (names.length === 0) return "";
  if (names.length === 1) return ` to ${names[0]}`;
  if (names.length === 2) return ` to ${names[0]} and ${names[1]}`;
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
    if (transactions.length > 0) return `No paid gifts in ${year}.`;
    return isCurrent
      ? `You haven’t made a gift in ${year} yet.`
      : `You didn’t make any gifts in ${year}.`;
  }
  const gifts = `${paid.length} ${paid.length === 1 ? "gift" : "gifts"}`;
  // Most-supported first, so the sentence names who matters most.
  const byRecipient = new Map<string, number>();
  for (const t of paid) {
    byRecipient.set(
      t.recipient,
      (byRecipient.get(t.recipient) ?? 0) + settledGiftCents(t),
    );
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
  options: { value: string; label: string }[];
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
            aria-label={`${label}: ${selected?.label ?? value}`}
          >
            {value === "All" ? label : selected?.label}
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
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger aria-label="Year">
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
  transactions,
  complete,
  exportAvailable,
}: {
  year: string;
  currentYear: string;
  transactions: Transaction[];
  complete: boolean;
  exportAvailable: boolean;
}) {
  const [chosenCurrency, setChosenCurrency] = useState("USD");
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
  const pending = receiptPendingNote(transactions);
  const series = showChart
    ? monthlyGivingSeries(chartTransactions, year, currency)
    : [];
  const chartName = `Paid gifts by month in ${year}${totals.length > 1 ? ` (${currency})` : ""}`;
  // The statement is an own-API download with the document's scope (WP2b).
  const { download, buttonProps: statementButtonProps } = useOwnApiDownload();

  return (
    <Card>
      {/* Tighter on phones, so the gift list starts within the first screen. */}
      <CardContent
        className={cn(
          "grid gap-4 sm:gap-6",
          showChart && "lg:grid-cols-5 lg:items-center",
        )}
      >
        <div
          className={cn(
            "flex flex-col gap-2 sm:gap-3",
            showChart && "lg:col-span-2",
          )}
        >
          <p className="text-sm text-muted-foreground">
            {complete ? `Paid in ${year}` : `Paid in the ${year} gifts shown`}
          </p>
          {(totals.length ? totals : [{ currency: "USD", paidUnits: 0 }]).map(
            ({ currency: code, paidUnits }) => (
              <p
                key={code}
                className="break-words text-3xl font-semibold tracking-tight tabular-nums text-foreground sm:text-4xl"
              >
                {formatGiftMoney(paidUnits, code)}
                {totals.length > 1 && (
                  <span className="ml-2 text-sm font-normal text-muted-foreground">
                    {code}
                  </span>
                )}
              </p>
            ),
          )}
          {!complete ? (
            <p className="text-sm text-muted-foreground">
              Older gifts may be missing from the records shown for {year}.
            </p>
          ) : totals.length <= 1 ? (
            <p className="text-sm text-foreground">
              {yearSummary(transactions, year, currentYear)}
            </p>
          ) : null}
          {pending ? (
            <p className="text-sm text-muted-foreground">Counted: {pending}.</p>
          ) : null}
          {note ? (
            <p className="text-sm text-muted-foreground">
              Not counted: {note}.
            </p>
          ) : null}
          {exportAvailable ? (
            <Button
              variant="outline"
              className="self-start"
              {...statementButtonProps}
              onClick={() => void download(`/api/donor/statements/${year}`)}
            >
              <Download data-icon="inline-start" aria-hidden />
              Download {year} giving activity
            </Button>
          ) : null}
        </div>
        {showChart ? (
          <div className="min-w-0 space-y-2 lg:col-span-3">
            {chartCurrencies.length > 1 && (
              <Select
                items={chartCurrencies.map((code) => ({
                  value: code,
                  label: code,
                }))}
                value={currency}
                onValueChange={(code) => {
                  if (code) setChosenCurrency(code);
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
            )}
            <div className="h-28 sm:h-40">
              {/* The picture is for sighted readers; the table below gives
                  screen readers the same months and exact amounts. */}
              <div aria-hidden="true" className="size-full">
                <MonthlyGivingChart
                  data={series}
                  currency={currency}
                  currentMonth={
                    year === currentYear ? new Date().getMonth() : 11
                  }
                />
              </div>
            </div>
            <MonthlyGivingTable
              caption={chartName}
              year={year}
              data={series}
              currency={currency}
            />
          </div>
        ) : (
          <p className="sr-only">Nothing to chart for {year}.</p>
        )}
      </CardContent>
    </Card>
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
      <CardContent className="flex flex-col gap-4">
        {renderCell("recipient")}
        <dl className="grid grid-cols-2 gap-4">
          <div className="flex flex-col gap-1">
            <dt className="text-sm text-muted-foreground">Date</dt>
            <dd>{renderCell("date")}</dd>
          </div>
          <div className="flex flex-col gap-1 text-right">
            <dt className="text-sm text-muted-foreground">Amount</dt>
            <dd>{renderCell("amount")}</dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-sm text-muted-foreground">Fund</dt>
            <dd>{renderCell("fund")}</dd>
          </div>
          <div className="flex flex-col gap-1 text-right">
            <dt className="text-sm text-muted-foreground">Status</dt>
            <dd>{renderCell("status")}</dd>
          </div>
        </dl>
        {row.original.status === "Paid" ? (
          <div className="border-t border-border pt-3">
            <ReceiptLink tx={row.original} />
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function HistoryTransactionsCard({
  filteredTransactions,
  isLoading,
  filtersActive = true,
  year,
  filterSummary,
  complete = true,
}: {
  filteredTransactions: Transaction[];
  isLoading?: boolean;
  /** Search, type or status narrows the list (the year alone doesn't). */
  filtersActive?: boolean;
  year?: string;
  /** The type and status choices, such as "Monthly gift, Paid". */
  filterSummary?: string;
  complete?: boolean;
}) {
  const count = filteredTransactions.length;
  const emptyYear = complete
    ? year
      ? `No gifts in ${year} yet`
      : "No gifts yet"
    : `No ${year} gifts among the records shown`;
  const matchText =
    count === 0
      ? "No gifts match"
      : `${count} ${count === 1 ? "gift matches" : "gifts match"}`;
  // One live region, present from the first paint, speaks for the list: the
  // count while filters narrow it, or why it is empty. The year and filter
  // names change its text when a new choice leaves the same count, so that
  // count is said again; search text is left out, so typing stays quiet.
  const announcement = isLoading
    ? ""
    : filtersActive
      ? `${matchText}${year ? ` in ${year}` : ""}${complete ? "" : " among the records shown"}${
          filterSummary ? `: ${filterSummary}` : ""
        }`
      : count === 0
        ? emptyYear
        : "";
  return (
    <>
      <p role="status" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
      <DataTableResponsive
        label="Giving history"
        columns={columns}
        data={filteredTransactions}
        isLoading={isLoading}
        mobileCardConfig={{ renderCard: renderHistoryTransactionCard }}
        // "Monthly gift" / "One-time gift" already sits under each name, so
        // the Type column starts hidden; the Type filter still works.
        initialState={{ columnVisibility: { type: false } }}
        config={{
          enableRowSelection: false,
          enableColumnVisibility: true,
          enablePagination: true,
          enableFilters: false,
          enableSorting: true,
          virtualization: {
            enabled: true,
            estimateSize: 72,
            overscan: 8,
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

export default function DonorHistoryPage() {
  // Route VT owns the entrance when active; only animate on plain mounts.
  const withinRouteVt = useWithinViewTransitionRouteLayer();
  const [filters, dispatchFilters] = useReducer(
    historyFiltersReducer,
    undefined,
    createDefaultHistoryFilters,
  );
  const transactionsQuery = useDonorHistoryTransactions();
  // The collection keeps its error status until a refetch succeeds. However
  // the gifts recover, focus on the error view moves to the heading.
  const pageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { failureView, ...historyRetry } = useLoadRetry({
    error: transactionsQuery.isError,
    loading: transactionsQuery.isLoading,
    onRetry: () => transactionsQuery.collection.utils.refetch(),
    landing: () => pageRef.current?.querySelector("h1"),
  });
  const { searchTerm, statusFilter, typeFilter, yearFilter } = filters;
  const filtersActive =
    searchTerm.trim() !== "" || typeFilter !== "All" || statusFilter !== "All";
  const currentYear = getHistoryYearOptions()[0]!;
  const transactions = useMemo(
    () => transactionsQuery.data ?? [],
    [transactionsQuery.data],
  );
  const oldestLoaded = transactions.find((gift) => gift.olderGiftsOmitted);
  const complete =
    !oldestLoaded ||
    makeDisplayDate(oldestLoaded.date).getFullYear() < Number(yearFilter);
  const years = useMemo(() => {
    const options = new Set(getHistoryYearOptions());
    for (const gift of transactions) {
      const year = makeDisplayDate(gift.date).getFullYear();
      if (Number.isFinite(year)) options.add(String(year));
      if (gift.statementYear != null) options.add(String(gift.statementYear));
    }
    return [...options].sort((a, b) => Number(b) - Number(a));
  }, [transactions]);
  const exportAvailable =
    !complete ||
    transactions.some(
      (gift) =>
        isSettledGift(gift.status) &&
        (gift.statementYear === Number(yearFilter) ||
          (gift.statementYear === undefined &&
            gift.receiptUrl &&
            makeDisplayDate(gift.date).getFullYear() === Number(yearFilter))),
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
    const normalizedSearch = searchTerm.trim().toLowerCase();
    return yearTransactions
      .filter((t) => {
        const matchesSearch =
          normalizedSearch.length === 0 ||
          t.recipient.toLowerCase().includes(normalizedSearch) ||
          (t.fund?.toLowerCase().includes(normalizedSearch) ?? false) ||
          t.id.toLowerCase().includes(normalizedSearch);
        const matchesType = typeFilter === "All" || t.type === typeFilter;
        const matchesStatus =
          statusFilter === "All" || t.status === statusFilter;
        return matchesSearch && matchesType && matchesStatus;
      })
      .sort(
        (a, b) =>
          makeDisplayDate(b.date).getTime() - makeDisplayDate(a.date).getTime(),
      );
  }, [searchTerm, yearTransactions, typeFilter, statusFilter]);

  return (
    <div
      ref={pageRef}
      data-testid={
        transactionsQuery.isError
          ? "giving-history-unlinked"
          : "giving-history-live"
      }
      className={cn(
        "mx-auto flex w-full max-w-6xl flex-col gap-4 pb-20 sm:gap-6",
        !withinRouteVt && "animate-in fade-in duration-300",
      )}
    >
      <PageHeader
        title="Giving history"
        description={
          oldestLoaded
            ? "Your most recent gifts, with available receipts and yearly activity downloads."
            : "Your gifts, receipts and yearly activity downloads."
        }
      >
        <YearSelect
          value={yearFilter}
          years={years}
          onChange={(value) =>
            dispatchFilters({ type: "set_year_filter", value })
          }
        />
      </PageHeader>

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
            <Button
              variant="outline"
              size="sm"
              disabled={historyRetry.retrying}
              focusableWhenDisabled
              onClick={historyRetry.retry}
            >
              {historyRetry.retrying ? "Trying again…" : "Try again"}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          {transactionsQuery.isLoading ? (
            <Skeleton className="h-56 w-full rounded-xl" />
          ) : (
            <YearSummaryCard
              year={yearFilter}
              complete={complete}
              exportAvailable={exportAvailable}
              currentYear={currentYear}
              transactions={yearTransactions}
            />
          )}

          <div className="flex flex-col gap-3 sm:flex-row">
            <div className="flex-1">
              <InputGroup>
                <InputGroupAddon>
                  <Search aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  ref={searchRef}
                  placeholder="Search by name, fund or gift ID"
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
            </div>
            <div className="flex flex-wrap gap-2">
              <FilterMenu
                label="Type"
                value={typeFilter}
                options={TYPE_OPTIONS}
                onChange={(value) =>
                  dispatchFilters({ type: "set_type_filter", value })
                }
              />
              <FilterMenu
                label="Status"
                value={statusFilter}
                options={STATUS_OPTIONS}
                onChange={(value) =>
                  dispatchFilters({ type: "set_status_filter", value })
                }
              />
              {filtersActive && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    dispatchFilters({ type: "clear_filters" });
                    searchRef.current?.focus();
                  }}
                >
                  Clear filters
                </Button>
              )}
            </div>
          </div>

          <HistoryTransactionsCard
            complete={complete}
            filteredTransactions={filteredTransactions}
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
