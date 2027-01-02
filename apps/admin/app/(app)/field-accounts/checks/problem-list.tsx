"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { ItemGroup } from "@asym/ui/components/shadcn/item";
import { useRef } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";
import { ReadProblem } from "../read-problem";
import { useShowMore } from "../show-more";

import type { AccountChecks } from "./checks-api";
import type { IntegrityCase } from "@asym/api/field-accounts/checks/answer";

export function ProblemList({
  reading,
  labelledBy,
  none,
  children,
}: {
  reading: AccountChecks;
  labelledBy: string;
  none: string;
  children: (problem: IntegrityCase) => ReactNode;
}) {
  const items = useRef<HTMLDivElement>(null);
  const problems = reading.data?.pages.flatMap((page) => page.cases) ?? [];

  const showMore = useShowMore(items, problems.length, async () => {
    const more = await reading.fetchNextPage({ cancelRefetch: false });

    return more.isSuccess;
  });

  return (
    <>
      {problems.length > 0 ? (
        <ItemGroup
          ref={items}
          aria-labelledby={labelledBy}
          className="w-full gap-3"
        >
          {problems.map(children)}
        </ItemGroup>
      ) : (
        <p className="max-w-prose text-sm">{none}</p>
      )}
      {reading.isFetchNextPageError ? (
        <ReadProblem
          title="More problems couldn’t load"
          description="Check your connection, then use Show more to try again."
        />
      ) : null}
      {reading.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          disabled={reading.isFetching}
          focusableWhenDisabled
          aria-describedby={labelledBy}
          onClick={() => runDetached(showMore())}
        >
          Show more
        </Button>
      ) : null}
    </>
  );
}
