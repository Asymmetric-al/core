"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@asym/ui/components/shadcn/table";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { costName } from "./cost-words";
import { EntryLines } from "./entry-lines";
import { Day, useDayName } from "./moment";
import { payoutName } from "./payout-release-words";
import { HAPPENED_BRIEFLY, REFUND_NAMES } from "./refund-words";
import { fundsOf, giftsInWords, inMoney, lineInWords } from "./release-words";
import { moneySize, settledName } from "./settle-money-words";
import { ReadingStatus, useEntry } from "./use-entries";

import type { ReleasedCost } from "@asym/api/admin/accounting/processor-costs";
import type { ReleasedPayout } from "@asym/api/admin/accounting/processor-payouts";
import type {
  RecordedLine,
  ReleasedRefund,
} from "@asym/api/admin/accounting/releases-answer";
import type { ReleasedMoney } from "@asym/api/admin/accounting/settle-money-facts";

export interface ListedGift {
  postedGiftId: string;
  contributionId: string | null;
  date: string | null;
  amount: number;
  currency: string;
  returned: number;
}

interface PostedGift extends ListedGift {
  entryId: string;
  date: string;
}

export function GiftOf({
  refund: { contributionId, giftDate },
}: {
  refund: Pick<ReleasedRefund, "contributionId" | "giftDate">;
}) {
  const says = (
    <>
      the gift of <Day on={giftDate} />
    </>
  );

  return contributionId ? (
    <Link
      href={`/contributions/${contributionId}`}
      className="underline underline-offset-4"
    >
      {says}
    </Link>
  ) : (
    says
  );
}

function Gift({ gift }: { gift: ListedGift }) {
  const says = (
    <>
      {gift.date ? <Day on={gift.date} /> : "No date"},{" "}
      {inMoney(gift.amount, gift.currency)}
      {gift.returned > 0
        ? `, of which ${inMoney(gift.returned, gift.currency)} went back`
        : null}
    </>
  );

  return gift.contributionId ? (
    <Link
      href={`/contributions/${gift.contributionId}`}
      className="underline underline-offset-4"
    >
      {says}
    </Link>
  ) : (
    says
  );
}

export function GiftList({
  gifts,
  label,
  counted = giftsInWords,
}: {
  gifts: readonly ListedGift[];
  label: string;
  counted?: (count: number) => string;
}) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">
        {counted(gifts.length)}
        <span className="sr-only">: {label}</span>
      </summary>
      <ul className="flex flex-col gap-1 pt-2 pl-4">
        {gifts.map((gift) => (
          <li key={gift.postedGiftId} className="tabular-nums">
            <Gift gift={gift} />
          </li>
        ))}
      </ul>
    </details>
  );
}

const ENTRY_TITLES = {
  loading: "Loading this entry",
  failed: "This entry couldn’t load",
  old: "This may be out of date",
};

function OpenedEntry({
  legalEntityId,
  entryId,
}: {
  legalEntityId: string;
  entryId: string;
}) {
  const { entry, failed, retry } = useEntry({ legalEntityId }, entryId);

  return (
    <>
      <ReadingStatus
        titles={ENTRY_TITLES}
        shown={entry !== null}
        failed={failed}
        retry={retry}
      />
      {entry ? <EntryLines lines={entry.lines} funds={entry.funds} /> : null}
    </>
  );
}

function ReleaseEntry({
  legalEntityId,
  entryId,
  label,
  children,
}: {
  legalEntityId: string;
  entryId: string;
  label: string;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);

  return (
    <li className="flex flex-col gap-2 py-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="tabular-nums">{children}</span>
        <Button
          variant="outline"
          size="sm"
          aria-expanded={open}
          aria-controls={`${id}-entry`}
          aria-label={`${open ? "Hide" : "Show"} entry of ${label}`}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide" : "Show"} entry
        </Button>
      </div>
      <div id={`${id}-entry`}>
        {open ? (
          <OpenedEntry legalEntityId={legalEntityId} entryId={entryId} />
        ) : null}
      </div>
    </li>
  );
}

function Entries({
  count,
  sequence,
  oneForEach,
  children,
}: {
  count: number;
  sequence: number;
  oneForEach: string;
  children: ReactNode;
}) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">
        {count === 1 ? "1 entry" : `${count.toLocaleString("en-US")} entries`},
        one for each {oneForEach}
        <span className="sr-only">: in release {sequence}</span>
      </summary>
      <ul className="flex flex-col divide-y divide-border pl-4">{children}</ul>
    </details>
  );
}

export function ReleaseEntries({
  legalEntityId,
  sequence,
  gifts,
}: {
  legalEntityId: string;
  sequence: number;
  gifts: readonly PostedGift[];
}) {
  const dayName = useDayName();

  return (
    <Entries count={gifts.length} sequence={sequence} oneForEach="gift">
      {gifts.map((gift) => (
        <ReleaseEntry
          key={gift.entryId}
          legalEntityId={legalEntityId}
          entryId={gift.entryId}
          label={`${dayName(gift.date)}, ${inMoney(gift.amount, gift.currency)}`}
        >
          <Gift gift={gift} />
        </ReleaseEntry>
      ))}
    </Entries>
  );
}

export function RefundEntries({
  legalEntityId,
  sequence,
  refunds,
  currency,
}: {
  legalEntityId: string;
  sequence: number;
  refunds: readonly ReleasedRefund[];
  currency: string;
}) {
  const dayName = useDayName();

  return (
    <Entries
      count={refunds.length}
      sequence={sequence}
      oneForEach="refund or dispute"
    >
      {refunds.map((refund) => {
        const { dates, event } = refund;
        const amount = inMoney(refund.amount, currency);

        return (
          <ReleaseEntry
            key={refund.entryId}
            legalEntityId={legalEntityId}
            entryId={refund.entryId}
            label={`${dayName(dates.accountingDate)}, ${REFUND_NAMES[event].toLowerCase()} of ${amount}`}
          >
            {REFUND_NAMES[event]} of {amount}, from <GiftOf refund={refund} />:{" "}
            {HAPPENED_BRIEFLY[event]} <Day on={dates.happenedOn} />, in the
            books <Day on={dates.accountingDate} />
          </ReleaseEntry>
        );
      })}
    </Entries>
  );
}

export function CostEntries({
  legalEntityId,
  sequence,
  costs,
}: {
  legalEntityId: string;
  sequence: number;
  costs: readonly ReleasedCost[];
}) {
  const dayName = useDayName();

  return (
    <Entries count={costs.length} sequence={sequence} oneForEach="fee">
      {costs.map((cost) => {
        const { dates, entryId } = cost;
        const says = `${costName(cost)}: ${inMoney(cost.amount, "usd")}`;

        return (
          <ReleaseEntry
            key={entryId}
            legalEntityId={legalEntityId}
            entryId={entryId}
            label={`${dayName(dates.happenedOn)}, ${says}`}
          >
            {says}, <Day on={dates.happenedOn} />
            {dates.accountingDate === dates.happenedOn ? null : (
              <>
                , in the books <Day on={dates.accountingDate} />
              </>
            )}
          </ReleaseEntry>
        );
      })}
    </Entries>
  );
}

export function PayoutEntries({
  legalEntityId,
  sequence,
  payouts,
}: {
  legalEntityId: string;
  sequence: number;
  payouts: readonly ReleasedPayout[];
}) {
  const dayName = useDayName();

  return (
    <Entries count={payouts.length} sequence={sequence} oneForEach="step">
      {payouts.map((payout) => {
        const { dates, entryId } = payout;
        const says = `${payoutName(payout)}: ${inMoney(payout.amount, "usd")}`;

        return (
          <ReleaseEntry
            key={entryId}
            legalEntityId={legalEntityId}
            entryId={entryId}
            label={`${dayName(dates.accountingDate)}, ${says}`}
          >
            {says}, {payout.event === "payout_arrived" ? "expected " : null}
            <Day on={dates.happenedOn} />
            {dates.accountingDate === dates.happenedOn ? null : (
              <>
                , in the books <Day on={dates.accountingDate} />
              </>
            )}
            {payout.byHand ? ", with the funds a person gave" : null}
          </ReleaseEntry>
        );
      })}
    </Entries>
  );
}

export function MoneyEntries({
  legalEntityId,
  sequence,
  money,
}: {
  legalEntityId: string;
  sequence: number;
  money: readonly ReleasedMoney[];
}) {
  const dayName = useDayName();

  return (
    <Entries count={money.length} sequence={sequence} oneForEach="decision">
      {money.map((one) => {
        const { dates, entryId } = one;
        const says = `${settledName(one)}: ${moneySize(one)}`;

        return (
          <ReleaseEntry
            key={entryId}
            legalEntityId={legalEntityId}
            entryId={entryId}
            label={`${dayName(dates.happenedOn)}, ${says}`}
          >
            {says}, <Day on={dates.happenedOn} />
            {dates.accountingDate === dates.happenedOn ? null : (
              <>
                , in the books <Day on={dates.accountingDate} />
              </>
            )}
          </ReleaseEntry>
        );
      })}
    </Entries>
  );
}

const Money = ({ cents, currency }: { cents: number; currency: string }) => (
  <div className="text-right tabular-nums">{inMoney(cents, currency)}</div>
);

function FundLines({
  fund,
  gifts,
  currency,
  counted,
  wordsOf,
}: {
  fund: ReturnType<typeof fundsOf>[number];
  gifts: ReadonlyMap<string, ListedGift>;
  currency: string;
  counted?: (count: number) => string;
  wordsOf: (line: RecordedLine) => string;
}) {
  const headingId = useId();

  return (
    <div className="flex flex-col gap-1">
      <h4 id={headingId} className="text-sm font-medium wrap-anywhere">
        Fund: {fund.name}
      </h4>
      <Table aria-labelledby={headingId}>
        <TableHeader>
          <TableRow>
            <TableHead>Account</TableHead>
            <TableHead>
              <div className="text-right">Debit</div>
            </TableHead>
            <TableHead>
              <div className="text-right">Credit</div>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {fund.lines.map((line) => {
            const says = wordsOf(line);
            const listed = line.gifts.flatMap((id) => gifts.get(id) ?? []);

            return (
              <TableRow
                key={`${line.side}-${line.accountRole}-${line.account?.accountId}-${line.purpose}-${line.donorRestriction}`}
              >
                <TableCell>
                  <div className="flex flex-col gap-0.5 whitespace-normal">
                    <span className="wrap-anywhere">
                      {line.account
                        ? `${line.account.number} ${line.account.name}`
                        : "No account yet"}
                    </span>
                    <span className="text-muted-foreground">{says}</span>
                    {listed.length > 0 ? (
                      <GiftList
                        label={`${says}, ${fund.name}`}
                        counted={counted}
                        gifts={listed}
                      />
                    ) : null}
                  </div>
                </TableCell>
                <TableCell>
                  {line.side === "debit" ? (
                    <Money cents={line.amount} currency={currency} />
                  ) : null}
                </TableCell>
                <TableCell>
                  {line.side === "credit" ? (
                    <Money cents={line.amount} currency={currency} />
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell>
              <div className="whitespace-normal">
                {fund.debits === fund.credits
                  ? "Balanced in this fund"
                  : "Not balanced"}
              </div>
            </TableCell>
            <TableCell>
              <Money cents={fund.debits} currency={currency} />
            </TableCell>
            <TableCell>
              <Money cents={fund.credits} currency={currency} />
            </TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </div>
  );
}

export function RecordedLines({
  lines,
  gifts,
  currency,
  counted,
  wordsOf = lineInWords,
}: {
  lines: readonly RecordedLine[];
  gifts: readonly ListedGift[];
  currency: string;
  counted?: (count: number) => string;
  wordsOf?: (line: RecordedLine) => string;
}) {
  const byId = new Map(gifts.map((gift) => [gift.postedGiftId, gift]));

  return (
    <div className="flex flex-col gap-6">
      {fundsOf(lines).map((fund) => (
        <FundLines
          key={fund.id}
          fund={fund}
          gifts={byId}
          currency={currency}
          counted={counted}
          wordsOf={wordsOf}
        />
      ))}
    </div>
  );
}
