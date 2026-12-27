"use client";

import { formatMoney } from "@asym/api/money";
import { formatGiftDay } from "@asym/lib/hooks/use-locale-format";
import { foldForSearch } from "@asym/lib/search-text";
import {
  DataGridPanel,
  DataGridSearch,
  DataGridSortSelect,
  dataGridFeatures,
  dataGridSortValue,
  useTable,
} from "@asym/ui/components/data-grid-panel";
import type {
  DataGridColumnDef,
  DataGridRow,
  PaginationState,
  SortingState,
} from "@asym/ui/components/data-grid-panel";
import { DataGridColumnHeader } from "@asym/ui/components/reui/data-grid/data-grid-column-header";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Item, ItemContent } from "@asym/ui/components/shadcn/item";
import { SearchX } from "lucide-react";
import { useId, useState } from "react";

import { describeCurrencies, FUND_GROUP_LABELS } from "./report-model";
import type { FundRow } from "./report-model";

// One decimal everywhere ("7.0%", "45.7%"), so shares line up.
const SHARE = new Intl.NumberFormat("en-US", {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function lastGiftTimestamp(value: string | null): number {
  if (!value) {
    return Number.NEGATIVE_INFINITY;
  }

  const parsed = DATE_ONLY.test(value)
    ? new Date(`${value}T00:00:00.000Z`).getTime()
    : new Date(value).getTime();

  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

function FundAmount({ fund }: { fund: FundRow }) {
  if (fund.hasUnknownCurrency) {
    return (
      <>
        <span className="sr-only">Currency not recorded, </span>
        <span>Currency unavailable</span>
        <span className="sr-only">, total not shown</span>
      </>
    );
  }

  if (fund.currencies.length > 1 || !fund.currency) {
    return (
      <>
        <span className="sr-only">Gifts in </span>
        <span>{describeCurrencies(fund.currencies)}</span>
        <span className="sr-only">, not added together</span>
      </>
    );
  }

  return fund.amountCents === null ? (
    "—"
  ) : (
    <>{formatMoney(fund.amountCents, fund.currency, "en-US")}</>
  );
}

function FundShare({ fund }: { fund: FundRow }) {
  return fund.share === null ||
    fund.hasUnknownCurrency ||
    fund.currencies.length > 1 ||
    !fund.currency
    ? "—"
    : SHARE.format(fund.share);
}

function FundLabel({ fund }: { fund: FundRow }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="text-sm font-medium whitespace-normal wrap-anywhere">
        {fund.label}
      </span>
      {fund.restrictionClass ? (
        <span className="text-xs text-muted-foreground">
          {fund.restrictionClass}
        </span>
      ) : null}
    </span>
  );
}

function groupTitle(singular: string): string {
  return singular.charAt(0).toUpperCase() + singular.slice(1);
}

/** The first column names the grouping: Fund, Missionary or Donor. */
function labelColumn(singular: string): DataGridColumnDef<FundRow> {
  const title = groupTitle(singular);

  return {
    accessorKey: "label",
    header: ({ column }) => (
      <DataGridColumnHeader column={column} title={title} />
    ),
    cell: ({ row }) => <FundLabel fund={row.original} />,
    size: 260,
    meta: { headerTitle: singular },
  };
}

const VALUE_COLUMNS: DataGridColumnDef<FundRow>[] = [
  {
    id: "amountCents",
    accessorFn: (fund) => fund.amountCents ?? undefined,
    sortUndefined: "last",
    header: ({ column }) => (
      <DataGridColumnHeader column={column} title="Giving" />
    ),
    cell: ({ row }) => (
      <span className="block text-right text-sm tabular-nums">
        <FundAmount fund={row.original} />
      </span>
    ),
    size: 150,
    // Numbers right-aligned here and in every value column below, as in the
    // Contributions grid.
    meta: {
      headerTitle: "Giving",
      headerClassName: "text-right [&>div]:justify-end [&>div]:-me-2",
    },
  },
  {
    accessorKey: "share",
    header: ({ column }) => (
      <DataGridColumnHeader column={column} title="Share" />
    ),
    cell: ({ row }) => (
      <span className="block text-right text-sm tabular-nums text-muted-foreground">
        <FundShare fund={row.original} />
      </span>
    ),
    size: 100,
    meta: {
      headerTitle: "Share",
      headerClassName: "text-right [&>div]:justify-end [&>div]:-me-2",
    },
  },
  {
    accessorKey: "giftCount",
    header: ({ column }) => (
      <DataGridColumnHeader column={column} title="Gifts" />
    ),
    cell: ({ row }) => (
      <span className="block text-right text-sm tabular-nums">
        {row.original.giftCount.toLocaleString("en-US")}
      </span>
    ),
    size: 100,
    meta: {
      headerTitle: "Gifts",
      headerClassName: "text-right [&>div]:justify-end [&>div]:-me-2",
    },
  },
  {
    accessorKey: "donorCount",
    header: ({ column }) => (
      <DataGridColumnHeader column={column} title="Donors" />
    ),
    cell: ({ row }) => (
      <span className="block text-right text-sm tabular-nums">
        {row.original.donorCount.toLocaleString("en-US")}
      </span>
    ),
    size: 100,
    meta: {
      headerTitle: "Donors",
      headerClassName: "text-right [&>div]:justify-end [&>div]:-me-2",
    },
  },
  {
    accessorKey: "lastGiftAt",
    header: ({ column }) => (
      <DataGridColumnHeader column={column} title="Last gift" />
    ),
    sortFn: (rowA, rowB) =>
      lastGiftTimestamp(rowA.original.lastGiftAt) -
      lastGiftTimestamp(rowB.original.lastGiftAt),
    cell: ({ row }) => (
      <span className="text-sm text-muted-foreground">
        {formatGiftDay(row.original.lastGiftAt) ?? "—"}
      </span>
    ),
    size: 140,
    meta: { headerTitle: "Last gift" },
  },
];

function FundMobileRow({ fund }: { fund: FundRow }) {
  return (
    <Item variant="outline" size="sm" render={<div />}>
      <ItemContent className="min-w-0 gap-1">
        <div className="flex min-w-0 items-baseline justify-between gap-3">
          {/* Two lines before clipping: long fund names stay readable. */}
          <span className="line-clamp-2 min-w-0 text-sm font-medium break-words">
            {fund.label}
          </span>
          <span className="shrink-0 text-sm tabular-nums">
            <FundAmount fund={fund} />
          </span>
        </div>
        {fund.restrictionClass ? (
          <p className="text-xs text-muted-foreground">
            {fund.restrictionClass}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          <FundShare fund={fund} /> of giving ·{" "}
          {fund.giftCount.toLocaleString("en-US")} gifts ·{" "}
          {fund.donorCount.toLocaleString("en-US")} donors
        </p>
        {/* As on desktop: when the fund last received a gift. */}
        <p className="text-xs text-muted-foreground">
          Last gift {formatGiftDay(fund.lastGiftAt) ?? "—"}
        </p>
      </ItemContent>
    </Item>
  );
}

/** Phone sort choices; cards have no sortable column headers. */
function fundSortLabels(title: string) {
  return {
    "amountCents:desc": "Giving: largest",
    "amountCents:asc": "Giving: smallest",
    "label:asc": `${title}: A–Z`,
    "label:desc": `${title}: Z–A`,
    ...FUND_VALUE_SORT_LABELS,
  } satisfies Record<string, string>;
}

const FUND_VALUE_SORT_LABELS = {
  "giftCount:desc": "Gifts: most",
  "giftCount:asc": "Gifts: fewest",
  "donorCount:desc": "Donors: most",
  "donorCount:asc": "Donors: fewest",
  "lastGiftAt:desc": "Last gift: newest",
  "lastGiftAt:asc": "Last gift: oldest",
} satisfies Record<string, string>;

/** Header sorts a wide screen can set, labelled if a phone shows them. */
const FUND_EXTRA_SORT_LABELS = {
  "share:desc": "Share: largest",
  "share:asc": "Share: smallest",
} satisfies Record<string, string>;

/** How the funds list reads in each sort, by "columnId:asc|desc". */
const FUND_SORT_ORDER = new Map<string, string>([
  ["amountCents:desc", "largest giving first"],
  ["amountCents:asc", "smallest giving first"],
  ["share:desc", "largest share first"],
  ["share:asc", "smallest share first"],
  ["label:asc", "by name from A to Z"],
  ["label:desc", "by name from Z to A"],
  ["giftCount:desc", "most gifts first"],
  ["giftCount:asc", "fewest gifts first"],
  ["donorCount:desc", "most donors first"],
  ["donorCount:asc", "fewest donors first"],
  ["lastGiftAt:desc", "most recent gift first"],
  ["lastGiftAt:asc", "oldest last gift first"],
]);

/**
 * The line under the Funds heading, in the order the list is sorted now.
 * Unsorted (or a sort it does not know), it claims no order.
 */
export function fundsSortDescription(sorting: SortingState): string {
  const order = sorting[0]
    ? FUND_SORT_ORDER.get(dataGridSortValue(sorting, ""))
    : undefined;

  return order
    ? `Every fund with completed giving, ${order}.`
    : "Every fund with completed giving.";
}

/** Every fund with its exact giving; the charts above show the largest. */
export function FundsGrid({
  funds,
  headingId: headingIdProp,
  group = FUND_GROUP_LABELS,
  rowsShown = null,
}: {
  group?: { singular: string; plural: string; title: string };
  rowsShown?: string | null;
  funds: FundRow[];
  /** A stable id for the heading, so a link can jump to the list. */
  headingId?: string;
}) {
  const generatedHeadingId = useId();
  const headingId = headingIdProp ?? generatedHeadingId;
  const [search, setSearch] = useState("");

  const [sorting, setSorting] = useState<SortingState>([
    { id: "amountCents", desc: true },
  ]);

  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 10,
  });

  const query = foldForSearch(search.trim());

  const rows = funds.filter(
    (fund) => !query || foldForSearch(fund.label).includes(query),
  );

  const table = useTable({
    features: dataGridFeatures,
    data: rows,
    columns: [labelColumn(group.singular), ...VALUE_COLUMNS],
    getRowId: (fund) => fund.id,
    state: { sorting, pagination },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
  });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2
          id={headingId}
          tabIndex={-1}
          className="scroll-mt-20 text-lg font-semibold outline-none"
        >
          {group.title}
        </h2>
        <p className="text-sm text-muted-foreground">
          {rowsShown ??
            fundsSortDescription(sorting)
              .replace("Every fund", `Every ${group.singular}`)
              .replace("completed giving", "net giving")}
        </p>
      </div>
      <DataGridPanel
        // Cards when the columns would not fit, not a sideways scroll.
        view="auto"
        table={table}
        recordCount={rows.length}
        label={group.title}
        labelledBy={headingId}
        // Columns share the panel's width instead of leaving a blank band
        // past Last gift on wide screens.
        tableLayout={{ width: "auto" }}
        pagination={rows.length > 10}
        renderMobileRow={(row: DataGridRow<FundRow>) => (
          <FundMobileRow fund={row.original} />
        )}
        toolbar={
          <>
            <DataGridSearch
              label={`Search ${group.plural}`}
              placeholder={`Search ${group.plural}…`}
              value={search}
              onValueChange={(value) => {
                setSearch(value);
                setPagination((previous) => ({ ...previous, pageIndex: 0 }));
              }}
            />
            <DataGridSortSelect
              whenCards
              label={`Sort ${group.plural}`}
              options={fundSortLabels(groupTitle(group.singular))}
              extraOptions={FUND_EXTRA_SORT_LABELS}
              fallback="amountCents:desc"
              sorting={sorting}
              onSortingChange={(next) => {
                setSorting(next);
                setPagination((previous) => ({ ...previous, pageIndex: 0 }));
              }}
            />
          </>
        }
        empty={
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <SearchX />
              </EmptyMedia>
              <EmptyTitle>No {group.plural} match</EmptyTitle>
              <EmptyDescription>
                {rowsShown
                  ? `Only the ${group.plural} listed here are searched.`
                  : `Try another ${group.singular} name.`}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        }
      />
    </div>
  );
}
