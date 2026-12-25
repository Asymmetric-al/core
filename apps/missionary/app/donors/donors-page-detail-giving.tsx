"use client";

import {
  PARTNER_GIFT_LIMIT,
  PartnerGift,
} from "@asym/api/missionary-portal/partner-gift";
import type { PartnerGiftRow } from "@asym/api/missionary-portal/partner-gift";
import { ownApiFetch } from "@asym/database/own-api";
import { formatGiftDay } from "@asym/lib/hooks/use-locale-format";
import { OFFLINE_GIFTS_NOT_SHOWN } from "@asym/lib/payments/payment-status-language";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import {
  DataTableColumnHeader,
  DataTableResponsive,
} from "@asym/ui/components/shadcn/data-table";
import type { ColumnDef } from "@asym/ui/components/shadcn/data-table";
import { flexRender } from "@asym/ui/components/shadcn/data-table/tanstack";
import type { Row } from "@asym/ui/components/shadcn/data-table/tanstack";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { formatCurrency } from "./donors-model";
import { emptyGivingTitle } from "./donors-page-model";

import type { Donor } from "./donor-types";

const giftsAnswer = z.object({ gifts: z.array(PartnerGift) });

const COLUMN_LABELS = new Map([
  ["gift_date", "Date"],
  ["is_recurring", "Type"],
  ["amount_cents", "Amount"],
]);

function giftTypeLabel(gift: PartnerGiftRow) {
  return gift.is_recurring ? "Recurring gift" : "One-time gift";
}

const columns: ColumnDef<PartnerGiftRow>[] = [
  {
    accessorKey: "gift_date",
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Date" />
    ),
    cell: ({ row }) => formatGiftDay(row.original.gift_date),
  },
  {
    accessorKey: "is_recurring",
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Type" />
    ),
    cell: ({ row }) => giftTypeLabel(row.original),
  },
  {
    accessorKey: "amount_cents",
    header: ({ column }) => (
      <div className="text-right">
        <DataTableColumnHeader
          className="justify-end"
          column={column}
          title="Amount"
        />
      </div>
    ),
    cell: ({ row }) => (
      <div className="text-right font-semibold text-foreground">
        {formatCurrency(row.original.amount_cents, row.original.currency)}
      </div>
    ),
  },
];

async function loadPartnerGifts(donorId: string) {
  const response = await ownApiFetch(
    `/api/missionary/donors/${encodeURIComponent(donorId)}/gifts`,
  );

  if (!response.ok) {
    throw new Error("Could not load gifts.");
  }

  const answer = giftsAnswer.safeParse(await response.json());

  if (!answer.success) {
    throw new Error("Could not read gifts.");
  }

  return answer.data.gifts;
}

function GiftCard({ row }: { row: Row<PartnerGiftRow> }) {
  return (
    <article aria-label={giftTypeLabel(row.original)}>
      <Card>
        <CardContent>
          <dl className="flex flex-col gap-3">
            {row.getAllCells().map((cell) => (
              <div key={cell.id} className="grid grid-cols-3 gap-3">
                <dt className="text-sm text-muted-foreground">
                  {COLUMN_LABELS.get(cell.column.id)}
                </dt>
                <dd className="col-span-2 min-w-0 text-sm whitespace-normal wrap-break-word">
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
    </article>
  );
}

function NoGifts({ donor }: { donor: Donor }) {
  return (
    <Empty className="py-12">
      <EmptyHeader>
        <EmptyTitle>{emptyGivingTitle(donor)}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}

function PartnerGifts({ donor }: { donor: Donor }) {
  const gifts = useQuery({
    queryKey: ["missionary", "partner-gifts", donor.id],
    queryFn: () => loadPartnerGifts(donor.id),
  });

  if (gifts.isPending) {
    return <Skeleton className="h-32 w-full" />;
  }

  if (gifts.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {gifts.error.message}
          <Button
            type="button"
            variant="outline"
            disabled={gifts.isFetching}
            onClick={() => {
              gifts.refetch().catch(() => undefined);
            }}
          >
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">
        Amounts are after refunds and corrections.{" "}
        {gifts.data.length === PARTNER_GIFT_LIMIT
          ? `This list shows the newest ${PARTNER_GIFT_LIMIT} gifts. `
          : null}
        {OFFLINE_GIFTS_NOT_SHOWN}
      </p>
      <DataTableResponsive
        label="Giving history"
        columns={columns}
        data={gifts.data}
        mobileCardConfig={{ renderCard: (row) => <GiftCard row={row} /> }}
        config={{
          mobileBreakpoint: 1280,
          enableRowSelection: false,
          enableColumnVisibility: false,
          enablePagination: true,
          enableFilters: false,
          enableSorting: true,
        }}
        emptyState={<NoGifts donor={donor} />}
      />
    </>
  );
}

export function DonorsPageDetailGiving({ donor }: { donor: Donor }) {
  return donor.is_anonymous ? (
    <NoGifts donor={donor} />
  ) : (
    <PartnerGifts donor={donor} />
  );
}
