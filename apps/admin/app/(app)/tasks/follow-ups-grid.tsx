"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import {
  DataGridPanel,
  DataGridRowPrimary,
  DataGridSearch,
  DataGridSortSelect,
  DataGridToolbarSpacer,
  dataGridFeatures,
  useTable,
} from "@asym/ui/components/data-grid-panel";
import type {
  DataGridColumnDef,
  SortingState,
} from "@asym/ui/components/data-grid-panel";
import { DataGridColumnHeader } from "@asym/ui/components/reui/data-grid/data-grid-column-header";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from "@asym/ui/components/shadcn/empty";
import {
  Item,
  ItemContent,
  ItemTitle,
  ItemDescription,
} from "@asym/ui/components/shadcn/item";
import { useMemo, useState } from "react";

import type { MissionControlNeedsAttentionItem } from "@asym/database/hooks";

import { CloseFollowUpDialog } from "./close-follow-up-dialog";

import {
  attentionUrgency,
  followUpLink,
  FOLLOW_UP_NOT_LINKED,
  monthlyFollowUpOutcomes,
} from "@/features/mission-control/needs-attention/attention-vocabulary";

const URGENCY_ORDER = { critical: 0, high: 1, normal: 2 };

const SORT_OPTIONS = {
  "urgency:asc": "Most urgent first",
  "urgency:desc": "Least urgent first",
  "firstSeenAt:asc": "Oldest flagged first",
  "firstSeenAt:desc": "Newest flagged first",
  "summary:asc": "Follow-up A–Z",
  "summary:desc": "Follow-up Z–A",
};

function Urgency({ item }: { item: MissionControlNeedsAttentionItem }) {
  const urgency = attentionUrgency(item.urgency);

  return <Badge variant={urgency.variant}>{urgency.label}</Badge>;
}

function FirstFlagged({ item }: { item: MissionControlNeedsAttentionItem }) {
  const { formatDate } = useLocaleFormat();

  return (
    <time dateTime={item.firstSeenAt}>
      {formatDate(item.firstSeenAt, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })}
    </time>
  );
}

type CloseFollowUp = (item: MissionControlNeedsAttentionItem) => void;

function FollowUpLink({ item }: { item: MissionControlNeedsAttentionItem }) {
  const link = followUpLink(item);

  return link ? (
    <DataGridRowPrimary
      render={<Link href={link.href} />}
      className="text-sm underline underline-offset-4"
    >
      {link.label}
    </DataGridRowPrimary>
  ) : (
    <span className="text-sm text-muted-foreground">
      {FOLLOW_UP_NOT_LINKED}
    </span>
  );
}

function FollowUpAction({
  item,
  onClose,
}: {
  item: MissionControlNeedsAttentionItem;
  onClose: CloseFollowUp;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <FollowUpLink item={item} />
      {monthlyFollowUpOutcomes(item).length > 0 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Close follow-up: ${item.issueLabel}`}
          onClick={() => onClose(item)}
        >
          Close follow-up
        </Button>
      ) : null}
    </div>
  );
}

const columnsFor = (
  onClose: CloseFollowUp,
): DataGridColumnDef<MissionControlNeedsAttentionItem>[] => [
  {
    id: "summary",
    accessorKey: "summary",
    header: ({ column }) => (
      <DataGridColumnHeader column={column} title="Follow-up" />
    ),
    cell: ({ row }) => (
      <div className="flex flex-col gap-1">
        <span className="font-medium">{row.original.summary}</span>
        <span className="text-xs text-muted-foreground">
          {row.original.issueLabel}
        </span>
      </div>
    ),
    sortFn: "text",
    size: 340,
    meta: { headerTitle: "Follow-up" },
  },
  {
    id: "urgency",
    accessorFn: (item) => URGENCY_ORDER[item.urgency],
    header: ({ column }) => (
      <DataGridColumnHeader column={column} title="Urgency" />
    ),
    cell: ({ row }) => <Urgency item={row.original} />,
    size: 125,
    meta: { headerTitle: "Urgency" },
  },
  {
    id: "firstSeenAt",
    accessorKey: "firstSeenAt",
    header: ({ column }) => (
      <DataGridColumnHeader column={column} title="First flagged" />
    ),
    cell: ({ row }) => <FirstFlagged item={row.original} />,
    size: 150,
    meta: { headerTitle: "First flagged" },
  },
  {
    id: "action",
    header: "Next step",
    cell: ({ row }) => <FollowUpAction item={row.original} onClose={onClose} />,
    enableSorting: false,
    size: 300,
    meta: { headerTitle: "Next step" },
  },
];

export function FollowUpsGrid({
  items,
}: {
  items: MissionControlNeedsAttentionItem[];
}) {
  const [search, setSearch] = useState("");

  const [closing, setClosing] =
    useState<MissionControlNeedsAttentionItem | null>(null);

  const columns = useMemo(() => columnsFor(setClosing), []);

  const [sorting, setSorting] = useState<SortingState>([
    { id: "urgency", desc: false },
    { id: "firstSeenAt", desc: false },
  ]);

  const term = search.trim().toLocaleLowerCase();

  const filtered = items.filter((item) =>
    `${item.summary} ${item.issueLabel}`.toLocaleLowerCase().includes(term),
  );

  const table = useTable({
    features: dataGridFeatures,
    data: filtered,
    columns,
    getRowId: (item) => item.id,
    manualPagination: true,
    state: { sorting },
    onSortingChange: setSorting,
  });

  return (
    <>
      <DataGridPanel
        table={table}
        recordCount={filtered.length}
        label="Listed follow-ups"
        tableLayout={{ width: "auto" }}
        renderMobileRow={(row) => (
          <Item variant="outline" role="presentation">
            <ItemContent>
              <div className="flex items-start justify-between gap-3">
                <ItemTitle>{row.original.summary}</ItemTitle>
                <Urgency item={row.original} />
              </div>
              <ItemDescription>
                {row.original.issueLabel} · First flagged{" "}
                <FirstFlagged item={row.original} />
              </ItemDescription>
              <FollowUpAction item={row.original} onClose={setClosing} />
            </ItemContent>
          </Item>
        )}
        toolbar={
          <>
            <DataGridSearch
              label="Search listed follow-ups"
              placeholder="Search follow-ups…"
              value={search}
              onValueChange={setSearch}
            />
            <DataGridToolbarSpacer />
            <span className="text-sm text-muted-foreground">
              {filtered.length === items.length
                ? `${items.length} listed`
                : `${filtered.length} of ${items.length} listed`}
            </span>
            <DataGridSortSelect
              label="Sort follow-ups"
              options={SORT_OPTIONS}
              fallback="urgency:asc"
              sorting={sorting}
              onSortingChange={setSorting}
              whenCards
            />
          </>
        }
        empty={
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                {items.length === 0
                  ? "Nothing needs follow-up"
                  : "No follow-ups match"}
              </EmptyTitle>
              <EmptyDescription>
                {items.length === 0
                  ? "Failed receipt resends, payment reviews, monthly gift follow-ups and payment account problems appear here."
                  : "Try a different search. Only the loaded follow-ups are searched."}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        }
      />
      {closing ? (
        <CloseFollowUpDialog item={closing} onClose={() => setClosing(null)} />
      ) : null}
    </>
  );
}
