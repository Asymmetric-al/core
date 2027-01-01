"use client";

import { PACKAGE_AMOUNTS_LIMIT } from "@asym/api/field-accounts/reimbursements/answer";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  FieldDescription,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { useId } from "react";
import type { ReactNode } from "react";

import { ReadProblem } from "../read-problem";

import type { useAmountsPaidWith } from "./reimbursements-api";

export function OtherExpenses({
  query,
  onAgain,
  children,
}: {
  query: Pick<
    ReturnType<typeof useAmountsPaidWith>,
    "data" | "isError" | "isFetching" | "isPaused"
  >;
  onAgain: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const { data, isError, isFetching, isPaused } = query;

  if (isError) {
    return (
      <div className="flex flex-col items-start gap-2">
        <ReadProblem
          warning
          title="The other expenses of this person couldn’t load"
          description="If this payment covered more than one expense, load them before you record it."
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isFetching}
          focusableWhenDisabled
          onClick={onAgain}
        >
          Load them again
        </Button>
      </div>
    );
  }

  if (!data) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {isPaused
          ? "Waiting for a connection to load the other expenses of this person."
          : "Loading the other expenses of this person…"}
      </p>
    );
  }

  return data.amounts.length > 0 ? (
    <FieldSet className="gap-4" aria-describedby={`${id}-description`}>
      <FieldLegend variant="label" className="mb-1">
        Did this payment cover other expenses too?
      </FieldLegend>
      <FieldDescription id={`${id}-description`}>
        Write an amount only for those it covered. Leave the others empty.
        {data.hasMore
          ? ` This person has more open expenses than one record can hold. The newest ${PACKAGE_AMOUNTS_LIMIT - 1} others are listed.`
          : null}
      </FieldDescription>
      {children}
    </FieldSet>
  ) : null;
}
