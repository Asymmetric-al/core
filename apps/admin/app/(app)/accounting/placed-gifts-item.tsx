"use client";

import type {
  DonorLine,
  PlacedGift,
  PlacingStep,
} from "@asym/api/admin/accounting/placed-gifts-answer";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { TenantLink } from "@asym/auth/tenant-navigation";
import { useId } from "react";

import { TickBox } from "./books-form";
import { Decision, EarlierDecisions } from "./donor-terms-item";
import { Moment, useDayName } from "./moment";
import {
  GIVEN_TITLE,
  NO_WORDS,
  STEP_WORDS,
  WHY_ASKED,
  donorLineInWords,
  giftInWords,
  reasonInWords,
} from "./placed-gifts-words";

function Given({ line, currency }: { line: DonorLine; currency: string }) {
  return (
    <li className="flex flex-col gap-1 wrap-anywhere">
      <p>{donorLineInWords(line, currency)}</p>
      {line.words === null ? null : (
        <blockquote
          dir="auto"
          className="border-s-2 ps-3 whitespace-pre-wrap text-muted-foreground"
        >
          {line.words}
        </blockquote>
      )}
      {line.wordsState === "shown" || line.isFeeCover ? null : (
        <p className="text-muted-foreground">{NO_WORDS[line.wordsState]}</p>
      )}
    </li>
  );
}

function Step({ step }: { step: PlacingStep }) {
  return (
    <li className="wrap-anywhere">
      {STEP_WORDS[step.step]} <Moment at={step.at} />
      {step.byName ? ` by ${step.byName}` : null}. {reasonInWords(step)}
    </li>
  );
}

export function PlacedGiftItem({
  gift,
  ticked,
  disabled,
  onTick,
}: {
  gift: PlacedGift;
  ticked: boolean | null;
  disabled: boolean;
  onTick: (ticked: boolean) => void;
}) {
  const id = useId();
  const dayName = useDayName();
  const title = giftInWords(gift, dayName);
  const [inForce, ...earlier] = gift.decisions;

  return (
    <li className="flex flex-col gap-3 py-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        {ticked === null ? (
          <p className="font-medium">{title}</p>
        ) : (
          <div className="min-w-0 flex-1 basis-60">
            <TickBox
              id={id}
              checked={ticked}
              disabled={disabled}
              onChange={onTick}
              problem={undefined}
            >
              {title}
            </TickBox>
          </div>
        )}
        {inForce ? null : <Badge variant="outline">To decide</Badge>}
        {gift.inBooks ? <Badge variant="outline">In your books</Badge> : null}
      </div>
      <p>{WHY_ASKED[gift.placed]}</p>
      {gift.donorLinesKind ? (
        <div className="flex flex-col gap-1">
          <p id={`${id}-given`} className="font-medium">
            {GIVEN_TITLE[gift.donorLinesKind]}
          </p>
          <ul aria-labelledby={`${id}-given`} className="flex flex-col gap-2">
            {gift.donorLines.map((line, index) => (
              <Given
                key={`${index}-${line.amount}`}
                line={line}
                currency={gift.currency}
              />
            ))}
          </ul>
        </div>
      ) : null}
      {gift.steps.length > 0 ? (
        <ul
          aria-label={`Who placed the gift of ${title}`}
          className="flex flex-col gap-1 text-muted-foreground"
        >
          {gift.steps.map((step) => (
            <Step key={`${step.step}-${step.at}`} step={step} />
          ))}
        </ul>
      ) : null}
      {inForce ? <Decision decision={inForce} /> : null}
      {gift.inBooks ? (
        <p className="text-muted-foreground">
          This gift is in your books already, and it stays there as it is.
        </p>
      ) : null}
      <EarlierDecisions decisions={earlier} />
      {gift.contributionId ? (
        <TenantLink
          href={`/contributions/${gift.contributionId}`}
          className="self-start underline underline-offset-4"
          aria-label={`Open the gift of ${title}`}
        >
          Open the gift
        </TenantLink>
      ) : null}
    </li>
  );
}
