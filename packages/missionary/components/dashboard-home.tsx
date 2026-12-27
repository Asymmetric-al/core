"use client";

import { retryClientAuthState } from "@asym/auth/client-session";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useDocumentScope } from "@asym/database/document-scope";
import {
  useMissionaryPortalSnapshot,
  usePendingFollowRequestCount,
} from "@asym/database/hooks";
import { readKeptLoad } from "@asym/database/load-failure";
import { isWorkerRecordNotSetUpError } from "@asym/database/worker-record-state";
import {
  useAuth,
  useDonationMetrics,
  useLocaleFormat,
  useTaskCounts,
} from "@asym/lib/hooks";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import { PageHeader } from "@asym/ui/components/page-header";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  focusOn,
  pageHeading,
  useFocusHandoff,
  useLoadRetry,
} from "@asym/ui/hooks";
import { PenLine, UserPlus } from "lucide-react";
import * as React from "react";

import { buildMissionaryDashboardView } from "./dashboard-view";
import { GivingBreakdownChartContent } from "./giving-breakdown-chart";
import {
  LatestUpdatesCard,
  LoadOrRetry,
  NeedsYouCard,
  RecentGiftsCard,
  SupportCard,
} from "./home/home-cards";
import { buildNeedsYou, recentGifts } from "./home/home-model";
import { supportNotIncluded } from "./money-units";
import {
  WorkerRecordNotSetUp,
  WorkerRecordStatus,
} from "./worker-record-not-set-up";

const SHORT_DAY: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
};

interface DashboardHomeProps {
  missionaryId?: string;
  /** Inserted directly under the page header. */
  belowHeaderSlot?: React.ReactNode;
}

type HomePortal = Pick<DashboardHomeProps, "belowHeaderSlot"> & {
  portalQuery: ReturnType<typeof useMissionaryPortalSnapshot>;
};

function firstName(displayName: string | undefined) {
  return displayName?.trim().split(/\s+/)[0] ?? "";
}

function HomeActions() {
  return (
    <>
      <Link
        href="/donors?add=1"
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        <UserPlus data-icon="inline-start" aria-hidden />
        Add partner
      </Link>
      <Link href="/feed" className={buttonVariants({ size: "sm" })}>
        <PenLine data-icon="inline-start" aria-hidden />
        Write an update
      </Link>
    </>
  );
}

/** The same frame and header as the other missionary pages. */
function HomeFrame({
  title,
  description,
  notSetUp,
  quiet = false,
  children,
}: {
  title: string;
  description: string;
  notSetUp: boolean;
  quiet?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-6 pb-20">
      <WorkerRecordStatus notSetUp={notSetUp} quiet={quiet} />
      <PageHeader
        title={title}
        description={notSetUp ? undefined : description}
        className="sm:flex-col sm:items-start lg:flex-row lg:items-end"
      >
        {notSetUp ? null : <HomeActions />}
      </PageHeader>
      {children}
    </div>
  );
}

function useHomeMetrics(
  missionaryId: string,
  sessionLoading: boolean,
  retrySession?: () => Promise<void>,
) {
  const metrics = useDonationMetrics(missionaryId);

  return {
    ...metrics,
    isLoading: missionaryId ? metrics.isLoading : sessionLoading,
    failed: missionaryId ? Boolean(metrics.error) : !sessionLoading,
    retry: missionaryId ? metrics.retry : retrySession,
  };
}

function commitmentLineText({
  metrics,
  committedCents,
  committedCurrency,
  commitmentsFailed,
  noCommitments,
}: {
  metrics: ReturnType<typeof useHomeMetrics>;
  committedCents: number | null;
  committedCurrency: string | null;
  commitmentsFailed: boolean;
  noCommitments: boolean;
}) {
  if (commitmentsFailed) {
    return "We couldn’t load what partners have committed, so there’s no commitment line.";
  }

  if (
    noCommitments ||
    !metrics.currency ||
    !metrics.monthlyBreakdown.some((month) => month.total > 0)
  ) {
    return null;
  }

  return metrics.currency === committedCurrency &&
    committedCents !== null &&
    committedCents > 0
    ? "The dashed line is what partners have committed each month right now."
    : "A commitment line is shown only when its currency matches these gifts.";
}

function GivingTrendCard(props: Parameters<typeof commitmentLineText>[0]) {
  const { metrics, commitmentsFailed, noCommitments } = props;
  const nothingToCompare = commitmentsFailed || noCommitments;
  const titleId = React.useId();

  return (
    <Card role="region" aria-labelledby={titleId}>
      <CardHeader>
        <CardTitle>
          <h2 id={titleId}>Giving by month</h2>
        </CardTitle>
        <CardDescription className="col-span-full">
          {["The last 13 months.", commitmentLineText(props)]
            .filter(Boolean)
            .join(" ")}
        </CardDescription>
        <CardAction className="-mt-1.5">
          <Link
            href="/analytics"
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            Analytics
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent>
        <LoadOrRetry
          failed={metrics.failed}
          loading={metrics.isLoading}
          message={
            metrics.retry
              ? "We couldn’t load your giving chart."
              : "Your giving chart is unavailable in this account."
          }
          onRetry={metrics.retry}
        >
          <GivingBreakdownChartContent
            metrics={metrics}
            committedCents={nothingToCompare ? undefined : props.committedCents}
            committedCurrency={
              nothingToCompare ? undefined : props.committedCurrency
            }
          />
        </LoadOrRetry>
      </CardContent>
    </Card>
  );
}

function DashboardHomeContent({
  missionaryId,
  sessionLoading = false,
  retrySession,
  portalQuery,
  belowHeaderSlot,
}: HomePortal & {
  /** Empty until the signed-in missionary is known. */
  missionaryId: string;
  sessionLoading?: boolean;
  retrySession?: () => Promise<void>;
}) {
  const followRequests = usePendingFollowRequestCount();
  const tasks = useTaskCounts();
  const metrics = useHomeMetrics(missionaryId, sessionLoading, retrySession);
  const localeFormat = useLocaleFormat();
  const { data: snapshot, loadError, refreshError } = readKeptLoad(portalQuery);
  const name = firstName(snapshot?.profile?.displayName);
  const title = name ? `Welcome back, ${name}` : "Welcome back";
  const description = "Here’s what needs you and how your support is doing.";

  // Offline, a load with nothing cached waits for the connection: pending
  // and paused, not `isLoading`. It has not answered, so it still loads.
  const portalLoading =
    portalQuery.isLoading || (portalQuery.isPending && portalQuery.isPaused);

  const notSetUp =
    isWorkerRecordNotSetUpError(portalQuery.error) ||
    isWorkerRecordNotSetUpError(metrics.error) ||
    isWorkerRecordNotSetUpError(followRequests.error) ||
    tasks === "not_set_up";

  const retryPortal = () => portalQuery.refetch({ cancelRefetch: false });
  const portalRetryButton = React.useRef<HTMLButtonElement>(null);

  const { failureView, ...portalRetry } = useLoadRetry({
    retryRef: portalRetryButton,
    error: loadError,
    loading: portalLoading,
    onRetry: retryPortal,
    landing: pageHeading,
  });

  const { failureView: refreshView, ...refreshRetry } = useLoadRetry({
    error: refreshError,
    loading: portalQuery.isFetching || portalQuery.isPaused,
    onRetry: retryPortal,
    landing: pageHeading,
  });

  const [inUse, setInUse] = React.useState(false);

  if (!inUse && !notSetUp && (!portalLoading || portalRetry.retrying)) {
    setInUse(true);
  }

  if (notSetUp) {
    return (
      <HomeFrame title={title} description={description} notSetUp quiet={inUse}>
        <div className="section-gap">
          {belowHeaderSlot}
          <WorkerRecordNotSetUp focusOnMount={inUse} />
        </div>
      </HomeFrame>
    );
  }

  if (portalLoading && !portalRetry.retrying) {
    return (
      <HomeFrame title={title} description={description} notSetUp={false}>
        <div className="section-gap">
          {belowHeaderSlot}
          <div
            className="grid gap-4 lg:grid-cols-12"
            role="group"
            aria-busy="true"
            aria-label="Loading your home page"
          >
            <Skeleton className="h-64 rounded-xl lg:col-span-7" />
            <Skeleton className="h-64 rounded-xl lg:col-span-5" />
            <Skeleton className="h-80 rounded-xl lg:col-span-7" />
            <Skeleton className="h-80 rounded-xl lg:col-span-5" />
          </div>
        </div>
      </HomeFrame>
    );
  }

  if (portalRetry.error) {
    return (
      <HomeFrame title={title} description={description} notSetUp={false}>
        <div className="section-gap">
          {belowHeaderSlot}
          <Card ref={failureView}>
            <CardContent className="flex flex-col items-start gap-3">
              <p
                key={portalRetry.failedRetries}
                role="alert"
                className="text-sm font-medium text-foreground"
              >
                We couldn’t load your home page.
              </p>
              <Button
                ref={portalRetryButton}
                variant="outline"
                size="sm"
                disabled={portalRetry.retrying}
                focusableWhenDisabled
                onClick={portalRetry.retry}
              >
                {portalRetry.retrying ? "Trying again…" : "Try again"}
              </Button>
            </CardContent>
          </Card>
        </div>
      </HomeFrame>
    );
  }

  const { support } = buildMissionaryDashboardView(snapshot);
  const committedCents = support?.monthlyCommittedCents ?? null;
  const committedCurrency = support?.monthlyCommittedCurrency ?? null;
  const commitmentsFailed = snapshot?.support?.monthlyPartnerCount === null;

  const noCommitments =
    snapshot?.support?.monthlyPartnerCount === 0 &&
    committedCents === null &&
    committedCurrency === null;

  const formatDay = (value: string) =>
    localeFormat.formatDate(value, SHORT_DAY);

  const needsYou = buildNeedsYou({
    snapshot,
    tasks,
    followRequestCount: followRequests.error
      ? null
      : (followRequests.data ?? 0),
    formatDay,
  });

  const urgent = needsYou.some((item) => item.tone === "urgent");

  const followRequestsLoading =
    followRequests.isLoading ||
    (followRequests.isPending && followRequests.isPaused);

  const needsYouCard = (
    <div className="min-w-0 lg:col-span-5 lg:col-start-8 lg:row-start-1">
      <NeedsYouCard
        items={needsYou}
        tasks={tasks}
        checkingFollowRequests={followRequestsLoading}
      />
    </div>
  );

  return (
    <HomeFrame title={title} description={description} notSetUp={false}>
      <div className="section-gap">
        {belowHeaderSlot}
        {refreshError ? (
          <div ref={refreshView}>
            <DataGridRefreshNotice
              className="px-0"
              error={{
                title: "We couldn’t refresh your home page.",
                message: "The information shown here may be out of date.",
                onRetry: refreshRetry.retry,
                retryLabel: refreshRetry.retrying ? "Trying again…" : "Retry",
              }}
            />
          </div>
        ) : null}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* On phones, urgent work is read before the totals. Wide screens
              place each card explicitly, so source order only sets reading
              order. */}
          {urgent ? needsYouCard : null}
          <div className="min-w-0 lg:col-span-7 lg:col-start-1 lg:row-start-1">
            <SupportCard
              committedCents={committedCents}
              goalCents={support?.goalCents ?? null}
              goalCurrency={support?.goalCurrency ?? null}
              committedCurrency={committedCurrency}
              metricsCurrency={metrics.currency}
              metricsNoGifts={metrics.noGifts}
              thisMonthCents={metrics.thisMonth.total}
              lastMonthCents={metrics.lastMonth.total}
              yearCents={metrics.yearToDate.total}
              monthlyPartners={
                snapshot?.support?.monthlyPartnerCount ?? undefined
              }
              commitmentsFailed={commitmentsFailed}
              onRetryCommitments={retryPortal}
              notIncluded={supportNotIncluded(snapshot?.support)}
              metricsLoading={metrics.isLoading}
              metricsFailed={metrics.failed}
              onRetryMetrics={metrics.retry}
            />
          </div>
          {urgent ? null : needsYouCard}
          <div className="min-w-0 lg:col-span-5 lg:col-start-8 lg:row-start-2">
            <RecentGiftsCard
              gifts={recentGifts(snapshot)}
              failed={snapshot?.recentGifts === null}
              onRetry={retryPortal}
              formatDay={formatDay}
            />
          </div>
          <div className="min-w-0 lg:col-span-7 lg:col-start-1 lg:row-start-2">
            <GivingTrendCard
              metrics={metrics}
              committedCents={committedCents}
              committedCurrency={committedCurrency}
              commitmentsFailed={commitmentsFailed}
              noCommitments={noCommitments}
            />
          </div>
        </div>
        <LatestUpdatesCard
          updates={snapshot?.ministryUpdates ?? []}
          failed={snapshot?.ministryUpdates === null}
          onRetry={retryPortal}
          formatDay={formatDay}
        />
      </div>
    </HomeFrame>
  );
}

function DashboardHomeWithAuth({ portalQuery, belowHeaderSlot }: HomePortal) {
  const { user, profile, loading, readFailed } = useAuth();
  const scope = useDocumentScope();
  const portalProfileId = portalQuery.data?.profile?.id;

  const withdrawn =
    !loading &&
    !readFailed &&
    (!user ||
      Boolean(scope && scope.userId !== user.id) ||
      Boolean(profile && profile.user_id !== user.id) ||
      Boolean(profile && portalProfileId && profile.id !== portalProfileId));

  const homeHandoff = useFocusHandoff(
    (from) => !withdrawn || focusOn(pageHeading(from)),
  );

  if (withdrawn) {
    return (
      <>
        <PageHeader title="Home" />
        <p role="alert">Your home page is unavailable in this account.</p>
      </>
    );
  }

  return (
    <div ref={homeHandoff} className="contents">
      <DashboardHomeContent
        portalQuery={portalQuery}
        missionaryId={loading ? "" : (profile?.id ?? "")}
        sessionLoading={loading}
        retrySession={readFailed ? retryClientAuthState : undefined}
        belowHeaderSlot={belowHeaderSlot}
      />
    </div>
  );
}

export const DashboardHome: React.FC<DashboardHomeProps> = ({
  missionaryId,
  belowHeaderSlot,
}) => {
  const portalQuery = useMissionaryPortalSnapshot();

  if (missionaryId) {
    return (
      <DashboardHomeContent
        portalQuery={portalQuery}
        missionaryId={missionaryId}
        belowHeaderSlot={belowHeaderSlot}
      />
    );
  }

  return (
    <DashboardHomeWithAuth
      portalQuery={portalQuery}
      belowHeaderSlot={belowHeaderSlot}
    />
  );
};
