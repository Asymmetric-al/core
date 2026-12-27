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

import { EntryLines } from "./entry-lines";
import { Day, useDayName } from "./moment";
import { fundsOf, giftsInWords, inMoney, lineInWords } from "./release-words";
import { ReadingStatus, useEntry } from "./use-entries";

import type { RecordedLine } from "@asym/api/admin/accounting/releases-answer";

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
}: {
  gifts: readonly ListedGift[];
  label: string;
}) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">
        {giftsInWords(gifts.length)}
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
  gift,
}: {
  legalEntityId: string;
  gift: PostedGift;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const dayName = useDayName();
  const amount = inMoney(gift.amount, gift.currency);

  return (
    <li className="flex flex-col gap-2 py-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="tabular-nums">
          <Gift gift={gift} />
        </span>
        <Button
          variant="outline"
          size="sm"
          aria-expanded={open}
          aria-controls={`${id}-entry`}
          aria-label={`${open ? "Hide" : "Show"} entry of ${dayName(gift.date)}, ${amount}`}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide" : "Show"} entry
        </Button>
      </div>
      <div id={`${id}-entry`}>
        {open ? (
          <OpenedEntry legalEntityId={legalEntityId} entryId={gift.entryId} />
        ) : null}
      </div>
    </li>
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
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">
        {gifts.length === 1
          ? "1 entry"
          : `${gifts.length.toLocaleString("en-US")} entries`}
        , one for each gift
        <span className="sr-only">: in release {sequence}</span>
      </summary>
      <ul className="flex flex-col divide-y divide-border pl-4">
        {gifts.map((gift) => (
          <ReleaseEntry
            key={gift.entryId}
            legalEntityId={legalEntityId}
            gift={gift}
          />
        ))}
      </ul>
    </details>
  );
}

const Money = ({ cents, currency }: { cents: number; currency: string }) => (
  <div className="text-right tabular-nums">{inMoney(cents, currency)}</div>
);

function FundLines({
  fund,
  gifts,
  currency,
}: {
  fund: ReturnType<typeof fundsOf>[number];
  gifts: ReadonlyMap<string, ListedGift>;
  currency: string;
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
            const says = lineInWords(line);

            return (
              <TableRow
                key={`${line.side}-${line.accountRole}-${line.purpose}-${line.donorRestriction}`}
              >
                <TableCell>
                  <div className="flex flex-col gap-0.5 whitespace-normal">
                    <span className="wrap-anywhere">
                      {line.account
                        ? `${line.account.number} ${line.account.name}`
                        : "No account yet"}
                    </span>
                    <span className="text-muted-foreground">{says}</span>
                    <GiftList
                      label={`${says}, ${fund.name}`}
                      gifts={line.gifts.flatMap((id) => gifts.get(id) ?? [])}
                    />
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
}: {
  lines: readonly RecordedLine[];
  gifts: readonly ListedGift[];
  currency: string;
}) {
  const byId = new Map(gifts.map((gift) => [gift.postedGiftId, gift]));

  return (
    <div className="flex flex-col gap-6">
      {fundsOf(lines).map((fund) => (
        <FundLines key={fund.id} fund={fund} gifts={byId} currency={currency} />
      ))}
    </div>
  );
}
