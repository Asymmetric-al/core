"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useCallback, useRef } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";
import {
  ACCOUNTING_QUERY_KEY,
  isNoAccess,
  loadAccounting,
} from "../accounting-api";
import { ACCOUNTING_BLOCKS, NoAccess } from "../doorway-states";
import { ReadingFailed } from "../reading-failed";
import { payoutsHref, readAddress } from "./payout-address";
import { PayoutDetail } from "./payout-detail";
import { PayoutList } from "./payout-list";

const ACCOUNTING = { href: "/accounting", words: "Back to Accounting" };

function Shell({
  back = ACCOUNTING,
  children,
}: {
  back?: { href: string; words: string };
  children: ReactNode;
}) {
  return (
    <PageShell
      title="Payouts"
      description="What each payout from your payment processor is made of, and what your bank shows near its day. Nothing here changes a gift or your books."
      density="compact"
      breadcrumbs={
        <ButtonLink
          variant="outline"
          size="sm"
          render={<Link href={back.href} />}
        >
          {back.words}
        </ButtonLink>
      }
    >
      {children}
    </PageShell>
  );
}

export function PayoutsLoading() {
  return (
    <Shell>
      <div role="status" aria-label="Loading your payouts">
        <Skeleton className="h-96 rounded-lg" />
      </div>
    </Shell>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Alert role="note">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

function useHeadingOfNextView() {
  const arrived = useRef(false);

  return useCallback((heading: HTMLHeadingElement | null) => {
    if (!heading) {
      return;
    }

    if (arrived.current) {
      heading.focus();
    }

    arrived.current = true;
  }, []);
}

function PayoutsContent() {
  const { entity, payout } = readAddress(
    new URLSearchParams(useSearchParams()),
  );

  const headingRef = useHeadingOfNextView();

  const { data, error, refetch } = useQuery({
    queryKey: ACCOUNTING_QUERY_KEY,
    queryFn: ({ signal }) => loadAccounting(signal),
    retry: false,
  });

  if (isNoAccess(error)) {
    return <NoAccess />;
  }

  if (!data) {
    return error ? (
      <Shell>
        <ReadingFailed
          title="Accounting couldn’t load"
          onRetry={() => runDetached(refetch())}
        />
      </Shell>
    ) : (
      <PayoutsLoading />
    );
  }

  if (data.state === "blocked") {
    const { title, description } = ACCOUNTING_BLOCKS[data.reason];

    return (
      <Shell>
        <Notice title={title}>{description}</Notice>
      </Shell>
    );
  }

  const legalEntityId = data.doorway.legalEntity.id;
  const list = payoutsHref({ entity: legalEntityId });

  if (entity !== null && entity !== legalEntityId) {
    return (
      <Shell>
        <Notice title="These payouts aren’t in your organization">
          <p>The address names a legal entity you can’t open here.</p>
          <ButtonLink variant="outline" size="sm" render={<Link href={list} />}>
            Show your payouts
          </ButtonLink>
        </Notice>
      </Shell>
    );
  }

  return payout === null ? (
    <Shell>
      <PayoutList legalEntityId={legalEntityId} headingRef={headingRef} />
    </Shell>
  ) : (
    <Shell back={{ href: list, words: "All payouts" }}>
      <PayoutDetail
        key={payout}
        legalEntityId={legalEntityId}
        payoutId={payout}
        headingRef={headingRef}
      />
    </Shell>
  );
}

export default function PayoutsPage() {
  const { capabilities } = useMC();

  return capabilities.includes("accounting.view") ? (
    <PayoutsContent />
  ) : (
    <NoAccess />
  );
}
