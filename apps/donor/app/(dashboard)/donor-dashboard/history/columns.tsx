"use client";

import { PROCESSING_FEE_NAME } from "@asym/api/donate/fee-policy";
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
  Split,
} from "lucide-react";
import Link from "next/link";

import { GIFT_TYPE_LABELS, STATUS_VARIANTS } from "./types";
import type { Transaction } from "./types";
import { NoFund } from "../no-fund";

import { initials } from "@/lib/donor-display";
import { makeDisplayDate } from "@/lib/dates";
import {
  formatGiftMoney,
  historyGiftStatus,
  originalGiftUnits,
  refundedGiftUnits,
  settledGiftCents,
} from "@/lib/gift-status";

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

function hasReturnedAmount(tx: Transaction) {
  return refundedGiftUnits(tx) + (tx.reversedAmountCents ?? 0) > 0;
}

function receiptLabel(tx: Transaction) {
  const date = tx.date
    ? `, ${format(makeDisplayDate(tx.date), "MMM d, yyyy")}`
    : "";

  const documentName = hasReturnedAmount(tx) ? "net receipt" : "receipt";

  return `Download ${documentName} for ${tx.recipient}${date}, ${formatGiftMoney(settledGiftCents(tx), tx.currency)}`;
}

/**
 * Only paid gifts have a receipt; a refunded gift's receipt no longer counts.
 * The receipt route is the app's own API, so it is downloaded through the
 * own-API wrapper with the document's scope, not opened as a page (plan 5.2;
 * WP2b, AL-2675).
 */
export function ReceiptLink({ tx }: { tx: Transaction }) {
  const { download, buttonProps } = useOwnApiDownload();

  if (tx.status === "Received") {
    return (
      <span className="text-sm text-muted-foreground">
        Received · awaiting review
      </span>
    );
  }

  const storedFile = tx.status === "Paid" ? tx.receiptFile : undefined;

  if (storedFile?.state === "reissuing") {
    return (
      <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
        <Clock aria-hidden className="size-4" />
        Receipt being updated
      </span>
    );
  }

  if (storedFile?.state === "pending") {
    return (
      <span className="text-sm text-muted-foreground">Preparing receipt</span>
    );
  }

  if (storedFile?.state === "unavailable") {
    return (
      <span className="text-sm text-muted-foreground">
        Receipt unavailable · contact the organization
      </span>
    );
  }

  if (storedFile?.state === "not_due") {
    return (
      <span className="text-sm text-muted-foreground">No receipt due</span>
    );
  }

  const receiptUrl = storedFile?.url ?? null;

  if (tx.status !== "Paid" || !receiptUrl) {
    if (
      tx.status === "Refunded" ||
      tx.status === "Reversed" ||
      tx.status === "Voided"
    ) {
      return (
        <span className="text-sm text-muted-foreground">No receipt due</span>
      );
    }

    return <span className="sr-only">No receipt due</span>;
  }

  const label = hasReturnedAmount(tx) ? "Net receipt" : "Receipt";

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
      {label}
    </Button>
  );
}

function GiftPurposes({ tx }: { tx: Transaction }) {
  if (!tx.purposes) {
    return null;
  }

  const feeCoverCents = tx.feeCoverCents ?? 0;

  const lines =
    feeCoverCents > 0
      ? [
          ...tx.purposes,
          { name: PROCESSING_FEE_NAME, amountCents: feeCoverCents },
        ]
      : tx.purposes;

  return (
    <ul
      aria-label={
        tx.purposes.length === 1
          ? `Gift to ${tx.recipient}`
          : "What this gift was for"
      }
      className="my-1 grid gap-1 text-sm text-foreground xl:max-w-64"
    >
      {lines.map(({ name, amountCents }, index) => (
        <li
          key={`${index}-${name}`}
          className="flex justify-between gap-3 whitespace-normal"
        >
          <span className="min-w-0 wrap-anywhere">{name}</span>
          {amountCents === null ? null : (
            <span className="tabular-nums">
              {formatGiftMoney(amountCents, tx.currency)}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export const columns: ColumnDef<Transaction>[] = [
  {
    accessorKey: "date",
    header: ({ column }) => <SortableHeader column={column} title="Date" />,
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-sm text-foreground">
        {row.original.dateKind === "started" ? "Started " : null}
        {row.original.date
          ? format(makeDisplayDate(row.original.date), "MMM d, yyyy")
          : "No date"}
      </span>
    ),
    meta: { label: "Date" },
  },
  {
    accessorKey: "recipient",
    header: ({ column }) => <SortableHeader column={column} title="Gift to" />,
    cell: ({ row }) => {
      const tx = row.original;

      const recipientListed =
        tx.purposes?.length === 1 && tx.purposes[0]?.name === tx.recipient;

      return (
        <div className="flex min-w-0 items-center gap-3">
          <Avatar>
            {tx.recipientAvatar ? (
              <AvatarImage src={tx.recipientAvatar} alt="" />
            ) : null}
            <AvatarFallback>
              {tx.purposes && tx.purposes.length > 1 ? (
                <Split aria-hidden className="size-4" />
              ) : (
                initials(tx.recipient)
              )}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            {recipientListed ? null : (
              <p className="text-sm font-medium whitespace-normal text-foreground wrap-anywhere xl:max-w-64">
                {tx.recipient}
              </p>
            )}
            <GiftPurposes tx={tx} />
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
            {tx.isAnonymous ? (
              <Badge variant="outline" className="mt-1">
                Given anonymously
              </Badge>
            ) : null}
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
        {row.original.fund ?? <NoFund />}
      </span>
    ),
    sortFn: "alphanumeric",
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
      const hasReturn = refund > 0 || reversed > 0;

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
          {hasReturn && (
            <p className="font-medium text-foreground">
              {formatGiftMoney(settledGiftCents(row.original), currency)} net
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
