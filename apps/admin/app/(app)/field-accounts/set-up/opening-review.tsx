"use client";

import { openingExclusionSchema } from "@asym/api/field-accounts/opening/answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import {
  Field,
  FieldContent,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { Day } from "../../_lib/moment";
import { ProblemSummary } from "../problem-summary";
import {
  EARLIER_AMOUNTS,
  LEFT_OUT,
  amountOf,
  countAndSum,
  counted,
  fundOf,
} from "./opening-words";

import type { OpeningReview } from "@asym/api/field-accounts/opening/answer";

const NOT_STATED = "Tick the box if this is true.";

function Part({
  title,
  children,
}: {
  title: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();

  return (
    <section aria-labelledby={id} className="flex flex-col gap-2 text-sm">
      <h4 id={id} className="font-medium">
        {title}
      </h4>
      {children(id)}
    </section>
  );
}

function Accounts({
  accounts,
  currency,
}: {
  accounts: OpeningReview["accounts"];
  currency: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger
        render={
          <Button variant="outline" size="sm">
            Field Accounts in this opening
            {open ? (
              <ChevronUp aria-hidden="true" />
            ) : (
              <ChevronDown aria-hidden="true" />
            )}
          </Button>
        }
      />
      <CollapsibleContent>
        <ul
          aria-label="Field Accounts in this opening"
          className="flex flex-col gap-1 pt-3 text-sm"
        >
          {accounts.map(({ id, name, positionMinor }) => (
            <li key={id} className="flex justify-between gap-4">
              <span className="min-w-0 wrap-anywhere">{name}</span>
              <span className="tabular-nums">
                {amountOf(positionMinor, currency)}
              </span>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

function LeftOut({
  leftOut,
  currency,
}: {
  leftOut: OpeningReview["leftOut"];
  currency: string;
}) {
  const groups = openingExclusionSchema.options.flatMap((reason) => {
    const parts = leftOut.filter((part) => part.reason === reason);

    return parts.length > 0 ? [{ words: LEFT_OUT[reason], parts }] : [];
  });

  const gifts = groups.flatMap(({ words, parts }) =>
    words.isGift ? parts : [],
  );

  return (
    <Part title="What stays out">
      {(id) =>
        groups.length > 0 ? (
          <>
            <p className="max-w-prose">
              Asym holds these from before the first day. None of them is
              support for a field account.
            </p>
            <ul aria-labelledby={id} className="flex flex-col gap-3">
              {groups.map(({ words, parts }) => (
                <li key={words.title} className="flex flex-col gap-1">
                  <span>
                    {words.title}:{" "}
                    <span className="font-medium tabular-nums">
                      {countAndSum(parts, words, currency)}
                    </span>
                  </span>
                  {words.isGift ? (
                    <ul className="flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
                      {parts.map((part) => (
                        <li
                          key={part.fundId ?? "none"}
                          className="wrap-anywhere tabular-nums"
                        >
                          {fundOf(part)}: {countAndSum([part], words, currency)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
            {gifts.length > 0 ? (
              <p className="text-muted-foreground">
                Each part of a divided gift counts as one.
                {gifts.some(({ fundName }) => fundName === null)
                  ? " The names of workers can be protected, so they aren’t shown here."
                  : null}
              </p>
            ) : null}
          </>
        ) : (
          <p>Asym holds no gift or payment from before the first day.</p>
        )
      }
    </Part>
  );
}

function StillOwed({
  carriedForward: { reimbursements, amountMinor },
  currency,
}: {
  carriedForward: OpeningReview["carriedForward"];
  currency: string;
}) {
  return (
    <Part title="What stays owed">
      {() => (
        <p className="max-w-prose">
          {reimbursements === 0
            ? "No approved expense was still owed when this day began."
            : `${counted(reimbursements, "approved expense", "approved expenses")}, ${amountOf(
                amountMinor,
                currency,
              )} in all, ${reimbursements === 1 ? "was" : "were"} still owed when this day began. Each keeps its own record: this opening pays and closes nothing.`}
        </p>
      )}
    </Part>
  );
}

function StatementForm({
  statement,
  action,
  isSaving,
  onPrepare,
}: {
  statement: string;
  action: string;
  isSaving: boolean;
  onPrepare: () => void;
}) {
  const id = useId();
  const box = useRef<HTMLElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const [stated, setStated] = useState(false);
  const [checked, setChecked] = useState(false);
  const isMissing = checked && !stated;

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (isSaving) {
      return;
    }

    if (!stated) {
      setChecked(true);
      requestAnimationFrame(() => summary.current?.focus());

      return;
    }

    onPrepare();
  };

  return (
    <form
      noValidate
      aria-labelledby={`${id}-title`}
      onSubmit={submit}
      className="flex max-w-prose flex-col items-start gap-4 text-sm"
    >
      <div className="flex flex-col gap-2">
        <h4 id={`${id}-title`} className="font-medium">
          What you state
        </h4>
        <p id={`${id}-why`}>
          Asym can’t see what happened outside it, so finance states it.
        </p>
      </div>
      <ProblemSummary
        ref={summary}
        problems={isMissing ? [{ field: id, text: NOT_STATED }] : []}
        failure={null}
        onChoose={() => box.current?.focus()}
      />
      <Field orientation="horizontal" data-invalid={isMissing}>
        <Checkbox
          ref={box}
          id={id}
          checked={stated}
          onCheckedChange={setStated}
          readOnly={isSaving}
          aria-invalid={isMissing}
          aria-describedby={
            isMissing ? `${id}-problem ${id}-why` : `${id}-why ${id}-otherwise`
          }
          expandTouchTarget
        />
        <FieldContent className="min-w-0">
          <FieldLabel htmlFor={id}>{statement}</FieldLabel>
          {isMissing ? (
            <FieldError id={`${id}-problem`}>{NOT_STATED}</FieldError>
          ) : null}
        </FieldContent>
      </Field>
      <p id={`${id}-otherwise`} className="text-muted-foreground">
        If it isn’t true, don’t prepare an opening. {EARLIER_AMOUNTS}
      </p>
      <Button type="submit" disabled={isSaving} focusableWhenDisabled>
        {isSaving ? "Saving…" : action}
      </Button>
    </form>
  );
}

export function ReviewedOpening({
  review,
  currency,
  prepared,
  isSaving,
  onPrepare,
}: {
  review: OpeningReview;
  currency: string;
  prepared: { throughDate: string; manifestSha256: string } | null;
  isSaving: boolean;
  onPrepare: () => void;
}) {
  const id = useId();
  const isSame = prepared?.manifestSha256 === review.reviewedSha256;

  return (
    <section aria-labelledby={id} className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-3 text-sm">
        <h3 id={id} className="text-base font-medium">
          What this opening says
        </h3>
        <p className="max-w-prose">
          {counted(
            review.accounts.length,
            "field account begins",
            "field accounts begin",
          )}{" "}
          at zero on <Day on={review.throughDate} />, in the time zone{" "}
          {review.timeZone}.
        </p>
        <Accounts accounts={review.accounts} currency={currency} />
      </div>
      <LeftOut leftOut={review.leftOut} currency={currency} />
      <StillOwed carriedForward={review.carriedForward} currency={currency} />
      {isSame ? (
        <p className="text-sm font-medium">
          This is exactly what is prepared. Nothing has changed since.
        </p>
      ) : (
        <>
          {prepared ? (
            <p className="max-w-prose text-sm font-medium">
              {prepared.throughDate === review.throughDate ? (
                "Something has changed since the opening was prepared. Prepare it again, so that it says what is true now."
              ) : (
                <>
                  This opening takes the place of the one for{" "}
                  <Day on={prepared.throughDate} />.
                </>
              )}
            </p>
          ) : null}
          <StatementForm
            statement={review.statement}
            action={prepared ? "Prepare it again" : "Prepare the opening"}
            isSaving={isSaving}
            onPrepare={onPrepare}
          />
        </>
      )}
    </section>
  );
}
