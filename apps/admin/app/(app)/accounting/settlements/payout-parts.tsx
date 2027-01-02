"use client";

import type {
  Payout,
  PayoutBalanceWindow,
  PayoutComposition,
} from "@asym/api/admin/accounting/payouts-answer";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import {
  TableBody,
  TableCell,
  TableRow,
} from "@asym/ui/components/shadcn/table";
import { useId } from "react";
import type { ReactNode } from "react";

import {
  EmptyCell,
  ReportTable,
  RowGroup,
  RowHead,
  TableNote,
} from "../reports/report-table";
import { PayoutAmount } from "./payout-amount";
import {
  NOT_A_FUND,
  REASONS,
  classInWords,
  counted,
  problemsInWords,
} from "./payout-words";

const COLUMNS = ["Total", "Gifts", "Refunds", "Disputes"];

const WIDTH = COLUMNS.length + 1;

function AmountCell({
  minor,
  currency,
  strong = false,
}: {
  minor: number;
  currency: string;
  strong?: boolean;
}) {
  return (
    <TableCell>
      <div
        className={
          strong
            ? "px-2 text-right font-semibold tabular-nums"
            : "px-2 text-right tabular-nums"
        }
      >
        <PayoutAmount minor={minor} currency={currency} />
      </div>
    </TableCell>
  );
}

const SECOND: Intl.DateTimeFormatOptions = {
  timeZone: "UTC",
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  second: "2-digit",
};

function BalanceTime({ at }: { at: string }) {
  const { formatDateTime } = useLocaleFormat();

  return <time dateTime={at}>{formatDateTime(at, SECOND)} UTC</time>;
}

function BalanceRow({
  label,
  currency,
  movements,
  totals,
  strong = false,
}: {
  label: string;
  currency: string;
  movements: number;
  totals: Pick<PayoutBalanceWindow, "amountMinor" | "feeMinor" | "netMinor">;
  strong?: boolean;
}) {
  return (
    <TableRow>
      <RowHead strong={strong}>{label}</RowHead>
      <TableCell>
        <div className="px-2 text-right tabular-nums">
          {movements.toLocaleString("en-US")}
        </div>
      </TableCell>
      <AmountCell
        minor={totals.amountMinor}
        currency={currency}
        strong={strong}
      />
      <AmountCell minor={totals.feeMinor} currency={currency} strong={strong} />
      <AmountCell minor={totals.netMinor} currency={currency} strong={strong} />
    </TableRow>
  );
}

export function BalanceActivity({
  activity,
}: {
  activity: PayoutBalanceWindow;
}) {
  const headingId = useId();

  const { currency, balanceType, classifications, fromAt, untilAt, readAt } =
    activity;

  const name = balanceType === "payments" ? "Payments" : balanceType;

  const example = classifications.find(
    (group) => group.class === null,
  )?.example;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="font-semibold tracking-tight">
        Balance activity
      </h3>
      <p className="text-sm wrap-anywhere">
        {name} balance in {currency.toUpperCase()} from{" "}
        <BalanceTime at={fromAt} /> to just before <BalanceTime at={untilAt} />.
        This includes the transfer. It doesn’t identify which transactions
        funded this payout.
      </p>
      <ReportTable
        caption="Activity in the processor balance"
        first="Kind"
        columns={["Count", "Amount", "Fees", "Net"]}
      >
        <TableBody>
          {classifications.map((group) => (
            <BalanceRow
              key={group.class ?? "unknown"}
              label={
                group.class === "payout"
                  ? "Payout transfer"
                  : classInWords(group.class)
              }
              movements={group.count}
              totals={group}
              currency={currency}
            />
          ))}
        </TableBody>
        <TableBody>
          <BalanceRow
            label="Change in balance"
            movements={activity.movementCount}
            totals={activity}
            currency={currency}
            strong
          />
        </TableBody>
      </ReportTable>
      <TableNote>
        Fees are already included in the net change. Asym finished reading{" "}
        {counted(activity.pages, "page")} on <BalanceTime at={readAt} />.
      </TableNote>
      {example ? (
        <p className="text-sm wrap-anywhere">
          Asym couldn’t classify {counted(activity.unclassified, "transaction")}
          . Contact support with this example from the processor ({example.type}
          , {example.reportingCategory}).
        </p>
      ) : null}
    </section>
  );
}

function SumRow({
  minor,
  currency,
  strong = false,
  children,
}: {
  minor: number;
  currency: string;
  strong?: boolean;
  children: ReactNode;
}) {
  return (
    <TableRow>
      <RowHead inner={!strong} strong={strong}>
        {children}
      </RowHead>
      <AmountCell minor={minor} currency={currency} strong={strong} />
      <EmptyCell />
      <EmptyCell />
      <EmptyCell />
    </TableRow>
  );
}

const Why = ({ children }: { children: ReactNode }) => (
  <span className="block text-muted-foreground">{children}</span>
);

export function PayoutParts({
  payout,
  composition,
}: {
  payout: Payout;
  composition: PayoutComposition;
}) {
  const { currency, amountMinor } = payout;
  const difference = payout.differenceMinor ?? 0;
  const { funds, unattributed, other, otherCurrencyCount } = composition;
  const { transactionFeesMinor, ownFeesMinor } = composition;
  const problems = problemsInWords(payout);

  const groups = [
    {
      title: "Unknown",
      parts: other.filter((part) => part.class === null),
    },
    {
      title: "Not gifts",
      parts: other.filter((part) => part.class !== null),
    },
  ].filter((group) => group.parts.length > 0);

  return (
    <div className="flex flex-col gap-3">
      <ReportTable
        caption="What this payout is made of"
        first="Fund"
        columns={COLUMNS}
      >
        {funds.length > 0 ? (
          <TableBody>
            {funds.map((fund) => (
              <TableRow key={fund.fundId}>
                <RowHead>{fund.name ?? NOT_A_FUND}</RowHead>
                <AmountCell minor={fund.totalMinor} currency={currency} />
                <AmountCell minor={fund.giftsMinor} currency={currency} />
                <AmountCell minor={fund.refundsMinor} currency={currency} />
                <AmountCell minor={fund.disputesMinor} currency={currency} />
              </TableRow>
            ))}
          </TableBody>
        ) : null}
        {unattributed.length > 0 ? (
          <RowGroup title="For no fund" width={WIDTH}>
            {unattributed.map(({ reason, count, amountMinor: minor }) => (
              <SumRow key={reason} minor={minor} currency={currency}>
                {REASONS[reason].title} ({count.toLocaleString("en-US")})
                <Why>{REASONS[reason].says}</Why>
              </SumRow>
            ))}
          </RowGroup>
        ) : null}
        {transactionFeesMinor !== 0 || ownFeesMinor !== 0 ? (
          <RowGroup title="Fees of the payment processor" width={WIDTH}>
            {transactionFeesMinor === 0 ? null : (
              <SumRow minor={-transactionFeesMinor} currency={currency}>
                Taken from these transactions
              </SumRow>
            )}
            {ownFeesMinor === 0 ? null : (
              <SumRow minor={-ownFeesMinor} currency={currency}>
                Charged on their own
              </SumRow>
            )}
          </RowGroup>
        ) : null}
        {groups.map((group) => (
          <RowGroup key={group.title} title={group.title} width={WIDTH}>
            {group.parts.map(({ class: name, count, amountMinor: minor }) => (
              <SumRow key={name} minor={minor} currency={currency}>
                {classInWords(name)} ({count.toLocaleString("en-US")})
              </SumRow>
            ))}
          </RowGroup>
        ))}
        <TableBody>
          <SumRow strong minor={amountMinor - difference} currency={currency}>
            All listed transactions
          </SumRow>
          <SumRow strong minor={amountMinor} currency={currency}>
            This payout
          </SumRow>
          {difference === 0 ? null : (
            <SumRow strong minor={difference} currency={currency}>
              Difference
            </SumRow>
          )}
        </TableBody>
      </ReportTable>
      {problems.length > 0 ? (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}
      {otherCurrencyCount > 0 ? (
        <TableNote>
          {counted(otherCurrencyCount, "transaction")} in another currency{" "}
          {otherCurrencyCount === 1 ? "isn’t" : "aren’t"} in these sums.
        </TableNote>
      ) : null}
      <TableNote>
        The fund amounts are before the payment processor’s fees. Any fees are
        listed on their own.
      </TableNote>
    </div>
  );
}
