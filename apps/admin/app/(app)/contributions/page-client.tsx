"use client";

import {
  useRoutePathname as usePathname,
  useTenantRouter as useRouter,
} from "@asym/auth/tenant-navigation";
import { useMissionControlNeedsAttention } from "@asym/database/hooks";
import { readRefusalKind } from "@asym/database/load-failure";
import { BoneyardSkeleton } from "@asym/ui/components/boneyard-skeleton";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card } from "@asym/ui/components/shadcn/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { focusIsLost, focusOn, pageHeading } from "@asym/ui/hooks";
import { useQueryClient } from "@tanstack/react-query";
import { AlertCircle, RotateCw } from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";

import { ContributionsBoneyardFallback } from "./boneyard-fallback";
import { ContributionDetailOverlay } from "./contribution-detail-overlay";
import {
  INVALID_CONTRIBUTION_LINK_MESSAGE,
  invalidateContributionOperationQueries,
  isContributionGiftParam,
} from "./contribution-detail-query";
import { boneyardContributionsFixture, mockContributions } from "./data";
import { useContributionFreshness } from "./freshness-indicator";
import {
  ContributionsFundFilterBar,
  contributionFundHref,
  scopeContributionsToFund,
  useContributionFundScope,
} from "./fund-filter";
import { ContributionJumpToGifts, ContributionsMainBody } from "./main-body";
import { ParkedProviderWorkPanel } from "./needs-attention-panel";
import { RecurringCommitmentsPanel } from "./recurring-commitments-panel";
import type { MonthlyGiftsView } from "./recurring-commitments-panel";
import { useAdminContributions } from "./use-admin-contributions";
import { CONTRIBUTIONS_PAGE_META } from "../../../components/table-page-meta";
import { runDetached } from "../_lib/route-guards";

import type { Contribution } from "./types";
import type { OrganizationFundGiftsSelection } from "@asym/database/hooks";

/** When `"1"`, table data comes from `mockContributions` (local dev only). */
const USE_MOCK_CONTRIBUTIONS_UI =
  process.env.NEXT_PUBLIC_ADMIN_CONTRIBUTIONS_USE_MOCK === "1";

/** For a failure whose cause is unknown (a 500, a failed query). */
const LOAD_ERROR_NEXT_STEP =
  "Something went wrong while loading. Retry, or try again in a few minutes.";

/** Only when the request never reached the server. */
const NETWORK_ERROR_NEXT_STEP = "Check your connection, then retry.";

/**
 * Messages that only restate "loading failed" (the list route's and the
 * loader's fallbacks). They would echo the title, so the next step shows
 * instead; a specific server message is shown as is.
 */
const GENERIC_LOAD_ERROR =
  /^(could ?n[o']t|failed to|unable to) load (the )?contributions\.?$/i;

/** Messages browsers use when a request never reached the server. */
const NETWORK_FAILURE =
  /^(failed to fetch|load failed|network ?error( when attempting to fetch resource)?|network request failed)\.?$/i;

function describeLoadError(message: string | null): string {
  const trimmed = message?.trim() ?? "";

  if (NETWORK_FAILURE.test(trimmed)) {
    return NETWORK_ERROR_NEXT_STEP;
  }

  return trimmed && !GENERIC_LOAD_ERROR.test(trimmed)
    ? trimmed
    : LOAD_ERROR_NEXT_STEP;
}

function ContributionsLoadError({
  error,
  onRetry,
}: {
  error: Error | null;
  onRetry: () => void;
}) {
  const denied = readRefusalKind(error) === "forbidden";

  return (
    <Card role="alert">
      <Empty>
        <EmptyHeader>
          {/* Destructive tone tells a failed load from an empty list. */}
          <EmptyMedia variant="icon">
            <AlertCircle className="text-destructive" />
          </EmptyMedia>
          <EmptyTitle>
            <h2>
              {denied ? "Access required" : "Couldn't load contributions"}
            </h2>
          </EmptyTitle>
          <EmptyDescription>
            {denied
              ? "You don't have access to contributions with this account. Ask an administrator for access."
              : describeLoadError(error?.message ?? null)}
          </EmptyDescription>
        </EmptyHeader>
        {denied ? null : (
          <EmptyContent>
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              <RotateCw aria-hidden="true" />
              Retry loading contributions
            </Button>
          </EmptyContent>
        )}
      </Empty>
    </Card>
  );
}

type ContributionAccess = {
  canUseProviderActions?: boolean;
  canChooseOrganizationFunds?: boolean;
};

function monthlyGiftsView(value: string | null): MonthlyGiftsView | null {
  return value === "all" || value === "stopping" ? value : null;
}

export function ContributionsWorkspace({
  canUseProviderActions = false,
  canChooseOrganizationFunds = false,
  contributionsQuery,
  needsAttentionQuery,
  MainBody = ContributionsMainBody,
  Overlay = ContributionDetailOverlay,
}: ContributionAccess & {
  contributionsQuery: ReturnType<typeof useAdminContributions>;
  needsAttentionQuery: Pick<
    ReturnType<typeof useMissionControlNeedsAttention>,
    "data" | "isError" | "refetch"
  >;
  MainBody?: React.ComponentType<
    React.ComponentProps<typeof ContributionsMainBody>
  >;
  Overlay?: React.ComponentType<
    React.ComponentProps<typeof ContributionDetailOverlay>
  >;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const fundScope = useContributionFundScope(searchParams);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const jumpTargetRef = useRef<HTMLDivElement>(null);
  const giftParam = searchParams.get("gift");
  // Home links to one needs-attention kind with ?attention=<group key>.
  const attentionKeys = searchParams.getAll("attention").filter(Boolean);

  const selectedGiftParam = isContributionGiftParam(giftParam)
    ? giftParam
    : null;

  const hasInvalidGiftParam = giftParam !== null && selectedGiftParam === null;

  const [giftSelection, setGiftSelection] = useState({
    giftParam,
    donationId: selectedGiftParam,
  });

  if (giftSelection.giftParam !== giftParam) {
    setGiftSelection({ giftParam, donationId: selectedGiftParam });
  }

  const selectedDonationId =
    giftSelection.giftParam === giftParam
      ? giftSelection.donationId
      : selectedGiftParam;

  const { markFreshness, showFreshness } = useContributionFreshness();
  const openerElementRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let cleanup: (() => void) | undefined;

    if (!selectedDonationId && openerElementRef.current) {
      // Wait for the sheet to close before returning focus, so its
      // focus-trap cleanup cannot clobber the opener (ADR-CD-023).
      const opener = openerElementRef.current;
      openerElementRef.current = null;
      const timeout = window.setTimeout(() => opener.focus(), 0);
      cleanup = () => window.clearTimeout(timeout);
    }

    return cleanup;
  }, [selectedDonationId]);

  /**
   * Bulk receipt batches change receipt state for many rows at once; refresh
   * the shared queries (ADR-CD-032) and surface the same quiet freshness
   * indicator single-row actions use.
   */
  const handleBulkReceiptSuccess = useCallback(() => {
    runDetached(invalidateContributionOperationQueries(queryClient));
    markFreshness();
  }, [markFreshness, queryClient]);

  const openGift = useCallback(
    (donationId: string) => {
      // Smart close (ADR-CD-023): remember the opener so closing the detail
      // overlay can restore focus to it.
      openerElementRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setGiftSelection({ giftParam, donationId });
      const params = new URLSearchParams(searchParams.toString());
      params.set("gift", donationId);
      router.push(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [giftParam, pathname, router, searchParams],
  );

  const changeFundSelection = useCallback(
    (selection: OrganizationFundGiftsSelection | null) => {
      router.replace(contributionFundHref(pathname, searchParams, selection), {
        scroll: false,
      });
    },
    [pathname, router, searchParams],
  );

  const changeMonthlyGiftsView = useCallback(
    (view: MonthlyGiftsView | null) => {
      const params = new URLSearchParams(searchParams.toString());

      if (view) {
        params.set("monthlyGifts", view);
      } else {
        params.delete("monthlyGifts");
      }

      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, {
        scroll: false,
      });
    },
    [pathname, router, searchParams],
  );

  const parkedLinked = searchParams.get("parked") === "open";

  const closeParkedPayments = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("parked");
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }, [pathname, router, searchParams]);

  const handleSelectContribution = useCallback(
    (contribution: Contribution) => openGift(contribution.id),
    [openGift],
  );

  const closeGift = useCallback(() => {
    setGiftSelection({ giftParam, donationId: null });
    // Smart close removes only the gift selection from route state; filters,
    // search, and the rest of the workspace stay untouched (ADR-CD-023).
    const params = new URLSearchParams(searchParams.toString());
    params.delete("gift");
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }, [giftParam, pathname, router, searchParams]);

  useEffect(() => {
    if (!hasInvalidGiftParam) {
      return;
    }

    // The fixed id keeps a re-render from stacking a second toast.
    toast.error(INVALID_CONTRIBUTION_LINK_MESSAGE, {
      id: "invalid-contribution-link",
    });
    const params = new URLSearchParams(searchParams.toString());
    params.delete("gift");
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }, [hasInvalidGiftParam, pathname, router, searchParams]);

  const isError = contributionsQuery.isError;
  const mainBodyHidden = isError || fundScope.isError;
  const wasMainBodyHiddenRef = useRef(mainBodyHidden);

  useLayoutEffect(() => {
    const becameHidden = !wasMainBodyHiddenRef.current && mainBodyHidden;
    wasMainBodyHiddenRef.current = mainBodyHidden;

    if (becameHidden && focusIsLost()) {
      const workspace = workspaceRef.current;

      focusOn(
        workspace?.querySelector<HTMLElement>(
          'section[aria-label="Fund filter"]',
        ) ?? pageHeading(workspace),
      );
    }
  }, [mainBodyHidden]);

  const isPagePending = contributionsQuery.isPending || fundScope.isLoading;

  let rawContributionRows: Contribution[] = [];

  if (!isError) {
    rawContributionRows = USE_MOCK_CONTRIBUTIONS_UI
      ? mockContributions
      : (contributionsQuery.data ?? []);
  }

  const contributionRows = scopeContributionsToFund(
    rawContributionRows,
    fundScope,
  );

  // The server leaves retired kinds (CRM posting) out of Needs Attention;
  // their old failures stay on each gift as history only.
  const needsAttentionGroups = isError
    ? []
    : (needsAttentionQuery.data?.groups ?? []);

  // Read on its own: a failed check must not pass for "nothing needs
  // attention". A failed gifts load already replaces the whole workspace.
  const needsAttentionFailed = !isError && needsAttentionQuery.isError;

  const isLoadingOlder =
    !USE_MOCK_CONTRIBUTIONS_UI && contributionsQuery.isLoadingOlder;

  const loadIssue = USE_MOCK_CONTRIBUTIONS_UI
    ? null
    : (contributionsQuery.loadIssue ?? null);

  const jumpWithFundChoice =
    canChooseOrganizationFunds &&
    !fundScope.selection &&
    !isPagePending &&
    contributionRows.length > 0;

  return (
    <PageShell
      title={CONTRIBUTIONS_PAGE_META.title}
      description={CONTRIBUTIONS_PAGE_META.description}
      density={CONTRIBUTIONS_PAGE_META.density}
    >
      <div
        ref={workspaceRef}
        data-testid="mc-contributions-live"
        className="flex flex-col gap-1 md:gap-6"
      >
        <div className="flex flex-wrap gap-x-2 gap-y-1 empty:hidden has-aria-expanded:flex-col md:contents">
          {canUseProviderActions ? (
            <ParkedProviderWorkPanel
              linked={parkedLinked}
              onClose={closeParkedPayments}
            />
          ) : null}
          {parkedLinked && !canUseProviderActions ? (
            <p role="status" className="text-sm text-muted-foreground">
              Your role can&apos;t review parked payments. Ask an administrator
              of your organization.
            </p>
          ) : null}
          {USE_MOCK_CONTRIBUTIONS_UI ? null : (
            <RecurringCommitmentsPanel
              view={monthlyGiftsView(searchParams.get("monthlyGifts"))}
              onViewChange={changeMonthlyGiftsView}
            />
          )}
        </div>
        {isError ? (
          <ContributionsLoadError
            error={contributionsQuery.error}
            onRetry={() => {
              runDetached(contributionsQuery.refetch());
            }}
          />
        ) : (
          <div
            className={
              jumpWithFundChoice
                ? "flex flex-wrap gap-x-2 gap-y-1 pb-3 md:contents"
                : "contents"
            }
          >
            <ContributionsFundFilterBar
              scope={fundScope}
              shownCount={contributionRows.length}
              canChooseOrganizationFunds={canChooseOrganizationFunds}
              onChange={changeFundSelection}
            />
            {jumpWithFundChoice ? (
              <ContributionJumpToGifts targetRef={jumpTargetRef} />
            ) : null}
          </div>
        )}
        {mainBodyHidden ? null : (
          <BoneyardSkeleton
            name="admin-contributions-content"
            loading={isPagePending}
            fallback={<ContributionsBoneyardFallback />}
            fixture={
              <MainBody
                data={boneyardContributionsFixture}
                isLoading={false}
                onSelectContribution={handleSelectContribution}
                needsAttentionGroups={[]}
              />
            }
            snapshotConfig={{
              excludeSelectors: ["[data-no-skeleton]", "svg.lucide", "svg"],
              excludeTags: ["footer"],
            }}
          >
            <MainBody
              data={contributionRows}
              canUseProviderActions={canUseProviderActions}
              hasFundGifts={(fundScope.gifts?.giftCount ?? 0) > 0}
              fundRefreshFailed={fundScope.refreshError !== null}
              onRetryFundRefresh={
                fundScope.selection
                  ? () => {
                      runDetached(fundScope.onRefresh());
                    }
                  : undefined
              }
              isLoading={isPagePending}
              isLoadingOlder={isLoadingOlder}
              loadIssue={loadIssue}
              needsAttentionGroups={needsAttentionGroups}
              needsAttentionHasMore={needsAttentionQuery.data?.hasMore === true}
              needsAttentionFailed={needsAttentionFailed}
              onRetryNeedsAttention={() => {
                runDetached(needsAttentionQuery.refetch());
              }}
              showFreshness={showFreshness}
              onRefresh={() => {
                runDetached(contributionsQuery.refetch());
              }}
              onSelectContribution={handleSelectContribution}
              onOpenContributionById={openGift}
              onBulkReceiptSuccess={handleBulkReceiptSuccess}
              initialNeedsAttentionKeys={attentionKeys}
              externalJumpTargetRef={
                jumpWithFundChoice ? jumpTargetRef : undefined
              }
            />
          </BoneyardSkeleton>
        )}

        <Overlay
          donationId={selectedDonationId}
          sourceSurface="contribution_hub"
          onClose={closeGift}
          onActionSuccess={markFreshness}
        />
      </div>
    </PageShell>
  );
}

type ContributionPageProps = ContributionAccess &
  Pick<
    React.ComponentProps<typeof ContributionsWorkspace>,
    "MainBody" | "Overlay"
  >;

export function ContributionsPageContent(props: ContributionPageProps) {
  const contributionsQuery = useAdminContributions();
  const needsAttentionQuery = useMissionControlNeedsAttention();

  return (
    <ContributionsWorkspace
      {...props}
      contributionsQuery={contributionsQuery}
      needsAttentionQuery={needsAttentionQuery}
    />
  );
}

export default function ContributionsPage(props: ContributionAccess) {
  return <ContributionsPageContent {...props} />;
}
