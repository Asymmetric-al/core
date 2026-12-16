"use client";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import type {
  Column,
  ColumnDef,
} from "@asym/ui/components/shadcn/data-table/tanstack";
import { useOwnApiDownload } from "@asym/ui/hooks";
import { format } from "date-fns";
import {
  ArrowDown,
  ArrowUp,
  ChevronsUpDown,
  Clock,
  Download,
} from "lucide-react";
import Link from "next/link";

import { GIFT_TYPE_LABELS, STATUS_VARIANTS } from "./types";
import type { Transaction } from "./types";

import { makeDisplayDate } from "@/lib/dates";
import {
  formatGiftMoney,
  historyGiftStatus,
  originalGiftUnits,
  refundedGiftUnits,
} from "@/lib/gift-status";

function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part.charAt(0))
      .join("")
      .toUpperCase() || "?"
  );
}

const SORT_STATE = {
  asc: { icon: ArrowUp, label: ", sorted ascending" },
  desc: { icon: ArrowDown, label: ", sorted descending" },
} as const;

function SortableHeader({
  column,
  title,
  align = "start",
}: {
  column: Column<Transaction>;
  title: string;
  align?: "start" | "end";
}) {
  const sorted = column.getIsSorted();
  const state = sorted === false ? null : SORT_STATE[sorted];
  const Icon = state?.icon ?? ChevronsUpDown;

  return (
    <Button
      variant="ghost"
      size="xs"
      className={align === "end" ? "-mr-2" : "-ml-2"}
      onClick={column.getToggleSortingHandler()}
    >
      {title}
      {state ? <span className="sr-only">{state.label}</span> : null}
      <Icon aria-hidden data-icon="inline-end" />
    </Button>
  );
}

function receiptLabel(tx: Transaction) {
  const date = format(makeDisplayDate(tx.date), "MMM d, yyyy");

  return `Download receipt for ${tx.recipient}, ${date}, ${formatGiftMoney(originalGiftUnits(tx), tx.currency)}`;
}

/**
 * Only paid gifts have a receipt; a refunded gift's receipt no longer counts.
 * The receipt route is the app's own API, so it is downloaded through the
 * own-API wrapper with the document's scope, not opened as a page (plan 5.2;
 * WP2b, AL-2675).
 */
export function ReceiptLink({ tx }: { tx: Transaction }) {
  const { download, buttonProps } = useOwnApiDownload();
  const storedFile = tx.status === "Paid" ? tx.receiptFile : undefined;

  if (storedFile?.state === "reissuing") {
    return (
      <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
        <Clock aria-hidden className="size-4" />
        Being reissued
      </span>
    );
  }

  if (storedFile?.state === "pending") {
    return (
      <span className="text-sm text-muted-foreground">
        Receipt not ready yet
      </span>
    );
  }

  const receiptUrl = storedFile?.url ?? null;

  if (tx.status !== "Paid" || !receiptUrl) {
    return <span className="sr-only">No receipt</span>;
  }

  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={receiptLabel(tx)}
      {...buttonProps}
      onClick={() => {
        Promise.resolve(download(receiptUrl)).catch(() => undefined);
      }}
    >
      <Download data-icon="inline-start" aria-hidden />
      Receipt
    </Button>
  );
}

export const columns: ColumnDef<Transaction>[] = [
  {
    accessorKey: "date",
    header: ({ column }) => <SortableHeader column={column} title="Date" />,
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-sm text-foreground">
        {format(makeDisplayDate(row.getValue("date")), "MMM d, yyyy")}
      </span>
    ),
    meta: { label: "Date" },
  },
  {
    accessorKey: "recipient",
    header: ({ column }) => <SortableHeader column={column} title="Gift to" />,
    cell: ({ row }) => {
      const tx = row.original;

      return (
        <div className="flex min-w-0 items-center gap-3">
          <Avatar>
            {tx.recipientAvatar ? (
              <AvatarImage src={tx.recipientAvatar} alt="" />
            ) : null}
            <AvatarFallback>{initials(tx.recipient)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p className="text-sm font-medium whitespace-normal text-foreground wrap-anywhere xl:max-w-64">
              {tx.recipient}
            </p>
            {tx.type === "Recurring" ? (
              <Link
                href="/donor-dashboard/pledges"
                className="inline-flex items-center text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                {GIFT_TYPE_LABELS.Recurring}
              </Link>
            ) : (
              <p className="text-sm text-muted-foreground">
                {GIFT_TYPE_LABELS["One-Time"]}
              </p>
            )}
          </div>
        </div>
      );
    },
    meta: { label: "Gift to" },
  },
  {
    accessorKey: "fund",
    header: ({ column }) => <SortableHeader column={column} title="Fund" />,
    cell: ({ row }) => (
      <span className="text-sm text-muted-foreground">
        {row.original.fund ?? "General support"}
      </span>
    ),
    meta: { label: "Fund" },
  },
  {
    accessorKey: "amount",
    header: ({ column }) => (
      <div className="flex justify-end">
        <SortableHeader column={column} title="Amount" align="end" />
      </div>
    ),
    cell: ({ row }) => {
      const { currency } = row.original;
      const refund = refundedGiftUnits(row.original);
      const reversed = row.original.reversedAmountCents ?? 0;

      return (
        <div className="text-right text-sm tabular-nums">
          <p className="font-medium text-foreground">
            {formatGiftMoney(originalGiftUnits(row.original), currency)}
          </p>
          {reversed > 0 && (
            <p className="text-muted-foreground">
              {formatGiftMoney(reversed, currency)} reversed
            </p>
          )}
          {refund > 0 && (
            <p className="text-muted-foreground">
              {formatGiftMoney(refund, currency)} refunded
            </p>
          )}
        </div>
      );
    },
    meta: { label: "Amount" },
  },
  {
    accessorKey: "method",
    header: ({ column }) => <SortableHeader column={column} title="Payment" />,
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-sm text-muted-foreground">
        {row.original.method}
      </span>
    ),
    meta: { label: "Payment" },
  },
  {
    accessorKey: "type",
    header: "Type",
    enableHiding: true,
    filterFn: (row, _id, value: readonly string[]) =>
      Array.isArray(value) && value.includes(row.original.type),
    meta: { label: "Type" },
  },
  {
    accessorKey: "status",
    header: ({ column }) => <SortableHeader column={column} title="Status" />,
    cell: ({ row }) => {
      const status = row.original.status;

      return (
        <Badge variant={STATUS_VARIANTS[status]}>
          {historyGiftStatus(row.original)}
        </Badge>
      );
    },
    filterFn: (row, _id, value: readonly string[]) =>
      Array.isArray(value) && value.includes(row.original.status),
    meta: { label: "Status" },
  },
  {
    id: "receipt",
    header: () => <span className="sr-only">Receipt</span>,
    cell: ({ row }) => (
      <div className="flex justify-end">
        <ReceiptLink tx={row.original} />
      </div>
    ),
    // Keep the receipt in view when the table scrolls sideways.
    meta: { label: "Receipt", sticky: "right" },
  },
];
