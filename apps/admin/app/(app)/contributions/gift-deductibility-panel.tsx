"use client";

import { formatMoney } from "@asym/api/money";
import {
  giftDeductibilitySchema,
  savedDeductibilityAnswerSchema,
} from "@asym/api/receipts/deductibility-answers";
import type { GiftDeductibilityView } from "@asym/api/receipts/deductibility-answers";
import { ownApiFetch } from "@asym/database/own-api";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import {
  DeductibilityDialog,
  NOT_ON_RECEIPTS_YET,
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
  return (
    line.designation_name ??
    (line.is_fee_cover ? "Processing fee" : `Line ${line.line_number}`)
  );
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

export function GiftDeductibilityPanel({ donationId }: { donationId: string }) {
  const headingId = useId();
  const queryClient = useQueryClient();
  const [lineId, setLineId] = useState<string | null>(null);
  const queryKey = ["admin", "gift-deductibility", donationId];

  const query = useQuery({
    queryKey,
    retry: false,
    queryFn: ({ signal }) =>
      readRoute(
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
      ),
  });

  if (query.error && "status" in query.error && query.error.status === 404) {
    return null;
  }

  const gift = query.data;
  const editing = gift?.lines.find((line) => line.line_id === lineId);

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 border-t pt-6"
    >
      <h3 id={headingId} className="text-sm font-medium text-foreground">
        What the donor received
      </h3>
      <p className="text-sm text-muted-foreground">{NOT_ON_RECEIPTS_YET}</p>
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
              onSettled={() => queryClient.invalidateQueries({ queryKey })}
              onClose={() => setLineId(null)}
            />
          ) : null}
        </>
      ) : null}
    </section>
  );
}
