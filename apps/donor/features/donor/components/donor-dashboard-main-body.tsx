"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  mapToRecentUpdate,
  useDonorFeedPosts,
  useDonorPortalSnapshot,
  useDonorRecurring,
  useDonorWallet,
} from "@asym/database/hooks";
import type { DonorPortalSnapshot } from "@asym/database/hooks";
import { readLoadFailure, readRefusalKind } from "@asym/database/load-failure";
import { calendarStart, useCalendarNow } from "@asym/lib/hooks";
import { useWithinViewTransitionRouteLayer } from "@asym/lib/view-transitions";
import { PageHeader } from "@asym/ui/components/page-header";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useLoadRetry, useOwnApiDownload } from "@asym/ui/hooks";
import { cn } from "@asym/ui/lib/utils";
import { CircleAlert, Download } from "lucide-react";
import * as React from "react";

import { FeaturedUpdateHero } from "./featured-update-hero";
import {
  giveHref,
  givenThisYear,
  hasLiveMonthlyGift,
  hasPassedGiftDate,
  lastSupported,
  nextScheduledGift,
  noNextGift,
  overviewAlerts,
  statementPromptYear,
  statementSeasonYear,
  supportedMissionaries,
} from "./overview/overview-model";
import { UpdateRailThumbnail } from "./update-rail-thumbnail";

import type { OverviewAlert } from "./overview/overview-model";

import { formatGiftMoney } from "@/lib/gift-status";
import { parseMonthlyGifts } from "@/lib/monthly-gifts";

const LONG_DAY = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
});

const CANONICAL_HOST =
  /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

function organizationGivingHref(
  host: string | null | undefined,
): string | null {
  const normalized = host?.trim().toLowerCase() ?? "";

  if (
    !normalized ||
    normalized.length > 253 ||
    !CANONICAL_HOST.test(normalized)
  ) {
    return null;
  }

  return `https://${normalized}/#support-our-ministry`;
}

function dateOnly(value: string) {
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);

  return new Date(year ?? Number.NaN, (month ?? 1) - 1, day ?? 1);
}

/** "today", "tomorrow" or "on November 20". */
function whenFrom(date: string, today: Date) {
  const day = dateOnly(date);
  const diff = Math.round((day.getTime() - today.getTime()) / 86_400_000);

  if (diff === 0) {
    return "today";
  }

  if (diff === 1) {
    return "tomorrow";
  }

  return `on ${LONG_DAY.format(day)}`;
}

function givenTotals(year: NonNullable<ReturnType<typeof givenThisYear>>) {
  if (year.totals.length === 0) {
    return formatGiftMoney(0);
  }

  return year.totals.map(({ currency, paidUnits }) => (
    <span key={currency} className="block">
      {year.complete ? "" : "At least "}
      {formatGiftMoney(paidUnits, currency)}
      {year.totals.length > 1 && (
        <span className="ml-1 text-sm">{currency}</span>
      )}
    </span>
  ));
}

function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part.charAt(0))
      .join("")
      .toUpperCase() || "?"
  );
}

function KeptNotice({
  ref,
  message,
  busy,
  onRetry,
}: {
  ref: React.Ref<HTMLDivElement>;
  message: string;
  busy: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      ref={ref}
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-md border border-dashed p-3 text-sm text-muted-foreground"
    >
      <CircleAlert
        aria-hidden="true"
        className="size-4 shrink-0 text-destructive"
      />
      <p className="flex-1">{message}</p>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        focusableWhenDisabled
        onClick={onRetry}
      >
        Retry
      </Button>
    </div>
  );
}

function StatCard({
  title,
  value,
  detail,
  href,
  linkLabel,
  loading,
  failure,
}: {
  title: string;
  value: React.ReactNode;
  detail: React.ReactNode;
  href: string;
  linkLabel: string;
  loading: boolean;
  failure?: React.ReactNode;
}) {
  const titleId = React.useId();

  return (
    <Card role="region" aria-labelledby={titleId} className="h-full gap-3">
      <CardHeader>
        <CardTitle>
          <div className="md:max-lg:min-h-10">
            <h2
              id={titleId}
              className={cn(
                "text-sm font-normal text-muted-foreground md:max-lg:leading-5",
                loading && "sr-only",
              )}
            >
              {title}
            </h2>
            {loading ? <Skeleton className="h-5 w-20" /> : null}
          </div>
        </CardTitle>
        {/* Half-width on phones leaves no room beside the title, and the
            phone tab bar already offers Giving and Recurring one tap away. */}
        <CardAction className="-mt-1.5 hidden sm:flex">
          {loading ? (
            <Skeleton className="h-8 w-24 pointer-coarse:h-11" />
          ) : (
            <Link
              href={href}
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              {linkLabel}
            </Link>
          )}
        </CardAction>
      </CardHeader>
      <CardContent>
        {failure ?? (
          <div className="@container flex flex-col gap-1">
            <div className="min-h-14 text-xl font-semibold tracking-tight tabular-nums wrap-anywhere text-foreground @max-[8rem]:text-base sm:min-h-8 sm:text-2xl">
              {loading ? <Skeleton className="h-lh w-16" /> : value}
            </div>
            <div className="min-h-15 text-sm text-muted-foreground max-[380px]:min-h-25 sm:min-h-10">
              {loading ? <Skeleton className="h-lh w-24 max-w-full" /> : detail}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SupportedList({
  people,
}: {
  people: ReturnType<typeof supportedMissionaries>;
}) {
  return (
    <ul className="flex flex-col gap-3 pointer-coarse:gap-1.5">
      {people.map((person) => (
        <li
          key={person.id}
          className="flex items-center gap-3 md:max-lg:flex-col md:max-lg:items-start md:max-lg:gap-1"
        >
          <Avatar size="sm" className="md:max-lg:hidden">
            {person.avatarUrl ? (
              <AvatarImage src={person.avatarUrl} alt="" />
            ) : null}
            <AvatarFallback>{initials(person.name)}</AvatarFallback>
          </Avatar>
          <span className="min-w-0 flex-1 text-sm font-medium wrap-anywhere text-foreground md:max-lg:flex-none">
            {person.name}
          </span>
          <Link
            href={giveHref(person.id)}
            aria-label={`Give to ${person.name}`}
            className={cn(
              buttonVariants({ variant: "ghost", size: "sm" }),
              "md:max-lg:-ml-2",
            )}
          >
            Give
          </Link>
        </li>
      ))}
    </ul>
  );
}

function SupportedCard({
  snapshot,
  today,
  loading,
  hasMonthly,
  monthlyUnknown,
}: {
  snapshot: DonorPortalSnapshot | undefined;
  today: Date | null;
  loading: boolean;
  hasMonthly: boolean;
  monthlyUnknown: boolean;
}) {
  const titleId = React.useId();
  const people = today === null ? [] : supportedMissionaries(snapshot, today);

  let supportedContent: React.ReactNode;

  if (loading) {
    supportedContent = (
      <div className="flex flex-col gap-3">
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            className="flex h-8 items-center gap-3 pointer-coarse:h-11"
          >
            <Skeleton className="size-6 rounded-full" />
            <Skeleton className="h-4 w-24" />
          </div>
        ))}
        <Skeleton className="h-5 w-12" />
      </div>
    );
  } else if (people.length === 0) {
    let note = "Missionaries you give to will appear here.";

    if (hasMonthly) {
      note = "Your monthly gifts are listed on Recurring gifts.";
    } else if (monthlyUnknown) {
      note = "We couldn’t check your monthly gifts.";
    }

    supportedContent = <p className="text-sm text-muted-foreground">{note}</p>;
  } else {
    supportedContent = (
      <>
        <SupportedList people={people.slice(0, 3)} />
        {people.length > 3 ? (
          <Collapsible>
            <CollapsibleTrigger
              render={(props, { open }) => (
                <Button {...props} variant="link" size="sm">
                  {open ? "Show fewer" : `Show ${people.length - 3} more`}
                </Button>
              )}
            />
            <CollapsibleContent>
              <SupportedList people={people.slice(3)} />
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </>
    );
  }

  return (
    <Card
      role="region"
      aria-labelledby={titleId}
      className="col-span-2 h-full gap-3 md:col-span-1"
    >
      <CardHeader>
        <CardTitle>
          <h2
            id={titleId}
            className={cn(
              "text-sm font-normal text-muted-foreground",
              loading && "sr-only",
            )}
          >
            Who you support
          </h2>
          {loading ? <Skeleton className="h-5 w-24" /> : null}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="min-h-38 pointer-coarse:min-h-47">
          {supportedContent}
        </div>
      </CardContent>
    </Card>
  );
}

function RecentUpdatesCard({
  posts,
  loading,
  showAllLink,
}: {
  posts: Updates["data"];
  loading: boolean;
  showAllLink: boolean;
}) {
  const titleId = React.useId();

  // The newest update is the featured one; the list shows the next few.
  const updates = posts.slice(1, 5).map((post) => mapToRecentUpdate(post));

  let updatesContent: React.ReactNode;

  if (loading) {
    updatesContent = (
      <div className="flex flex-col gap-4" aria-busy="true">
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} className="h-12 w-full" />
        ))}
      </div>
    );
  } else if (updates.length === 0) {
    updatesContent = (
      <p className="text-sm text-muted-foreground">
        New updates from the missionaries you support will show up here.
      </p>
    );
  } else {
    updatesContent = (
      <ul className="flex flex-col gap-1">
        {updates.map((update) => (
          <li key={update.id}>
            <Link
              href={`/donor-dashboard/feed#update-${update.id}`}
              className="-mx-2 flex items-start gap-3 rounded-lg p-2 transition-colors hover:bg-muted"
            >
              <UpdateRailThumbnail
                image={update.image}
                authorAvatar={update.authorAvatar}
                initials={update.avatar}
              />
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 text-sm font-medium text-foreground">
                  {update.title}
                </p>
                <p className="text-sm text-muted-foreground">
                  {update.time === undefined
                    ? update.author
                    : `${update.author} · ${update.time}`}
                </p>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <Card role="region" aria-labelledby={titleId}>
      <CardHeader>
        <CardTitle>
          <h2 id={titleId} className={showAllLink ? undefined : "sr-only"}>
            More updates
          </h2>
          {showAllLink ? null : <Skeleton className="h-5 w-24" />}
        </CardTitle>
        <CardAction className="-mt-1.5">
          {showAllLink ? (
            <Link
              href="/donor-dashboard/feed"
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              All updates
            </Link>
          ) : (
            <Skeleton className="h-8 w-24 pointer-coarse:h-11" />
          )}
        </CardAction>
      </CardHeader>
      <CardContent>{updatesContent}</CardContent>
    </Card>
  );
}

function NeedsAttention({ alerts }: { alerts: OverviewAlert[] }) {
  const titleId = React.useId();

  if (alerts.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <h2 id={titleId} className="text-sm font-semibold text-foreground">
        Needs attention
      </h2>
      {alerts.map((alert) => (
        <Alert key={alert.id} variant="warning">
          <CircleAlert aria-hidden />
          <AlertTitle>{alert.title}</AlertTitle>
          <AlertDescription>
            <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span>{alert.detail}</span>
              {alert.href && alert.action ? (
                <Link
                  href={alert.href}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  {alert.action}
                </Link>
              ) : null}
            </div>
          </AlertDescription>
        </Alert>
      ))}
    </section>
  );
}

type Updates = Omit<ReturnType<typeof useDonorFeedPosts>, "refetch"> & {
  refetch: () => Promise<{ isError: boolean }>;
};

export function DonorDashboardView({ feedQuery }: { feedQuery: Updates }) {
  const portalQuery = useDonorPortalSnapshot();
  const walletQuery = useDonorWallet();

  const withinRouteVt = useWithinViewTransitionRouteLayer();
  const dayKey = useCalendarNow("day");
  const today = dayKey === null ? null : calendarStart(dayKey);
  const portal = portalQuery.data;
  const firstName = portal?.profile?.displayName?.split(" ")[0];
  const donorId = portal?.donor?.id;
  const monthlyQuery = useDonorRecurring(donorId, parseMonthlyGifts);
  const monthlyRefused = readRefusalKind(monthlyQuery.error) !== null;
  const monthlyGifts = monthlyRefused ? undefined : monthlyQuery.data;
  const dayStart = today?.getTime() ?? 0;

  const monthlyRereadDue =
    monthlyQuery.data !== undefined &&
    Math.max(monthlyQuery.dataUpdatedAt, monthlyQuery.errorUpdatedAt) <
      dayStart;

  const monthlyDatePassed =
    today !== null &&
    monthlyGifts !== undefined &&
    monthlyQuery.dataUpdatedAt < dayStart &&
    hasPassedGiftDate(monthlyGifts, today);

  const monthlyFailed =
    monthlyQuery.isError &&
    (monthlyGifts === undefined ||
      monthlyQuery.hasNextPage ||
      (monthlyDatePassed && !monthlyRereadDue));

  const monthlyLoading =
    donorId !== undefined &&
    !monthlyQuery.isError &&
    (monthlyQuery.isPending || monthlyQuery.hasNextPage);

  React.useEffect(() => {
    if (monthlyRereadDue && monthlyQuery.fetchStatus === "idle") {
      monthlyQuery.refetch({ cancelRefetch: false }).catch(() => undefined);
    }
  });

  React.useEffect(() => {
    if (
      monthlyQuery.hasNextPage &&
      !monthlyRereadDue &&
      !monthlyQuery.isFetching &&
      !monthlyQuery.isError
    ) {
      monthlyQuery
        .fetchNextPage({ cancelRefetch: false })
        .catch(() => undefined);
    }
  });

  const alerts =
    today === null
      ? []
      : overviewAlerts({
          snapshot: portal,
          monthlyGifts,
          wallet: walletQuery.data,
          now: today,
        });

  const year = today === null ? null : givenThisYear(portal, today);

  const next =
    today === null ? null : nextScheduledGift(portal, today, monthlyGifts);

  const nextGift =
    next === null || today === null
      ? noNextGift(portal, monthlyGifts)
      : {
          value: next.amount,
          note: `To ${next.name} ${whenFrom(next.date, today)}`,
        };

  const showStatementSlot =
    today !== null && statementSeasonYear(today) !== null;

  const statementYear =
    today === null ? null : statementPromptYear(portal, today);

  const { download, buttonProps: statementButtonProps } = useOwnApiDownload();
  const giveAgain = lastSupported(portal);
  // Offline, a first load waits for the connection without fetching; it is
  // still loading, not failed or empty.
  const portalLoading = portalQuery.isPending;

  const pageRef = React.useRef<HTMLDivElement>(null);
  const heading = () => pageRef.current?.querySelector("h1");

  const { failureView: monthlyView, ...monthlyRetry } = useLoadRetry({
    error: monthlyFailed && monthlyQuery.error,
    loading: monthlyLoading,
    onRetry: monthlyQuery.isFetchNextPageError
      ? monthlyQuery.fetchNextPage
      : monthlyQuery.refetch,
    landing: heading,
  });

  const attentionPending =
    (monthlyLoading && !monthlyRetry.retrying) ||
    (portalLoading && !portalQuery.isFetched) ||
    (walletQuery.isPending && !walletQuery.isFetched);

  const summaryLoading = portalLoading || attentionPending || year === null;

  const feedLoading =
    feedQuery.isLoading || (feedQuery.isPending && feedQuery.isPaused);

  const summaryFailure = readLoadFailure(portalQuery.error, {
    hasRows: portalQuery.data !== undefined,
  });

  const summaryBlocked =
    summaryFailure.blocking !== null ||
    !portal?.donations ||
    !portal.recurringGifts;

  const { failureView: summaryView, ...summaryRetry } = useLoadRetry({
    error: summaryBlocked,
    loading: portalLoading,
    onRetry: portalQuery.refetch,
    landing: heading,
  });

  const feedFailure = readLoadFailure(feedQuery.error, {
    hasRows: feedQuery.hasData,
  });

  const { failureView: feedView, ...feedRetry } = useLoadRetry({
    error: feedFailure.blocking,
    loading: feedLoading,
    onRetry: feedQuery.refetch,
    landing: heading,
  });

  const updatesLoading = feedLoading || attentionPending;

  const updatesFailed =
    feedRetry.retrying || (!updatesLoading && feedFailure.blocking !== null);

  const givingHref = organizationGivingHref(portal?.organizationWebsiteHost);

  let primaryAction: React.ReactNode = null;

  if (portalLoading) {
    primaryAction = <Skeleton className="h-9 w-full pointer-coarse:h-11" />;
  } else if (giveAgain) {
    primaryAction = (
      <Link
        href={giveHref(giveAgain.id)}
        className={cn(
          buttonVariants(),
          "h-auto min-h-9 py-1.5 pointer-coarse:min-h-11",
        )}
      >
        <span className="text-center text-xs leading-tight wrap-anywhere whitespace-normal sm:text-sm">
          {`Give to ${giveAgain.name} again`}
        </span>
      </Link>
    );
  } else if (givingHref) {
    primaryAction = (
      <a href={givingHref} className={buttonVariants()}>
        Support our ministry
      </a>
    );
  }

  let statementAction: React.ReactNode = null;

  if (showStatementSlot && portalLoading) {
    statementAction = <Skeleton className="h-9 w-full pointer-coarse:h-11" />;
  } else if (statementYear !== null && statementYear !== 0) {
    statementAction = (
      <Button
        variant="outline"
        {...statementButtonProps}
        onClick={() => {
          Promise.resolve(
            download(`/api/donor/statements/${statementYear}`),
          ).catch(() => undefined);
        }}
      >
        <Download data-icon="inline-start" aria-hidden />
        <span className="whitespace-normal text-xs leading-tight sm:text-sm">
          {`Download ${statementYear} giving activity`}
        </span>
      </Button>
    );
  }

  let yearPaidLabel = "";

  if (year !== null) {
    if (!year.complete) {
      yearPaidLabel = `Your latest ${year.paidCount} gifts; see Giving history`;
    } else if (year.paidCount === 1) {
      yearPaidLabel = "1 gift";
    } else {
      yearPaidLabel = `${year.paidCount} gifts`;
    }
  }

  return (
    <div
      ref={pageRef}
      className={cn(
        // Tighter on phones, so the latest update starts within the first
        // screen.
        "mx-auto flex w-full max-w-6xl flex-col gap-4 pb-20 sm:gap-6",
        !withinRouteVt && "animate-in fade-in duration-700",
      )}
    >
      <PageHeader
        title={firstName ? `Welcome back, ${firstName}` : "Welcome back"}
        description="Your giving, what’s coming up, and news from the field."
        className="sm:flex-col sm:items-start lg:flex-row lg:items-end"
      >
        <div className="flex max-w-full items-start gap-2">
          <div className="grid min-h-9 w-72 min-w-0 grid-cols-1 pointer-coarse:min-h-11">
            {primaryAction}
          </div>
          <div
            className={cn(
              "grid min-h-9 w-40 shrink-0 sm:w-64 pointer-coarse:min-h-11",
              statementAction === null && "max-sm:hidden",
            )}
          >
            {statementAction}
          </div>
        </div>
      </PageHeader>

      {attentionPending ? null : <NeedsAttention alerts={alerts} />}

      {/* With nothing cached, a retry loads afresh; the error view stays so
          Try again keeps focus. */}
      {summaryRetry.retrying || (!portalLoading && summaryBlocked) ? (
        <Card ref={summaryView}>
          <CardContent className="flex flex-col items-start gap-3">
            <p
              key={summaryRetry.failedRetries}
              role="alert"
              className="text-sm text-foreground"
            >
              We couldn’t load your giving summary.
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={summaryRetry.retrying}
              focusableWhenDisabled
              onClick={summaryRetry.retry}
            >
              {summaryRetry.retrying ? "Trying again…" : "Try again"}
            </Button>
          </CardContent>
        </Card>
      ) : (
        // Phones set the two money summaries side by side and give the
        // names a full row, so the latest update isn't pushed off screen.
        <>
          {summaryFailure.retained && !portalLoading ? (
            <KeptNotice
              ref={summaryView}
              message="These are your last loaded totals. They may be out of date."
              busy={portalQuery.isFetching}
              onRetry={() => {
                portalQuery
                  .refetch({ cancelRefetch: false })
                  .catch(() => undefined);
              }}
            />
          ) : null}
          <div
            key={attentionPending ? "summary-placeholder" : "summary"}
            className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3"
            aria-busy={summaryLoading || undefined}
          >
            <StatCard
              title={
                today === null
                  ? "Giving this year"
                  : `Given in ${today.getFullYear()}`
              }
              value={year === null ? null : givenTotals(year)}
              detail={
                year === null ? null : (
                  <>
                    {yearPaidLabel}
                    {year.totals
                      .filter((total) => total.processingUnits > 0)
                      .map(({ currency, processingUnits }) => (
                        <span className="block" key={currency}>
                          {formatGiftMoney(processingUnits, currency)} still
                          processing
                        </span>
                      ))}
                  </>
                )
              }
              href="/donor-dashboard/history"
              linkLabel="Giving history"
              loading={summaryLoading}
            />
            <StatCard
              title="Next gift"
              value={nextGift.value}
              detail={nextGift.note}
              href="/donor-dashboard/pledges"
              linkLabel="Recurring gifts"
              loading={
                summaryLoading || (monthlyDatePassed && monthlyRereadDue)
              }
              failure={
                monthlyRetry.retrying || (!summaryLoading && monthlyFailed) ? (
                  <div
                    ref={monthlyView}
                    className="flex flex-col items-start gap-3"
                  >
                    <p
                      key={monthlyRetry.failedRetries}
                      role="alert"
                      className="text-sm text-foreground"
                    >
                      We couldn’t load monthly gifts.
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={monthlyRetry.retrying}
                      focusableWhenDisabled
                      onClick={monthlyRetry.retry}
                    >
                      {monthlyRetry.retrying ? "Trying again…" : "Try again"}
                    </Button>
                  </div>
                ) : null
              }
            />
            <SupportedCard
              snapshot={portal}
              today={today}
              loading={summaryLoading}
              hasMonthly={hasLiveMonthlyGift(monthlyGifts)}
              monthlyUnknown={monthlyRetry.retrying || monthlyFailed}
            />
          </div>
        </>
      )}

      {feedFailure.retained && !updatesFailed && !updatesLoading ? (
        <KeptNotice
          ref={feedView}
          message="These are the last loaded updates. They may be out of date."
          busy={feedQuery.isFetching || feedQuery.isPaused}
          onRetry={() => {
            feedQuery.refetch().catch(() => undefined);
          }}
        />
      ) : null}

      <div
        key={attentionPending ? "updates-placeholder" : "updates"}
        className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-12"
      >
        <section
          aria-label="Latest update"
          className={cn(
            "min-w-0",
            updatesFailed ? "lg:col-span-12" : "lg:col-span-8",
          )}
        >
          <FeaturedUpdateHero
            key={feedQuery.data[0]?.id ?? "none"}
            post={feedQuery.data[0] ?? null}
            isLoading={updatesLoading}
            error={feedFailure.blocking}
            retry={feedRetry}
            retryRef={feedView}
          />
        </section>
        {updatesFailed ? null : (
          <div ref={feedView} className="min-w-0 lg:col-span-4">
            <RecentUpdatesCard
              posts={feedQuery.data}
              loading={updatesLoading}
              showAllLink={!attentionPending}
            />
          </div>
        )}
      </div>
    </div>
  );
}

export function DonorDashboardMainBody() {
  const feedQuery = useDonorFeedPosts({ limit: 5 });

  return <DonorDashboardView feedQuery={feedQuery} />;
}
