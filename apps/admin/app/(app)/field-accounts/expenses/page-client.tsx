"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Button } from "@asym/ui/components/shadcn/button";
import { ItemGroup } from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { RefreshCw } from "lucide-react";
import { notFound } from "next/navigation";
import { useRef, useState } from "react";

import { runDetached } from "../../_lib/route-guards";
import { isNoAccess } from "../field-accounts-api";
import { ReadProblem } from "../read-problem";
import { useShowMore } from "../show-more";
import { SubmittedExpenseItem } from "./submitted-expense";
import { useSubmittedExpenses } from "./submitted-expenses-api";

const RETRY =
  "The last reading may be out of date. Use Refresh before you decide.";

function checkingExpenses(query: ReturnType<typeof useSubmittedExpenses>) {
  if (query.isPaused) {
    return "Waiting for a connection to check the expenses.";
  }

  return query.isRefetching ? "Checking for changes…" : null;
}

function SubmittedExpenses() {
  const items = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState({ words: "", count: 0 });
  const query = useSubmittedExpenses();
  const loading = query.isPending || !query.isFetchedAfterMount;
  const data = loading ? undefined : query.data;
  const checking = checkingExpenses(query);
  const hold = checking ?? (query.isRefetchError ? RETRY : null);
  const expenses = data?.pages.flatMap((page) => page.expenses) ?? [];

  const showMore = useShowMore(items, expenses.length, async () => {
    const checked = await query.refetch({ cancelRefetch: false });

    if (
      !checked.isSuccess ||
      !checked.data.pages.at(-1)?.hasMore ||
      !items.current
    ) {
      return false;
    }

    const more = await query.fetchNextPage({ cancelRefetch: false });

    return more.isSuccess && more.data.pages.length > checked.data.pages.length;
  });

  if (isNoAccess(query.error)) {
    notFound();
  }

  return (
    <PageShell
      title="Submitted expenses"
      description="What people paid for their work and sent to be reviewed, newest first."
      density="compact"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setNotice(({ count }) => ({ words: "", count }));
            runDetached(query.refetch());
          }}
          disabled={query.isFetching}
          focusableWhenDisabled
        >
          <RefreshCw aria-hidden="true" />
          Refresh
        </Button>
      }
    >
      <div className="flex max-w-3xl flex-col items-start gap-6">
        <div className="flex flex-col gap-2">
          <p className="max-w-prose text-sm">
            You decide about the expenses that were sent to you. An approval
            pays nothing: finance hands over what is owed and records its
            payment. Back to{" "}
            <Link
              href="/field-accounts"
              className="underline underline-offset-4"
            >
              Field Accounts
            </Link>
            .
          </p>
          <p role="status" className="text-sm font-medium">
            <span key={notice.count}>{notice.words}</span>
          </p>
        </div>
        {checking && (!loading || query.isPaused) ? (
          <p role="status">{checking}</p>
        ) : null}
        {loading && !query.isPaused ? (
          <div role="status" className="w-full">
            <span className="sr-only">Loading the expenses</span>
            <Skeleton className="h-40 rounded-lg" />
          </div>
        ) : null}
        {query.isLoadingError ? (
          <ReadProblem
            title="The expenses couldn’t load"
            description="Check your connection, then use Refresh to try again."
          />
        ) : null}
        {query.isRefetchError && !checking ? (
          <ReadProblem
            warning
            title="Couldn’t refresh the expenses"
            description={RETRY}
          />
        ) : null}
        {data && !hold && expenses.length === 0 ? (
          <p className="text-muted-foreground">Nobody has sent one yet.</p>
        ) : null}
        {expenses.length > 0 ? (
          <ItemGroup
            ref={items}
            aria-label="Submitted expenses"
            className="gap-2"
          >
            {expenses.map((expense) => (
              <SubmittedExpenseItem
                key={expense.claimId}
                expense={expense}
                reviewHold={hold}
                onDecided={(words) =>
                  setNotice(({ count }) => ({ words, count: count + 1 }))
                }
              />
            ))}
          </ItemGroup>
        ) : null}
        {query.isFetchNextPageError ? (
          <ReadProblem
            title="The next expenses couldn’t load"
            description="Check your connection, then show more again."
          />
        ) : null}
        {data && !hold && query.hasNextPage ? (
          <Button
            variant="outline"
            size="sm"
            disabled={query.isFetching}
            focusableWhenDisabled
            onClick={() => runDetached(showMore())}
          >
            Show more expenses
          </Button>
        ) : null}
      </div>
    </PageShell>
  );
}

export default function SubmittedExpensesPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("expenses.review")) {
    notFound();
  }

  return <SubmittedExpenses />;
}
