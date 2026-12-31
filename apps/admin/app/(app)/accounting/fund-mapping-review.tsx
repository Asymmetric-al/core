"use client";

import type {
  FundMapping,
  MappingChange,
} from "@asym/api/admin/accounting/mapping-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { ArrowRight } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { tellApart } from "../_lib/tell-apart";
import { ProblemSummary, focusSoon } from "./books-form";
import {
  missionariesInWords,
  reasonProblem,
  stillWithoutFund,
} from "./fund-mapping-words";
import { Day } from "./moment";

function FromWhen({ mapping }: { mapping: FundMapping }) {
  return mapping.books === "started" ? (
    <p>
      This counts from the moment you use it. Gifts already recorded in these
      books stay as they are.
    </p>
  ) : (
    <p>
      This counts from the opening of these books on{" "}
      <Day on={mapping.openingDate} />, and for the opening balances too. You
      can change it again later.
    </p>
  );
}

function Changes({
  mapping,
  changes,
}: {
  mapping: FundMapping;
  changes: readonly MappingChange[];
}) {
  const names = tellApart(mapping.missionaries);
  const funds = tellApart(mapping.funds);

  const before = new Map(
    mapping.missionaries.map(({ id, fundId }) => [id, fundId]),
  );

  const fundName = (id: string | null | undefined) =>
    (id ? funds.get(id) : undefined) ?? "No fund";

  return (
    <dl className="flex flex-col gap-3 text-sm">
      {changes.map(({ missionaryId, fundId }) => (
        <div key={missionaryId} className="flex flex-col gap-0.5">
          <dt className="font-medium wrap-anywhere">
            {names.get(missionaryId)}
          </dt>
          <dd className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
            <span className="min-w-0 wrap-anywhere">
              {fundName(before.get(missionaryId))}
            </span>
            <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
            <span className="sr-only">changes to</span>
            <span className="min-w-0 text-foreground wrap-anywhere">
              {fundName(fundId)}
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function MappingReview({
  mapping,
  changes,
  reason,
  onReason,
  pending,
  onUse,
  onBack,
  children,
}: {
  mapping: FundMapping;
  changes: readonly MappingChange[];
  reason: string;
  onReason: (reason: string) => void;
  pending: boolean;
  onUse: (reason: string | null) => void;
  onBack: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const summary = useRef<HTMLDivElement>(null);
  const [checked, setChecked] = useState(false);
  const first = mapping.version === 0;
  const given = reason.trim();
  const missing = first ? undefined : reasonProblem(given);
  const shown = checked ? missing : undefined;
  const without = stillWithoutFund(mapping, changes);

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending) {
      return;
    }

    if (missing) {
      setChecked(true);
      focusSoon(summary);

      return;
    }

    onUse(first ? null : given);
  };

  return (
    <form
      noValidate
      onSubmit={submit}
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4"
    >
      <h3 id={`${id}-title`} className="text-sm font-medium">
        What changes
      </h3>
      {shown ? (
        <ProblemSummary
          ref={summary}
          title="Check the reason"
          problems={[{ id: `${id}-reason`, message: shown }]}
        />
      ) : null}
      {changes.length > 0 ? (
        <Changes mapping={mapping} changes={changes} />
      ) : (
        <p className="text-sm">You haven’t chosen a fund for a missionary.</p>
      )}
      <div className="flex flex-col gap-2 text-sm">
        {first ? (
          <p>
            Every gift to a fund stays in that fund. That includes what donors
            add to cover fees.
          </p>
        ) : null}
        {without > 0 ? (
          <p>
            {missionariesInWords(without)} will still need a fund. Their gifts
            will wait until you choose one.
          </p>
        ) : null}
        <FromWhen mapping={mapping} />
        <p>No gift changes, and nothing is added to your books.</p>
      </div>
      {first ? null : (
        <Field data-invalid={shown !== undefined}>
          <FieldLabel htmlFor={`${id}-reason`}>
            Why are you changing it?
          </FieldLabel>
          <Textarea
            id={`${id}-reason`}
            value={reason}
            onChange={(event) => onReason(event.target.value)}
            rows={3}
            aria-invalid={shown !== undefined}
            aria-describedby={shown ? `${id}-hint ${id}-problem` : `${id}-hint`}
          />
          <FieldDescription id={`${id}-hint`}>
            Your team and your accountant will see this. Don’t name a missionary
            here.
          </FieldDescription>
          {shown ? <FieldError id={`${id}-problem`}>{shown}</FieldError> : null}
        </Field>
      )}
      {children}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} focusableWhenDisabled>
          {pending ? "Saving…" : "Use this mapping"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onBack}
          disabled={pending}
        >
          Go back
        </Button>
      </div>
    </form>
  );
}
