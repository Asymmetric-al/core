"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { Button } from "@asym/ui/components/shadcn/button";
import { useQuery } from "@tanstack/react-query";

import { runDetached } from "../_lib/route-guards";
import { ENTRIES_QUERY_KEY } from "./accounting-api";
import { inDollars } from "./amounts";
import { loadLoans, loanAnchor } from "./transfers-api";

export default function FundLoanNotice({
  entity,
  fundId,
}: {
  entity: string;
  fundId: string;
}) {
  const { capabilities } = useMC();
  const canRead = capabilities.includes("accounting.view");

  const { data, isError, refetch, isFetching } = useQuery({
    queryKey: [...ENTRIES_QUERY_KEY, "loans", entity],
    queryFn: ({ signal }) => loadLoans(entity, signal),
    enabled: canRead,
    retry: false,
  });

  if (!canRead) {
    return null;
  }

  if (isError || (data && data.legalEntityId !== entity)) {
    return (
      <li>
        We couldn&apos;t check for open loans.{" "}
        <Button
          type="button"
          variant="link"
          disabled={isFetching}
          onClick={() => runDetached(refetch())}
        >
          Try again
        </Button>
      </li>
    );
  }

  if (!data) {
    return null;
  }

  return data.loans
    .filter(
      (loan) =>
        loan.openCents > 0 &&
        (loan.lenderId === fundId || loan.borrowerId === fundId),
    )
    .map((loan) => (
      <li key={loan.loanId}>
        {inDollars(loan.openCents)} will still be due on the{" "}
        <Link
          className="underline underline-offset-2"
          href={`/accounting#${loanAnchor(loan.loanId)}`}
        >
          {loan.borrowerId === fundId
            ? `loan from ${loan.lender}`
            : `loan to ${loan.borrower}`}
        </Link>{" "}
        after closing.
      </li>
    ));
}
