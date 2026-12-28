"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { AlertTriangle } from "lucide-react";

import { RereadFailed } from "./worker-display";
import { workersHref } from "./worker-view";
import type { FundName, Worker } from "./workers-api";

const FUNDS_CAPABILITY = "contributions.manage_settings";

const VISIBILITY_LABELS: Record<FundName["visibility"], string> = {
  listed: "Listed publicly",
  direct_link_only: "Direct link only",
  hidden: "Hidden",
};

const LINK_STYLE =
  "rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring";

const WORKER_LINK_STYLE = `${LINK_STYLE} inline-flex min-h-6 items-center pointer-coarse:min-h-11 pointer-coarse:min-w-11`;

function placeOf({ inName, inPublicNote }: FundName) {
  if (inName && inPublicNote) {
    return "In the name and the public note";
  }

  return inName ? "In the name" : "In the public note";
}

export function FundNamesCheckFailed({
  stale,
  onRetry,
}: {
  stale: boolean;
  onRetry: () => void;
}) {
  if (stale) {
    return (
      <RereadFailed
        title="Couldn’t check the fund names again"
        onRetry={onRetry}
      />
    );
  }

  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      <span>Fund names could not be checked.</span>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

export function FundNamesSummary({ count }: { count: number }) {
  const one = count === 1;

  return (
    <Alert variant="warning" role="status">
      <AlertTriangle aria-hidden="true" />
      <AlertTitle>
        {one ? "1 fund shows" : `${count} funds show`} a worker’s withheld name
      </AlertTitle>
      <AlertDescription>
        <Link href={workersHref("funds")} className={LINK_STYLE}>
          {one ? "Show this fund" : "Show these funds"}
        </Link>
      </AlertDescription>
    </Alert>
  );
}

export function FundNamesList({
  funds,
  workers,
}: {
  funds: FundName[];
  workers: Worker[];
}) {
  const { capabilities } = useMC();

  const names = new Map(
    workers.map((worker) => [worker.assignmentId, worker.displayName]),
  );

  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-prose text-sm text-muted-foreground">
        These funds show the withheld name of a worker in the fund’s name or
        public note. Staff and donors see it. The public sees it too when the
        fund is listed or has a direct link.{" "}
        {capabilities.includes(FUNDS_CAPABILITY) ? (
          <>
            Change the name or the note in{" "}
            <Link href="/settings/funds" className={LINK_STYLE}>
              Funds
            </Link>
            .
          </>
        ) : (
          "Ask someone who manages funds to change the name or the note."
        )}{" "}
        A purpose-restricted fund that has received a gift keeps its name. Close
        it and open another.
      </p>
      <ItemGroup
        aria-label="Funds that show a worker’s withheld name"
        className="gap-2"
      >
        {funds.map((fund) => (
          <Item key={fund.id} role="listitem" size="sm" variant="outline">
            <ItemContent className="min-w-0 gap-2">
              <ItemTitle className="max-w-full">
                <span className="wrap-anywhere">{fund.name}</span>
              </ItemTitle>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge variant="outline">
                  {fund.isActive
                    ? VISIBILITY_LABELS[fund.visibility]
                    : "Closed"}
                </Badge>
                <span className="wrap-anywhere">Code: {fund.code}</span>
                <span>{placeOf(fund)}</span>
                {fund.assignmentIds.map((id) => (
                  <Link
                    key={id}
                    href={workersHref("all", id)}
                    className={WORKER_LINK_STYLE}
                  >
                    {names.get(id) ?? "Open worker"}
                  </Link>
                ))}
              </div>
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
    </div>
  );
}
