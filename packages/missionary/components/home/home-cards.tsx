"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { custodyImageSource } from "@asym/database/media-address";
import {
  areCountsKnown,
  knownCounts,
  openTaskCount,
} from "@asym/database/missionary-tasks";
import type { UnknownTaskCounts } from "@asym/database/missionary-tasks";
import { OFFLINE_GIFTS_NOT_SHOWN } from "@asym/lib/payments/payment-status-language";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  Button,
  ButtonLink,
  buttonVariants,
} from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { Meter } from "@asym/ui/components/shadcn/meter";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useLoadRetry } from "@asym/ui/hooks";
import { cn } from "@asym/ui/lib/utils";
import { CircleCheck, HandHeart, ListChecks, UserPlus } from "lucide-react";
import Image from "next/image";
import * as React from "react";

import { formatCents, MONEY_UNAVAILABLE, moneyProgress } from "../money-units";
import { postTypeLabel } from "./home-model";

import type { NeedsYouItem, RecentGift } from "./home-model";
import type { MissionaryPortalSnapshot } from "@asym/database/hooks";
import type { TaskCountsState } from "@asym/lib/hooks/use-tasks";

type FormatDay = (value: string) => string;

type RetryPart = Parameters<typeof useLoadRetry>[0]["onRetry"];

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

/** A card announced as a named region, titled by its own heading. */
function RegionCard({
  title,
  description,
  action,
  className,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  const titleId = React.useId();
  const hasDescription = Boolean(description);
  const hasAction = Boolean(action);

  return (
    <Card role="region" aria-labelledby={titleId} className={className}>
      <CardHeader>
        <CardTitle>
          <h2 id={titleId}>{title}</h2>
        </CardTitle>
        {hasDescription ? (
          <CardDescription>{description}</CardDescription>
        ) : null}
        {hasAction ? (
          <CardAction className="-mt-1.5">{action}</CardAction>
        ) : null}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

export function LoadOrRetry({
  failed,
  loading = false,
  message,
  onRetry,
  className,
  failureContent,
  children,
}: {
  failed: boolean;
  loading?: boolean;
  message: string;
  onRetry: RetryPart;
  className?: string;
  failureContent?: React.ReactNode;
  children: React.ReactNode;
}) {
  const retryButton = React.useRef<HTMLButtonElement>(null);

  const { failureView, ...load } = useLoadRetry({
    retryRef: retryButton,
    error: failed && !loading,
    loading,
    onRetry,
    landing: (from) =>
      from?.closest('[role="region"]')?.querySelector<HTMLElement>("h2"),
  });

  if (!load.error) {
    return children;
  }

  const notice = onRetry ? (
    <div
      key="failure"
      ref={failureView}
      className={cn(
        "flex flex-wrap items-center justify-between gap-3",
        className,
      )}
    >
      <p
        key={load.failedRetries}
        role="alert"
        className="text-sm text-foreground"
      >
        {message}
      </p>
      <Button
        ref={retryButton}
        variant="outline"
        size="sm"
        disabled={load.retrying}
        focusableWhenDisabled
        onClick={load.retry}
      >
        {load.retrying ? "Trying again…" : "Try again"}
      </Button>
    </div>
  ) : (
    <p role="status" className={cn("text-sm text-muted-foreground", className)}>
      {message}
    </p>
  );

  return (
    <>
      {notice}
      {failureContent}
    </>
  );
}

function Stat({
  label,
  value,
  loading,
}: {
  label: string;
  value: string;
  loading?: boolean;
}) {
  return (
    <div className="@container/stat row-span-2 grid min-w-0 grid-rows-subgrid gap-1">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums wrap-anywhere text-foreground @max-[9rem]/stat:text-base">
        {loading ? <Skeleton className="h-7 w-16" /> : value}
      </dd>
    </div>
  );
}

/** Goal coverage first, then what has come in. */
export function SupportCard({
  committedCents,
  committedCurrency,
  goalCents,
  goalCurrency,
  metricsCurrency,
  metricsNoGifts = false,
  thisMonthCents,
  lastMonthCents,
  yearCents,
  monthlyPartners,
  commitmentsFailed = false,
  onRetryCommitments,
  notIncluded,
  metricsLoading,
  metricsFailed = false,
  onRetryMetrics,
}: {
  committedCents: number | null;
  committedCurrency: string | null;
  goalCents: number | null;
  goalCurrency: string | null;
  metricsCurrency: string | null;
  metricsNoGifts?: boolean;
  thisMonthCents: number | null;
  lastMonthCents: number | null;
  yearCents: number | null;
  monthlyPartners: number | undefined;
  commitmentsFailed?: boolean;
  onRetryCommitments?: RetryPart;
  notIncluded?: string | null;
  metricsLoading: boolean;
  metricsFailed?: boolean;
  onRetryMetrics?: RetryPart;
}) {
  const progress = moneyProgress(
    committedCents,
    committedCurrency,
    goalCents,
    goalCurrency,
  );

  const hasGoal = progress !== null;
  const covered = progress?.covered ?? 0;
  const percent = progress?.percent ?? 0;
  const stillNeeded = progress?.remaining ?? null;
  // No commitments have no currency to show a zero in.
  const noCommitments = monthlyPartners === 0 && committedCents === null;

  const totalText = (minorUnits: number | null) =>
    metricsNoGifts ? "No gifts" : formatCents(minorUnits, metricsCurrency);

  const partnerStat = (
    <Stat
      label="Monthly partners"
      value={monthlyPartners?.toString() ?? "Unavailable"}
    />
  );

  const goalUnavailableMessage =
    goalCents !== null && goalCents > 0
      ? "Goal comparison unavailable: the goal and commitments need the same known currency."
      : "Goal progress isn’t available yet.";

  const goalProgressContent = hasGoal ? (
    <>
      <Meter
        value={covered}
        max={goalCents ?? 1}
        aria-label="Monthly support toward your goal"
        getAriaValueText={() => `${percent}% of your monthly goal`}
      />
      <p className="text-sm text-muted-foreground">
        {stillNeeded === 0
          ? "You’ve reached your monthly goal."
          : `${percent}% of your goal · ${formatCents(stillNeeded, goalCurrency)} a month still needed`}
      </p>
    </>
  ) : (
    <p className="text-sm text-muted-foreground">{goalUnavailableMessage}</p>
  );

  return (
    <RegionCard
      title="Monthly support"
      description="What partners have committed to give each month."
      className="h-full"
    >
      <div className="@container/support flex flex-col gap-6">
        <LoadOrRetry
          failed={commitmentsFailed}
          message="We couldn’t load your monthly support."
          onRetry={onRetryCommitments}
        >
          <div className="flex flex-col gap-3">
            {noCommitments ? (
              <p className="text-muted-foreground">
                {notIncluded
                  ? "No partners give monthly support right now."
                  : "No partners have committed monthly support yet."}
              </p>
            ) : (
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-4xl font-semibold tracking-tight tabular-nums wrap-anywhere text-foreground">
                  {formatCents(committedCents, committedCurrency)}
                </span>
                <span className="text-muted-foreground">
                  {hasGoal
                    ? `a month of your ${formatCents(goalCents, goalCurrency)} goal`
                    : "a month"}
                </span>
              </p>
            )}
            {noCommitments ? null : goalProgressContent}
            {notIncluded ? (
              <p className="text-sm text-muted-foreground">{notIncluded}</p>
            ) : null}
          </div>
        </LoadOrRetry>
        {!metricsLoading &&
        !metricsCurrency &&
        !metricsFailed &&
        !metricsNoGifts ? (
          <p className="text-sm text-muted-foreground">{MONEY_UNAVAILABLE}</p>
        ) : null}
        <LoadOrRetry
          failed={metricsFailed}
          loading={metricsLoading}
          message={
            onRetryMetrics
              ? "We couldn’t load your giving totals."
              : "Your giving totals are unavailable in this account."
          }
          onRetry={onRetryMetrics}
          className="border-t border-border pt-4"
          failureContent={<dl className="grid">{partnerStat}</dl>}
        >
          <dl className="grid grid-cols-2 gap-4 border-t border-border pt-4 @2xl/support:grid-cols-4">
            <Stat
              label="This month so far"
              value={totalText(thisMonthCents)}
              loading={metricsLoading}
            />
            <Stat
              label="Last month"
              value={totalText(lastMonthCents)}
              loading={metricsLoading}
            />
            <Stat
              label="This year"
              value={totalText(yearCents)}
              loading={metricsLoading}
            />
            {partnerStat}
          </dl>
          <p className="text-sm text-muted-foreground">
            {OFFLINE_GIFTS_NOT_SHOWN}
          </p>
        </LoadOrRetry>
      </div>
    </RegionCard>
  );
}

const NEEDS_YOU_ICONS: Record<NeedsYouItem["kind"], typeof ListChecks> = {
  "overdue-tasks": ListChecks,
  thank: HandHeart,
  "follow-requests": UserPlus,
};

/** How many "Needs you" items show before "Show more". */
const NEEDS_YOU_VISIBLE = 3;

const NO_OPEN_TASK_COUNT: Record<UnknownTaskCounts, string> = {
  loading: "Counting your open tasks…",
  unavailable: "We couldn’t count your open tasks.",
  not_set_up: "Your tasks aren’t set up in this organization yet.",
  not_allowed: "You don’t have access to tasks in this organization.",
};

function OpenTasks({ tasks }: { tasks: TaskCountsState }) {
  if (!areCountsKnown(tasks)) {
    return (
      <p className="text-sm text-muted-foreground">
        {NO_OPEN_TASK_COUNT[tasks]}
      </p>
    );
  }

  const open = openTaskCount(tasks);

  if (open > 0) {
    return (
      <ButtonLink variant="link" size="inline" render={<Link href="/tasks" />}>
        {open === 1 ? "1 open task" : `${open} open tasks`}
      </ButtonLink>
    );
  }

  return <p className="text-sm text-muted-foreground">No open tasks</p>;
}

/** What needs the missionary today, each with a way to act. */
export function NeedsYouCard({
  items,
  tasks,
  checkingFollowRequests = false,
}: {
  items: NeedsYouItem[];
  tasks: TaskCountsState;
  checkingFollowRequests?: boolean;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const listId = React.useId();
  const hidden = Math.max(0, items.length - NEEDS_YOU_VISIBLE);
  const shown = expanded ? items : items.slice(0, NEEDS_YOU_VISIBLE);

  if (items.length === 0 && tasks === "loading") {
    return (
      <RegionCard title="Needs you" className="h-full">
        <p className="text-sm text-muted-foreground">Checking your tasks…</p>
      </RegionCard>
    );
  }

  if (items.length === 0 && checkingFollowRequests) {
    return (
      <RegionCard title="Needs you" className="h-full">
        <p className="text-sm text-muted-foreground">
          Checking follow requests…
        </p>
        <div className="mt-3 border-t border-border pt-3">
          <OpenTasks tasks={tasks} />
        </div>
      </RegionCard>
    );
  }

  const counts = knownCounts(tasks);
  const caughtUp = counts !== null && openTaskCount(counts) === 0;

  const nothingUrgent = caughtUp
    ? "Nothing is waiting on you right now."
    : "Nothing urgent right now.";

  return (
    <RegionCard
      title="Needs you"
      description={items.length > 0 ? "Most urgent first." : nothingUrgent}
      className="h-full"
    >
      {items.length === 0 && caughtUp ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <CircleCheck className="size-4 text-success" aria-hidden />
          You’re all caught up.
        </p>
      ) : null}
      {items.length > 0 ? (
        <ul
          id={listId}
          className="@container/needs flex flex-col divide-y divide-border"
        >
          {shown.map((item) => {
            const Icon = NEEDS_YOU_ICONS[item.kind];

            return (
              <li
                key={item.id}
                className="flex items-start gap-3 py-3 first:pt-0 last:pb-0 @sm/needs:items-center"
              >
                <Icon
                  aria-hidden
                  className={cn(
                    "mt-0.5 size-4 shrink-0 @sm/needs:mt-0",
                    item.tone === "urgent"
                      ? "text-destructive"
                      : "text-muted-foreground",
                  )}
                />
                <div className="flex min-w-0 flex-1 flex-col items-start gap-x-3 gap-y-2 @sm/needs:flex-row @sm/needs:items-center">
                  <div className="min-w-0 flex-1 wrap-anywhere">
                    <p className="text-sm font-medium text-foreground">
                      {item.title}
                    </p>
                    {item.detail ? (
                      <p className="text-sm text-muted-foreground">
                        {item.detail}
                      </p>
                    ) : null}
                  </div>
                  <Link
                    href={item.href}
                    aria-label={
                      item.partnerName
                        ? `${item.action}: ${item.partnerName}`
                        : undefined
                    }
                    className={buttonVariants({
                      variant: "outline",
                      size: "sm",
                    })}
                  >
                    {item.action}
                  </Link>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {hidden > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          className="mt-3 self-start"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? "Show less" : `Show ${hidden} more`}
        </Button>
      ) : null}
      <div
        className={cn(items.length > 0 && "mt-3 border-t border-border pt-3")}
      >
        <OpenTasks tasks={tasks} />
      </div>
    </RegionCard>
  );
}

export function RecentGiftsCard({
  gifts,
  failed = false,
  onRetry,
  formatDay,
}: {
  gifts: RecentGift[];
  failed?: boolean;
  onRetry?: RetryPart;
  formatDay: FormatDay;
}) {
  return (
    <RegionCard
      title="Recent gifts"
      className="h-full"
      action={
        <Link
          href="/donors"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          All partners
        </Link>
      }
    >
      <LoadOrRetry
        failed={failed}
        message="We couldn’t load your recent gifts."
        onRetry={onRetry}
      >
        {gifts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Gifts will show up here as they arrive.
          </p>
        ) : (
          <ul className="flex flex-col gap-4">
            {gifts.map((gift) => (
              <li key={gift.id} className="flex items-center gap-3">
                <Avatar>
                  {gift.avatarUrl ? (
                    <AvatarImage src={gift.avatarUrl} alt="" />
                  ) : null}
                  <AvatarFallback>{initials(gift.name)}</AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium wrap-anywhere text-foreground">
                    {gift.name}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {formatDay(gift.date)}
                    {gift.recurring ? " · Monthly" : ""}
                  </p>
                </div>
                <p className="text-sm font-semibold tabular-nums text-foreground">
                  {formatCents(gift.amountCents, gift.currency)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </LoadOrRetry>
    </RegionCard>
  );
}

type Update = NonNullable<MissionaryPortalSnapshot["ministryUpdates"]>[number];

function responses(count: number) {
  return `${count} ${count === 1 ? "response" : "responses"}`;
}

function isLiveUpdate(update: Update): boolean {
  if (update.status !== "published" || update.workerWithheld) {
    return false;
  }

  return update.reviewState === undefined || update.reviewState === "approved";
}

function emptyUpdatesMessage(updates: Update[]): string {
  if (updates.length === 0) {
    return "You haven’t shared an update yet. A short update or prayer request is a great start.";
  }

  if (updates.every((update) => update.status === "draft")) {
    return "Your latest updates are drafts.";
  }

  return "None of your latest updates are visible to partners yet.";
}

export function LatestUpdatesCard({
  updates,
  failed = false,
  onRetry,
  formatDay,
}: {
  updates: Update[];
  failed?: boolean;
  onRetry?: RetryPart;
  formatDay: FormatDay;
}) {
  const published = updates.filter(isLiveUpdate).slice(0, 3);

  return (
    <RegionCard
      title="Your latest updates"
      action={
        <Link
          href="/feed"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          All updates
        </Link>
      }
    >
      <LoadOrRetry
        failed={failed}
        message="We couldn’t load your updates."
        onRetry={onRetry}
      >
        {published.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {emptyUpdatesMessage(updates)}
          </p>
        ) : (
          <ul className="grid gap-6 md:grid-cols-3 md:gap-4">
            {published.map((update) => {
              const image = custodyImageSource(update.imageUrl);

              return (
                <li key={update.id} className="flex min-w-0 flex-col gap-3">
                  <div className="relative aspect-video overflow-hidden rounded-lg bg-muted">
                    {image ? (
                      <Image
                        src={image}
                        alt=""
                        fill
                        sizes="(min-width: 768px) 30vw, 100vw"
                        unoptimized
                        className="object-cover"
                      />
                    ) : (
                      // Text-only updates show their opening lines instead.
                      <p
                        aria-hidden
                        className="line-clamp-4 p-4 text-sm text-muted-foreground"
                      >
                        {update.excerpt}
                      </p>
                    )}
                  </div>
                  <div className="flex min-w-0 flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary">
                        {postTypeLabel(update.postType)}
                      </Badge>
                      {update.visibility === "partners_only" ? (
                        <Badge variant="outline">Partners only</Badge>
                      ) : null}
                    </div>
                    <p className="line-clamp-2 font-medium text-foreground">
                      {update.title}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {[
                        update.createdAt ? formatDay(update.createdAt) : null,
                        update.engagementCount > 0
                          ? responses(update.engagementCount)
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </LoadOrRetry>
    </RegionCard>
  );
}
