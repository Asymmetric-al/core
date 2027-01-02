"use client";

import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@asym/ui/components/shadcn/table";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useId } from "react";

import { inDollars } from "./amounts";
import { counted } from "./bank-words";
import { FieldLink } from "./books-form";
import { CHOOSE_A_FUND } from "./fund-mapping-words";
import { Day } from "./moment";
import { disputeId, disputesId } from "./opening-missing";
import {
  accountTitle,
  balanceWords,
  disputePartName,
  disputePartWords,
  excessWords,
} from "./opening-words";

import type { OpeningReview } from "@asym/api/admin/accounting/opening-answer";

interface LookProps {
  review: OpeningReview;
  nameOf: (fundId: string) => string;
}

function Row({
  title,
  debit,
  credit,
}: {
  title: string;
  debit: number;
  credit: number;
}) {
  return (
    <TableRow>
      <TableHead scope="row">
        <div className="font-normal whitespace-normal wrap-anywhere">
          {title}
        </div>
        {debit === credit ? null : (
          <div className="font-normal whitespace-normal border-l-2 border-destructive pl-2">
            {excessWords(debit - credit)}
          </div>
        )}
      </TableHead>
      {[debit, credit].map((amount, index) => (
        <TableCell key={index === 0 ? "debit" : "credit"}>
          <div className="text-right tabular-nums">{inDollars(amount)}</div>
        </TableCell>
      ))}
    </TableRow>
  );
}

function AgainstOldBooks({ review }: { review: OpeningReview }) {
  const headingId = useId();

  const known = review.lines.filter(
    ({ balance, closingBalance }) =>
      balance !== null && closingBalance !== null,
  );

  const different = known.filter(
    ({ balance, closingBalance }) => balance !== closingBalance,
  );

  const same = known.length - different.length;
  const unknown = review.lines.length - known.length;

  const notClosed = review.lines.filter(
    ({ closingBalance }) => closingBalance === null,
  ).length;

  const closing = review.lines.reduce(
    (sum, { closingBalance }) => sum + (closingBalance ?? 0),
    0,
  );

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h4 id={headingId} className="text-sm font-medium">
        Against your old books
      </h4>
      <p className="text-sm">
        {known.length > 0
          ? `${counted(same, "line opens", "lines open")} with the balance the old books closed with. ${counted(different.length, "line differs", "lines differ")}. `
          : null}
        {unknown > 0
          ? `${counted(unknown, "line misses", "lines miss")} one of the two amounts.`
          : null}
      </p>
      {different.length > 0 ? (
        <ul
          aria-labelledby={headingId}
          className="flex list-disc flex-col gap-1 pl-5 text-sm"
        >
          {different.map((line) => (
            <li key={line.line} className="wrap-anywhere">
              Line {line.line}, {accountTitle(line)}: closed at{" "}
              {balanceWords(line.closingBalance ?? 0)}, opens at{" "}
              {balanceWords(line.balance ?? 0)}.{" "}
              {line.reason ? `Why: ${line.reason}` : "No reason yet."}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-sm">
        In the closing balances of the old books:{" "}
        {notClosed > 0
          ? `${counted(notClosed, "line has", "lines have")} no amount yet.`
          : excessWords(closing).replace(/^./u, (first) => first.toLowerCase())}
      </p>
    </section>
  );
}

export function OpeningLook({ review, nameOf }: LookProps) {
  const headingId = useId();

  if (review.lines.length === 0) {
    return null;
  }

  const sidesOf = (lines: OpeningReview["lines"]) => ({
    debit: lines.reduce((sum, line) => sum + Math.max(line.balance ?? 0, 0), 0),
    credit: lines.reduce(
      (sum, line) => sum + Math.max(-(line.balance ?? 0), 0),
      0,
    ),
  });

  const withoutFund = review.lines.filter(({ fundId }) => fundId === null);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h3 id={headingId} className="text-sm font-medium">
        The whole opening
      </h3>
      <Table>
        <TableCaption className="sr-only">
          The opening balances of each fund, and in total
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Fund</TableHead>
            <TableHead>
              <div className="text-right">Debit</div>
            </TableHead>
            <TableHead>
              <div className="text-right">Credit</div>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {review.funds.map((fund) => (
            <Row
              key={fund.fundId}
              title={nameOf(fund.fundId)}
              debit={fund.debitAmount}
              credit={fund.creditAmount}
            />
          ))}
          {withoutFund.length > 0 ? (
            <Row title="No fund yet" {...sidesOf(withoutFund)} />
          ) : null}
        </TableBody>
        <TableFooter>
          <Row title="Total" {...sidesOf(review.lines)} />
        </TableFooter>
      </Table>
      {review.outsideBooks === "exist" ? (
        <AgainstOldBooks review={review} />
      ) : null}
    </section>
  );
}

const WITHOUT_FUND = "Given directly to workers";

export function GiftsBefore({ review, nameOf }: LookProps) {
  const headingId = useId();

  if (review.giftsBefore.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-sm font-medium">
          Gifts Asym holds from before the opening
        </h3>
        <p className="text-sm text-muted-foreground">
          What went back to donors before the opening is left out. Asym doesn’t
          add these gifts for you. They belong in the opening only as far as
          your balances already include them.
        </p>
      </div>
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border text-sm"
      >
        {review.giftsBefore.map(({ fundId, gifts, amount }) => (
          <li
            key={fundId ?? WITHOUT_FUND}
            className="flex flex-wrap justify-between gap-x-4 py-2"
          >
            <span className="min-w-0 wrap-anywhere">
              {fundId === null ? WITHOUT_FUND : nameOf(fundId)}
            </span>
            <span className="tabular-nums">
              {counted(gifts, "gift")}, {inDollars(amount)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function DisputedGift({
  giftId,
  giftDate,
  reference,
  amount,
}: OpeningReview["openDisputes"][number]) {
  if (reference === null || giftDate === null) {
    return <p>Payments Asym can’t match to a gift</p>;
  }

  return giftId === null ? (
    <>
      <p>
        A gift of <Day on={giftDate} /> that isn’t posted yet
      </p>
      <p className="text-muted-foreground">
        {amount === null
          ? "It has no page in Asym yet. Its reference:"
          : "It has no page in Asym yet. On the line, answer that the gift is only in your own records, and put this reference into its name:"}
      </p>
      <p className="select-all">{reference}</p>
    </>
  ) : (
    <Link
      href={`/contributions/${giftId}`}
      className="underline underline-offset-4"
    >
      Open the gift of <Day on={giftDate} />
    </Link>
  );
}

export function OpenDisputes({
  id,
  review: { openDisputes },
  nameOf,
}: LookProps & { id: string }) {
  const headingId = disputesId(id);

  if (openDisputes.length === 0) {
    return null;
  }

  const usesProgramFunds = openDisputes.some(({ parts }) =>
    parts.some((part) => part.withoutProgramFund !== undefined),
  );

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <h3
          id={headingId}
          tabIndex={-1}
          className="text-sm font-medium outline-none"
        >
          Open disputes
        </h3>
        <p className="text-sm text-muted-foreground">
          The payment provider keeps this money back until each dispute is
          decided. For each fund, add a line with the account for disputed
          gifts, exactly this amount as a debit, and the gift.{" "}
          {usesProgramFunds
            ? "Money toward a missionary counts for the fund you chose for them. "
            : null}
          If your old books don’t show it, its closing balance is 0. Asym
          doesn’t add it for you.
        </p>
      </div>
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border text-sm"
      >
        {openDisputes.map((dispute) => (
          <li
            key={disputeId(id, dispute.reference)}
            id={disputeId(id, dispute.reference)}
            tabIndex={-1}
            className="flex flex-col gap-2 py-2 outline-none"
          >
            <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
              <div className="flex min-w-0 flex-col gap-1 wrap-anywhere">
                <DisputedGift {...dispute} />
              </div>
              <span className="tabular-nums">
                {dispute.amount === null
                  ? "Amount not known yet"
                  : `${inDollars(dispute.amount)} disputed`}
              </span>
            </div>
            {dispute.unrecorded ? (
              <p className="text-muted-foreground">
                {dispute.reference === null ? (
                  <>
                    The payment provider reported a dispute of such a payment.
                    Asym keeps looking for its gift. These books can open once
                    Asym has recorded the dispute. If the payment was taken
                    outside Asym, they can open only with an opening date after
                    the day the dispute ended.
                  </>
                ) : (
                  <>
                    The payment provider reported a dispute of this gift that
                    Asym hasn’t finished recording. These books can open once it
                    has.
                  </>
                )}
              </p>
            ) : null}
            {dispute.parts.length > 0 ? (
              <ul className="flex flex-col gap-1 pl-4">
                {dispute.parts.map((part) => (
                  <li
                    key={
                      part.fundId ??
                      String(part.withoutProgramFund ?? part.ofOneWorker)
                    }
                    className="wrap-anywhere tabular-nums"
                  >
                    <span>
                      {disputePartName(part, nameOf)}: {disputePartWords(part)}
                    </span>
                    {part.withoutProgramFund ? (
                      <>
                        {" "}
                        <FieldLink {...CHOOSE_A_FUND} />
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {dispute.beyond > 0 ? (
              <p className="text-muted-foreground">
                {inDollars(dispute.beyond)} is more than what was left of this
                gift. Leave that part off the lines for disputed gifts. If
                somebody owes it to you, put it on a line for other assets that
                names the gift. If nobody does, make that line 0.00 and say why.
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
