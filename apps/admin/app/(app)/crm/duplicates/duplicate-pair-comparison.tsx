"use client";

import { TenantLink } from "@asym/auth/tenant-navigation";
import type {
  DuplicatePairDetail,
  DuplicatePairSideDetail,
} from "@asym/database/types";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Switch } from "@asym/ui/components/shadcn/switch";
import { cn } from "@asym/ui/lib/utils";
import { AlertTriangle, ArrowUpRight, Check, Info } from "lucide-react";
import { useCallback, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { organizationType, partyKind } from "../columns";
import {
  CrmEmptyValue,
  CrmStatusBadge,
  formatCrmDate,
  formatCrmMoneyCents,
} from "../crm-display";
import {
  compareAddresses,
  compareEmails,
  compareNames,
  comparePhoneSets,
  compareSimpleValues,
  compareTotalsByCurrency,
  compareWebsites,
  comparisonStatusLabel,
  isDifferenceStatus,
} from "./compare-values";
import type { FieldComparisonStatus, PhoneEntry } from "./compare-values";
import {
  DuplicateConfidenceBadge,
  formatDuplicateAddressLines,
  formatDuplicateOrigin,
} from "./duplicates-shared";

const UNKNOWN_KIND_NOTICE =
  "Kind not known. This record can't be merged or redirected until a documented fact says what it is.";

const STICKY_SHELL_HEADER_PX = 48;

interface ComparisonFieldRow {
  key: string;
  label: string;
  status: FieldComparisonStatus;
  sharedPhoneCount?: number;
  alwaysShow?: boolean;
  notice?: boolean;
  left: ReactNode;
  right: ReactNode;
}

function renderRelationshipsCell(side: DuplicatePairSideDetail): ReactNode {
  const countLabel = `${side.currentRelationshipsCount}${side.currentRelationshipsMore ? "+" : ""}`;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="font-medium tabular-nums">{countLabel}</span>
      <TenantLink
        href={`/crm/relationships?party=${encodeURIComponent(side.partyId)}`}
        tabIndex={-1}
        className="inline-flex min-h-7 items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        View relationships
        <span className="sr-only"> for {side.displayName}</span>
        <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
      </TenantLink>
    </div>
  );
}

function renderPhoneListCell(entries: readonly PhoneEntry[]): ReactNode {
  if (entries.length === 0) {
    return <CrmEmptyValue />;
  }

  return (
    <ul className="flex flex-col gap-1">
      {entries.map((entry) => (
        <li
          key={`${entry.kind}-${entry.value}`}
          className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
        >
          <span className="text-xs font-medium text-muted-foreground">
            {entry.kind}
          </span>
          <span className="wrap-anywhere tabular-nums">{entry.value}</span>
          {entry.shared ? (
            <span className="inline-flex items-center text-muted-foreground">
              <Check aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="sr-only">also in the other record</span>
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function renderAddressCell(side: DuplicatePairSideDetail): ReactNode {
  const lines = formatDuplicateAddressLines(side.address);

  if (lines.length === 0) {
    return <CrmEmptyValue />;
  }

  return (
    <div className="flex flex-col gap-0.5">
      {lines.map((line) => (
        <span key={line} className="wrap-anywhere">
          {line}
        </span>
      ))}
    </div>
  );
}

function renderGivingTotalsCell(side: DuplicatePairSideDetail): ReactNode {
  const totals = side.giving?.totalsByCurrency ?? [];

  if (totals.length === 0) {
    return <CrmEmptyValue />;
  }

  return (
    <ul className="flex flex-col gap-0.5 tabular-nums">
      {totals.map((entry) => {
        const code = (entry.currency ?? "USD").toUpperCase();

        return (
          <li key={`${code}-${entry.lifetimeCents}`}>
            <span className="text-xs font-medium text-muted-foreground">
              {code}
            </span>{" "}
            <span>
              {formatCrmMoneyCents(entry.lifetimeCents, entry.currency)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function renderFirstGiftCell(side: DuplicatePairSideDetail): ReactNode {
  if (side.giving?.firstGiftOn) {
    return (
      <span className="tabular-nums">
        {formatCrmDate(side.giving.firstGiftOn) ?? <CrmEmptyValue />}
      </span>
    );
  }

  if (side.giving?.giftCountMore) {
    return (
      <span className="text-xs text-muted-foreground">
        Not shown (more than 100 gifts; current reader returns the latest 100)
      </span>
    );
  }

  return <CrmEmptyValue />;
}

function renderTextValue(value: string | null | undefined): ReactNode {
  const trimmed = value?.trim();

  if (!trimmed) {
    return <CrmEmptyValue />;
  }

  return <span className="wrap-anywhere">{trimmed}</span>;
}

function renderDateValue(value: string | null | undefined): ReactNode {
  const formatted = formatCrmDate(value);

  if (!formatted) {
    return <CrmEmptyValue />;
  }

  return <span className="tabular-nums">{formatted}</span>;
}

function buildComparisonRows(pair: DuplicatePairDetail): ComparisonFieldRow[] {
  const { left, right } = pair;
  const phones = comparePhoneSets(left, right);

  const rows: ComparisonFieldRow[] = [
    {
      key: "name",
      label: "Name",
      status: compareNames(left.displayName, right.displayName),
      left: (
        <TenantLink
          href={`/crm?donor=${encodeURIComponent(left.donorId)}`}
          tabIndex={-1}
          className="inline-flex min-h-7 max-w-full items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline focus-visible:rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="wrap-anywhere">{left.displayName}</span>
          <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
        </TenantLink>
      ),
      right: (
        <TenantLink
          href={`/crm?donor=${encodeURIComponent(right.donorId)}`}
          tabIndex={-1}
          className="inline-flex min-h-7 max-w-full items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline focus-visible:rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="wrap-anywhere">{right.displayName}</span>
          <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
        </TenantLink>
      ),
    },
    {
      key: "kind",
      label: "Kind",
      status: compareSimpleValues(left.kind, right.kind),
      left: partyKind(left.kind),
      right: partyKind(right.kind),
    },
  ];

  if (left.kindUnknown || right.kindUnknown) {
    rows.push({
      key: "kind-unknown",
      label: "Kind notice",
      status: left.kindUnknown === right.kindUnknown ? "matches" : "differs",
      alwaysShow: true,
      notice: true,
      left: left.kindUnknown ? (
        <div className="flex items-start gap-2 text-sm text-foreground">
          <AlertTriangle
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-warning"
          />
          <span>{UNKNOWN_KIND_NOTICE}</span>
        </div>
      ) : (
        <CrmEmptyValue />
      ),
      right: right.kindUnknown ? (
        <div className="flex items-start gap-2 text-sm text-foreground">
          <AlertTriangle
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-warning"
          />
          <span>{UNKNOWN_KIND_NOTICE}</span>
        </div>
      ) : (
        <CrmEmptyValue />
      ),
    });
  }

  if (
    left.kind === "org" ||
    right.kind === "org" ||
    left.orgType !== null ||
    right.orgType !== null
  ) {
    rows.push({
      key: "org-type",
      label: "Organization type",
      status: compareSimpleValues(left.orgType, right.orgType),
      left: left.orgType ? organizationType(left.orgType) : <CrmEmptyValue />,
      right: right.orgType ? (
        organizationType(right.orgType)
      ) : (
        <CrmEmptyValue />
      ),
    });
  }

  rows.push(
    {
      key: "lifecycle",
      label: "Lifecycle",
      status: compareSimpleValues(left.lifecycleStatus, right.lifecycleStatus),
      left: <CrmStatusBadge status={left.lifecycleStatus} />,
      right: <CrmStatusBadge status={right.lifecycleStatus} />,
    },
    {
      key: "email",
      label: "Email",
      status: compareEmails(left.email, right.email),
      left: renderTextValue(left.email),
      right: renderTextValue(right.email),
    },
    {
      key: "phones",
      label: "Phone numbers",
      status: phones.status,
      sharedPhoneCount: phones.sharedCount,
      left: renderPhoneListCell(phones.left),
      right: renderPhoneListCell(phones.right),
    },
    {
      key: "address",
      label: "Postal address",
      status: compareAddresses(left.address, right.address),
      left: renderAddressCell(left),
      right: renderAddressCell(right),
    },
    {
      key: "website",
      label: "Website",
      status: compareWebsites(left.website, right.website),
      left: renderTextValue(left.website),
      right: renderTextValue(right.website),
    },
  );

  if (left.household || right.household) {
    rows.push({
      key: "household",
      label: "Household",
      status: compareSimpleValues(
        left.household?.partyId ?? null,
        right.household?.partyId ?? null,
      ),
      left: renderTextValue(left.household?.name),
      right: renderTextValue(right.household?.name),
    });
  }

  rows.push(
    {
      key: "relationships",
      label: "Current relationships",
      status: compareSimpleValues(
        `${left.currentRelationshipsCount}${left.currentRelationshipsMore ? "+" : ""}`,
        `${right.currentRelationshipsCount}${right.currentRelationshipsMore ? "+" : ""}`,
      ),
      left: renderRelationshipsCell(left),
      right: renderRelationshipsCell(right),
    },
    {
      key: "login",
      label: "Portal login",
      status: compareSimpleValues(
        left.hasLogin ? "Yes" : "No",
        right.hasLogin ? "Yes" : "No",
      ),
      left: left.hasLogin ? "Yes" : "No",
      right: right.hasLogin ? "Yes" : "No",
    },
    {
      key: "origin",
      label: "Made by",
      status: compareSimpleValues(left.origin, right.origin),
      left: renderTextValue(formatDuplicateOrigin(left.origin)),
      right: renderTextValue(formatDuplicateOrigin(right.origin)),
    },
    {
      key: "created",
      label: "Created",
      status: compareSimpleValues(
        formatCrmDate(left.createdAt),
        formatCrmDate(right.createdAt),
      ),
      left: renderDateValue(left.createdAt),
      right: renderDateValue(right.createdAt),
    },
    {
      key: "updated",
      label: "Last changed",
      status: compareSimpleValues(
        formatCrmDate(left.updatedAt),
        formatCrmDate(right.updatedAt),
      ),
      left: renderDateValue(left.updatedAt),
      right: renderDateValue(right.updatedAt),
    },
  );

  if (pair.canReadGiving) {
    const leftCount = `${left.giving?.giftCount ?? 0}${left.giving?.giftCountMore ? "+" : ""}`;
    const rightCount = `${right.giving?.giftCount ?? 0}${right.giving?.giftCountMore ? "+" : ""}`;

    rows.push(
      {
        key: "gift-count",
        label: "Number of gifts",
        status: leftCount === rightCount ? "matches" : "differs",
        left: <span className="tabular-nums">{leftCount}</span>,
        right: <span className="tabular-nums">{rightCount}</span>,
      },
      {
        key: "gift-totals",
        label: "Totals by currency",
        status: compareTotalsByCurrency(
          left.giving?.totalsByCurrency ?? [],
          right.giving?.totalsByCurrency ?? [],
        ),
        left: renderGivingTotalsCell(left),
        right: renderGivingTotalsCell(right),
      },
    );

    if (
      (left.giving?.firstGiftOn ?? null) !== null ||
      (right.giving?.firstGiftOn ?? null) !== null
    ) {
      rows.push({
        key: "first-gift",
        label: "First gift",
        status:
          (left.giving?.firstGiftOn ?? null) !==
            (right.giving?.firstGiftOn ?? null) ||
          Boolean(left.giving?.giftCountMore) !==
            Boolean(right.giving?.giftCountMore)
            ? "differs"
            : "matches",
        left: renderFirstGiftCell(left),
        right: renderFirstGiftCell(right),
      });
    }

    rows.push({
      key: "last-gift",
      label: "Last gift",
      status: compareSimpleValues(
        formatCrmDate(left.giving?.lastGiftOn),
        formatCrmDate(right.giving?.lastGiftOn),
      ),
      left: renderDateValue(left.giving?.lastGiftOn),
      right: renderDateValue(right.giving?.lastGiftOn),
    });
  }

  return rows;
}

function ensureVisibleBelowSticky(
  cell: HTMLElement,
  stickyHeader: HTMLElement | null,
) {
  const cellRect = cell.getBoundingClientRect();

  if (cellRect.height <= 0) {
    return;
  }

  const stickyBottom = stickyHeader
    ? Math.max(
        stickyHeader.getBoundingClientRect().bottom,
        STICKY_SHELL_HEADER_PX,
      )
    : STICKY_SHELL_HEADER_PX;

  const topLimit = stickyBottom + 8;

  if (cellRect.top < topLimit) {
    window.scrollBy?.({
      top: cellRect.top - topLimit,
      behavior: "instant",
    });
  } else if (cellRect.bottom > window.innerHeight - 8) {
    window.scrollBy?.({
      top: cellRect.bottom - window.innerHeight + 12,
      behavior: "instant",
    });
  }
}

export interface DuplicatePairComparisonProps {
  pair: DuplicatePairDetail;
  className?: string;
}

export function DuplicatePairComparison({
  pair,
  className,
}: DuplicatePairComparisonProps) {
  const [onlyDifferences, setOnlyDifferences] = useState(true);
  const [activePosition, setActivePosition] = useState({ row: 0, col: 0 });
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stickyHeaderRef = useRef<HTMLDivElement | null>(null);
  const onlyDiffId = useId();

  const allRows = useMemo(() => buildComparisonRows(pair), [pair]);

  const visibleRows = useMemo(
    () =>
      onlyDifferences
        ? allRows.filter(
            (row) => row.alwaysShow || isDifferenceStatus(row.status),
          )
        : allRows,
    [allRows, onlyDifferences],
  );

  const hiddenCount = onlyDifferences ? allRows.length - visibleRows.length : 0;
  const visibleRowCount = visibleRows.length;

  const clampedRow = Math.min(
    activePosition.row,
    Math.max(0, visibleRowCount - 1),
  );

  const focusCell = useCallback((row: number, col: number) => {
    setActivePosition({ row, col });

    const target = containerRef.current?.querySelector<HTMLElement>(
      `[data-compare-cell][data-compare-row="${row}"][data-compare-col="${col}"]`,
    );

    if (target) {
      target.focus({ preventScroll: true });
      ensureVisibleBelowSticky(target, stickyHeaderRef.current);
    }
  }, []);

  const handleCellKeyDown = useCallback(
    (
      event: KeyboardEvent<HTMLDivElement>,
      rowIndex: number,
      colIndex: number,
    ) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }

      switch (event.key) {
        case "ArrowRight": {
          event.preventDefault();
          focusCell(rowIndex, colIndex === 0 ? 1 : 0);
          break;
        }

        case "ArrowLeft": {
          event.preventDefault();
          focusCell(rowIndex, colIndex === 1 ? 0 : 1);
          break;
        }

        case "ArrowDown": {
          event.preventDefault();

          if (rowIndex + 1 < visibleRowCount) {
            focusCell(rowIndex + 1, colIndex);
          }

          break;
        }

        case "ArrowUp": {
          event.preventDefault();

          if (rowIndex > 0) {
            focusCell(rowIndex - 1, colIndex);
          }

          break;
        }

        case "Home": {
          event.preventDefault();
          focusCell(0, colIndex);
          break;
        }

        case "End": {
          event.preventDefault();

          if (visibleRowCount > 0) {
            focusCell(visibleRowCount - 1, colIndex);
          }

          break;
        }

        case "Enter": {
          if (event.target instanceof HTMLAnchorElement) {
            return;
          }

          const link =
            event.currentTarget.querySelector<HTMLAnchorElement>("a[href]");

          if (link) {
            event.preventDefault();
            link.click();
          }

          break;
        }

        default: {
          break;
        }
      }
    },
    [focusCell, visibleRowCount],
  );

  const renderRowBadge = (row: ComparisonFieldRow): ReactNode => {
    if (row.notice) {
      return <Badge variant="warning">Attention</Badge>;
    }

    if (row.status === "differs") {
      return <Badge variant="warning">Differs</Badge>;
    }

    if (row.status === "shared_phone") {
      return (
        <Badge variant="outline">
          {comparisonStatusLabel(row.status, row.sharedPhoneCount)}
        </Badge>
      );
    }

    return (
      <span className="text-xs font-normal text-muted-foreground">
        {comparisonStatusLabel(row.status)}
      </span>
    );
  };

  const renderRow = (row: ComparisonFieldRow, rowIndex: number) => {
    const highlighted = row.status === "differs" || Boolean(row.notice);

    const rowTone = highlighted
      ? "border-l-2 border-l-warning bg-warning/5"
      : "bg-card";

    return (
      <div
        key={row.key}
        role="row"
        className={cn(
          "grid grid-cols-1 border-b last:rounded-b-lg last:border-b-0 md:grid-cols-11 lg:grid-cols-5",
          rowTone,
        )}
      >
        <div
          role="rowheader"
          className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground md:col-span-3 md:flex-col md:items-start md:justify-start md:border-r md:py-3 md:text-sm lg:col-span-1"
        >
          <span className="text-foreground">{row.label}</span>
          {renderRowBadge(row)}
        </div>
        <div
          role="gridcell"
          data-compare-cell=""
          data-compare-row={rowIndex}
          data-compare-col={0}
          tabIndex={
            clampedRow === rowIndex && activePosition.col === 0 ? 0 : -1
          }
          onFocus={(event) => {
            setActivePosition({ row: rowIndex, col: 0 });
            ensureVisibleBelowSticky(
              event.currentTarget,
              stickyHeaderRef.current,
            );
          }}
          onKeyDown={(event) => handleCellKeyDown(event, rowIndex, 0)}
          className="min-w-0 scroll-mt-44 px-4 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:col-span-4 md:border-r md:py-3 lg:col-span-2"
        >
          <span className="mb-0.5 block wrap-anywhere text-xs font-medium text-muted-foreground md:hidden">
            {pair.left.displayName}
          </span>
          <div className="min-w-0 wrap-anywhere">{row.left}</div>
        </div>
        <div
          role="gridcell"
          data-compare-cell=""
          data-compare-row={rowIndex}
          data-compare-col={1}
          tabIndex={
            clampedRow === rowIndex && activePosition.col === 1 ? 0 : -1
          }
          onFocus={(event) => {
            setActivePosition({ row: rowIndex, col: 1 });
            ensureVisibleBelowSticky(
              event.currentTarget,
              stickyHeaderRef.current,
            );
          }}
          onKeyDown={(event) => handleCellKeyDown(event, rowIndex, 1)}
          className="min-w-0 scroll-mt-44 border-t border-border/50 px-4 pt-2 pb-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:col-span-4 md:border-t-0 md:py-3 lg:col-span-2"
        >
          <span className="mb-0.5 block wrap-anywhere text-xs font-medium text-muted-foreground md:hidden">
            {pair.right.displayName}
          </span>
          <div className="min-w-0 wrap-anywhere">{row.right}</div>
        </div>
      </div>
    );
  };

  const foundOn = formatCrmDate(pair.foundAt);

  return (
    <div ref={containerRef} className={cn("flex flex-col gap-4", className)}>
      <div className="flex flex-col gap-3 rounded-lg border bg-card px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <DuplicateConfidenceBadge confidence={pair.confidence} />
            {pair.reasons.map((reason) => (
              <Badge key={reason} variant="outline">
                {reason}
              </Badge>
            ))}
            {foundOn ? (
              <span className="text-xs text-muted-foreground tabular-nums">
                Found {foundOn}
              </span>
            ) : null}
          </div>
          <label
            htmlFor={onlyDiffId}
            className="inline-flex min-h-8 cursor-pointer items-center gap-2 py-1 text-sm font-medium select-none"
          >
            <Switch
              id={onlyDiffId}
              checked={onlyDifferences}
              onCheckedChange={setOnlyDifferences}
            />
            <span>Only differences</span>
          </label>
        </div>
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Info aria-hidden="true" className="size-3.5 shrink-0" />
          <span>This page only compares. Nothing is changed here.</span>
        </p>
      </div>

      <div
        role="grid"
        aria-label="Possible duplicate comparison"
        className="overflow-clip rounded-lg border bg-card"
      >
        <div
          ref={stickyHeaderRef}
          role="rowgroup"
          className="sticky top-12 z-20 rounded-t-lg border-b bg-card"
        >
          <div
            role="row"
            className="grid grid-cols-2 md:grid-cols-11 lg:grid-cols-5"
          >
            <div
              role="columnheader"
              className="sr-only md:not-sr-only md:col-span-3 md:flex md:items-center md:border-r md:px-4 md:py-3 md:text-xs md:font-medium md:uppercase md:tracking-wide md:text-muted-foreground lg:col-span-1"
            >
              Field
            </div>
            <div
              role="columnheader"
              className="min-w-0 border-r px-3 py-2.5 md:col-span-4 md:px-4 md:py-3 lg:col-span-2"
            >
              <TenantLink
                href={`/crm?donor=${encodeURIComponent(pair.left.donorId)}`}
                className="inline-flex min-h-8 max-w-full items-center gap-1 text-sm font-semibold text-foreground underline-offset-4 hover:underline focus-visible:rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="wrap-anywhere">{pair.left.displayName}</span>
                <ArrowUpRight
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              </TenantLink>
              <p className="wrap-anywhere text-xs text-muted-foreground">
                {partyKind(pair.left.kind)}
              </p>
            </div>
            <div
              role="columnheader"
              className="min-w-0 px-3 py-2.5 md:col-span-4 md:px-4 md:py-3 lg:col-span-2"
            >
              <TenantLink
                href={`/crm?donor=${encodeURIComponent(pair.right.donorId)}`}
                className="inline-flex min-h-8 max-w-full items-center gap-1 text-sm font-semibold text-foreground underline-offset-4 hover:underline focus-visible:rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="wrap-anywhere">{pair.right.displayName}</span>
                <ArrowUpRight
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              </TenantLink>
              <p className="wrap-anywhere text-xs text-muted-foreground">
                {partyKind(pair.right.kind)}
              </p>
            </div>
          </div>
        </div>

        <div role="rowgroup">
          {visibleRows.length > 0 ? (
            visibleRows.map((row, index) => renderRow(row, index))
          ) : (
            <div role="row" className="px-4 py-6 text-sm text-muted-foreground">
              <div role="gridcell">
                All fields are the same or not filled in.
              </div>
            </div>
          )}
        </div>
      </div>

      {onlyDifferences && hiddenCount > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
          <p>
            {hiddenCount}{" "}
            {hiddenCount === 1
              ? "field is the same or not filled in."
              : "fields are the same or not filled in."}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setOnlyDifferences(false)}
          >
            Show all fields
          </Button>
        </div>
      ) : null}

      {pair.canReadGiving ? (
        <p className="text-xs text-muted-foreground">
          The date of the first gift isn&apos;t shown yet.
        </p>
      ) : null}
    </div>
  );
}
