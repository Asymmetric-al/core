"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";

import {
  expenseProgramQueryKey,
  loadExpenseProgram,
} from "../../settings/expenses/expense-program-api";
import {
  NowText,
  ReviewerProblem,
} from "../../settings/expenses/program-status";
import { isNoAccess } from "../field-accounts-api";
import { ReadProblem } from "../read-problem";

import type { SupportAssignment } from "@asym/api/field-accounts/answer";

type Props = { assignment: Pick<SupportAssignment, "label" | "legalEntity"> };

function ExpenseReviewers({ assignment: { label, legalEntity } }: Props) {
  const headingId = useId();

  const { data, error } = useQuery({
    queryKey: expenseProgramQueryKey(legalEntity.id),
    queryFn: ({ signal }) => loadExpenseProgram(legalEntity.id, signal),
    retry: false,
  });

  const setup = data?.setup;

  const isRelevant =
    error !== null ||
    [setup?.current, setup?.planned].some((version) => version?.state === "on");

  if (isNoAccess(error) || !isRelevant) {
    return null;
  }

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 basis-full flex-col gap-3 border-t pt-4"
    >
      <h3 id={headingId} className="text-base font-medium">
        Responsibilities for {label}
      </h3>
      {error || !setup ? (
        <ReadProblem
          warning
          title="Who reviews expenses couldn’t be read"
          description="Use Refresh to try again."
        />
      ) : (
        <>
          <p>Expenses of {legalEntity.name}</p>
          <NowText setup={setup} />
          <ReviewerProblem setup={setup} />
          <p className="text-muted-foreground">
            Reviewing expenses gives nobody workspace access or updates.
          </p>
          <ButtonLink
            variant="outline"
            size="sm"
            className="self-start"
            render={<Link href="/settings/expenses" />}
          >
            Expense settings
          </ButtonLink>
        </>
      )}
    </section>
  );
}

export function SupportResponsibilities({ assignment }: Props) {
  const { capabilities } = useMC();

  return capabilities.includes("expenses.manage_program") ? (
    <ExpenseReviewers assignment={assignment} />
  ) : null;
}
