"use client";

import type { PayoutTransaction } from "@asym/api/admin/accounting/payouts-answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useId, useRef } from "react";

import { Moment } from "../moment";
import { ReadingFailed } from "../reading-failed";
import { PayoutAmount } from "./payout-amount";
import {
  NOT_A_FUND,
  REASONS,
  amountInWords,
  classInWords,
  counted,
} from "./payout-words";
import { ShowMore } from "./show-more";
import type { usePayout } from "./use-payouts";

const LINK = "underline underline-offset-4";

function whereItGoes({ parts, currency }: PayoutTransaction) {
  return parts
    .map(({ name, amountMinor }) =>
      parts.length === 1
        ? (name ?? NOT_A_FUND)
        : `${name ?? NOT_A_FUND} ${amountInWords(amountMinor, currency)}`,
    )
    .join(", ");
}

function TransactionItem({ transaction }: { transaction: PayoutTransaction }) {
  const { amountMinor, contributionId, createdAt, currency, feeMinor, reason } =
    transaction;

  const kind = classInWords(transaction.class);
  const funds = whereItGoes(transaction);

  return (
    <li className="flex flex-col gap-1 py-3 text-sm">
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1">
        <span className="min-w-0 flex-1 basis-40 font-medium">
          {kind}
          {transaction.class === null
            ? ` (${transaction.type}, ${transaction.reportingCategory})`
            : null}
        </span>
        <span className="font-medium tabular-nums">
          <PayoutAmount minor={amountMinor} currency={currency} />
        </span>
      </div>
      {funds ? <p className="wrap-anywhere">{funds}</p> : null}
      {reason ? (
        <p>
          {REASONS[reason].title}. {REASONS[reason].says}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
        <Moment at={createdAt} />
        {feeMinor === 0 ? null : (
          <span className="tabular-nums">
            Fee {amountInWords(feeMinor, currency)}
          </span>
        )}
        {contributionId ? (
          <Link href={`/contributions/${contributionId}`} className={LINK}>
            Open the gift{" "}
            <span className="sr-only">
              of this {kind.toLowerCase()},{" "}
              {amountInWords(Math.abs(amountMinor), currency)}
            </span>
          </Link>
        ) : null}
      </div>
    </li>
  );
}

export function PayoutTransactions({
  transactions,
  total,
  reading,
}: {
  transactions: readonly PayoutTransaction[];
  total: number;
  reading: Pick<
    ReturnType<typeof usePayout>,
    "changed" | "more" | "moreFailed" | "loadingMore" | "loadMore" | "retry"
  >;
}) {
  const headingId = useId();
  const countRef = useRef<HTMLParagraphElement>(null);
  const { changed, more, moreFailed, loadingMore, loadMore, retry } = reading;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="font-semibold tracking-tight">
        Transactions
      </h3>
      <p
        ref={countRef}
        tabIndex={-1}
        role="status"
        className="text-sm text-muted-foreground outline-none"
      >
        {more || changed
          ? `${transactions.length.toLocaleString("en-US")} of ${counted(total, "transaction")}, the newest first.`
          : `${counted(total, "transaction")}, the newest first.`}
      </p>
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border"
      >
        {transactions.map((transaction) => (
          <TransactionItem
            key={transaction.transactionId}
            transaction={transaction}
          />
        ))}
      </ul>
      {changed ? (
        <ReadingFailed
          title="This payout was read again while you looked at it"
          old
          onRetry={retry}
        />
      ) : null}
      {moreFailed ? (
        <ReadingFailed
          title="More transactions couldn’t load"
          old
          onRetry={loadMore}
        />
      ) : null}
      {more && !moreFailed ? (
        <ShowMore
          label="Show more transactions"
          loading={loadingMore}
          onMore={loadMore}
          countRef={countRef}
        />
      ) : null}
    </section>
  );
}
