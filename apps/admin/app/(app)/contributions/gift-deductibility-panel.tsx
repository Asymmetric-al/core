"use client";

import { PROCESSING_FEE_NAME } from "@asym/api/donate/fee-policy";
import { formatMoney } from "@asym/api/money";
import {
  giftDeductibilitySchema,
  savedDeductibilityAnswerSchema,
} from "@asym/api/receipts/deductibility-answers";
import type { GiftDeductibilityView } from "@asym/api/receipts/deductibility-answers";
import { ownApiFetch } from "@asym/database/own-api";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import {
  ADMIN_GIFT_DEDUCTIBILITY_QUERY_KEY,
  invalidateContributionOperationQueries,
} from "./contribution-detail-query";

import {
  DeductibilityDialog,
  ON_NEW_RECEIPTS,
  deductibilityText,
} from "@/features/mission-control/deductibility-dialog";
import {
  readRoute,
  unreadAnswer,
  writeRoute,
} from "@/features/mission-control/route-answer";
import { runDetached } from "@/lib/detached";

type GiftLine = GiftDeductibilityView["lines"][number];

const SOURCE_TEXT = {
  line: "Answered for this line",
  designation: "From the designation",
  fund: "From the fund",
  legal_entity: "From the legal entity’s default",
  tenant: "From the organization’s default",
  built_in: "Counted as fully deductible for now",
  fee_cover: "Follows the rest of the gift",
} satisfies Record<GiftLine["facts"]["source"], string>;

function lineName(line: GiftLine): string {
  return line.is_fee_cover
    ? PROCESSING_FEE_NAME
    : (line.designation_name ?? `Line ${line.line_number}`);
}

function answerText({ facts }: GiftLine, currency: string): string {
  if (facts.source === "fee_cover") {
    return facts.is_deductible
      ? "Counted as deductible with the gift."
      : "Not deductible, because nothing else in this gift is.";
  }

  return facts.is_confirmed
    ? deductibilityText(facts, currency)
    : "Nobody has said what the donor received.";
}

function LineItem({
  line,
  currency,
  onChange,
}: {
  line: GiftLine;
  currency: string;
  onChange: () => void;
}) {
  const { facts } = line;
  const name = lineName(line);
  const money = (amount: number) => formatMoney(amount, currency, "en-US");

  return (
    <li className="flex flex-wrap items-start justify-between gap-3 p-3">
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
        <p className="text-sm font-medium wrap-anywhere text-foreground">
          {name}{" "}
          <span className="font-normal text-muted-foreground tabular-nums">
            {money(line.amount)}
          </span>
        </p>
        <p className="text-sm wrap-anywhere text-foreground">
          {answerText(line, currency)}
        </p>
        <p className="text-xs text-muted-foreground">
          {SOURCE_TEXT[facts.source]}.{" "}
          {facts.deductible_amount === null
            ? "No amount is stated."
            : `Deductible: ${money(facts.deductible_amount)}.`}
        </p>
        {facts.is_confirmed ? null : (
          <Badge variant="warning" className="mt-1">
            Not confirmed
          </Badge>
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={`Change: ${name}`}
        onClick={onChange}
      >
        Change
      </Button>
    </li>
  );
}

type GiftReceipt = NonNullable<GiftDeductibilityView["receipt"]>;

const STATEMENT_THRESHOLD_CENTS = 25_000;

function waitingText(receipt: GiftReceipt, hasOpenLine: boolean): string {
  if (hasOpenLine) {
    const why =
      receipt.total_amount >= STATEMENT_THRESHOLD_CENTS
        ? " A gift of $250 or more needs a receipt that says what the donor received."
        : "";

    return `This receipt waits for your answer.${why} Answer each line marked “Not confirmed”, and the receipt is made by itself.`;
  }

  return receipt.leaves_out_an_answer
    ? "The gift’s lines were changed before posting. Open each answer, check it and save it again. If the donor received one thing for the whole gift, put it on one line and answer the other lines “Nothing in return”. If a line is not deductible or is an item, do not change its answer to release the receipt: Core cannot work this receipt out yet, so it keeps waiting."
    : "Every line has an answer, but this receipt has not taken it yet. A fund’s answer is taken within 30 minutes. If the receipt still waits after that, the gift was moved to another fund: choose Change and save the answer on the line.";
}

function StatedReceipt({
  receipt,
  currency,
  hasOpenLine,
}: {
  receipt: GiftReceipt;
  currency: string;
  hasOpenLine: boolean;
}) {
  const { formatDate } = useLocaleFormat();
  const money = (amount: number) => formatMoney(amount, currency, "en-US");

  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <div>
        <p className="font-medium text-foreground">
          Receipt {receipt.receipt_number}, version {receipt.version}
        </p>
        <p className="text-xs text-muted-foreground">
          {receipt.is_waiting
            ? "Not issued yet"
            : `Issued ${formatDate(receipt.issued_at, {
                year: "numeric",
                month: "short",
                day: "numeric",
              })}`}
        </p>
      </div>
      {receipt.is_waiting ? (
        <Alert role="status">
          <AlertDescription>
            {waitingText(receipt, hasOpenLine)}
          </AlertDescription>
        </Alert>
      ) : null}
      <p className="flex justify-between gap-3 text-foreground">
        <span>Receipt total</span>
        <span className="tabular-nums">{money(receipt.total_amount)}</span>
      </p>
      {receipt.is_waiting ? null : (
        <p className="flex justify-between gap-3 text-foreground">
          <span>Tax-deductible on the receipt</span>
          <span className="tabular-nums">
            {money(receipt.deductible_amount)}
          </span>
        </p>
      )}
      {receipt.is_before_current_answer && !receipt.is_waiting ? (
        <p className="text-muted-foreground">
          This receipt uses an answer that differs from the current one. A new
          version after a refund keeps the answer it was issued with.
        </p>
      ) : null}
      {receipt.leaves_out_an_answer ? (
        <p className="text-muted-foreground">
          An answer given for one line of this gift does not fully apply to this
          receipt, because the line was changed before posting.
        </p>
      ) : null}
      {receipt.uses_answers ? null : (
        <p className="text-muted-foreground">
          This receipt doesn’t use these answers. Its later versions won’t
          either.
        </p>
      )}
      {receipt.uses_answers &&
      receipt.states_answers === false &&
      !receipt.is_waiting &&
      receipt.total_amount > 0 ? (
        <p className="text-muted-foreground">
          This receipt doesn’t say what the donor received. Its later versions
          won’t either.
        </p>
      ) : null}
    </div>
  );
}

export function GiftDeductibilityPanel({ donationId }: { donationId: string }) {
  const headingId = useId();
  const queryClient = useQueryClient();
  const [lineId, setLineId] = useState<string | null>(null);
  const queryKey = [...ADMIN_GIFT_DEDUCTIBILITY_QUERY_KEY, donationId];

  const query = useQuery({
    queryKey,
    retry: false,
    queryFn: async ({ signal }) => {
      try {
        return await readRoute(
          () =>
            ownApiFetch(
              `/api/admin/contributions/${encodeURIComponent(donationId)}/deductibility`,
              { signal },
            ),
          giftDeductibilitySchema,
          {
            refused: "What the donor received couldn’t be read.",
            unread: unreadAnswer("What the donor received"),
          },
        );
      } catch (error) {
        if (
          error instanceof Error &&
          "status" in error &&
          error.status === 404
        ) {
          return null;
        }

        throw error;
      }
    },
  });

  const gift = query.data;

  if (gift === null) {
    return null;
  }

  const editing = gift?.lines.find((line) => line.line_id === lineId);

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 border-t pt-6"
    >
      <h3 id={headingId} className="text-sm font-medium text-foreground">
        What the donor received
      </h3>
      <p className="text-sm text-muted-foreground">{ON_NEW_RECEIPTS}</p>
      <p className="text-sm text-muted-foreground">
        These amounts are for the gift as first given. Refunds and corrections
        are not counted.
      </p>
      {query.isPending ? (
        <div role="status" aria-label="Loading what the donor received">
          <Skeleton className="h-20 w-full" />
        </div>
      ) : null}
      {query.isError ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            <p>{query.error.message}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => runDetached(query.refetch())}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {gift ? (
        <>
          <ul className="flex flex-col divide-y rounded-lg border">
            {gift.lines.map((line) => (
              <LineItem
                key={line.line_id}
                line={line}
                currency={gift.currency}
                onChange={() => setLineId(line.line_id)}
              />
            ))}
          </ul>
          {gift.lines.length > 1 ? (
            <p className="flex justify-between gap-3 text-sm font-medium text-foreground">
              <span>Deductible total of the original gift</span>
              <span className="tabular-nums">
                {formatMoney(gift.deductible_total, gift.currency, "en-US")}
              </span>
            </p>
          ) : null}
          {gift.receipt ? (
            <StatedReceipt
              receipt={gift.receipt}
              currency={gift.currency}
              hasOpenLine={gift.lines.some((line) => !line.facts.is_confirmed)}
            />
          ) : null}
          {gift.receipt === null ? (
            <p className="text-sm text-muted-foreground">
              This gift has no receipt yet.
            </p>
          ) : null}
          {editing ? (
            <DeductibilityDialog
              key={editing.line_id}
              title={`What the donor received: ${lineName(editing)}`}
              description="This answer is for this line of the gift only. It comes before the answer of its fund."
              legend="In return for this gift, the donor received"
              noneLabel="No answer for this line"
              current={editing.override}
              currency={gift.currency}
              save={async (answer, reason) => {
                await writeRoute(
                  () =>
                    ownApiFetch("/api/admin/contributions/deductibility", {
                      body: JSON.stringify({
                        lineId: editing.line_id,
                        answer,
                        reason,
                      }),
                      headers: { "content-type": "application/json" },
                      method: "POST",
                    }),
                  savedDeductibilityAnswerSchema,
                  { refused: "The answer couldn’t be saved." },
                );
              }}
              onSettled={() =>
                invalidateContributionOperationQueries(queryClient)
              }
              onClose={() => setLineId(null)}
            />
          ) : null}
        </>
      ) : null}
    </section>
  );
}
