"use client";

import {
  MissionarySupportLine,
  MONTHLY_SUPPORT_LIMIT,
} from "@asym/api/donate/recurring-contract";
import type { MissionarySupportRow } from "@asym/api/donate/recurring-contract";
import { readKeptLoad, useListLoadOptions } from "@asym/database/load-failure";
import { ownApiFetch } from "@asym/database/own-api";
import {
  isWorkerRecordNotSetUpError,
  readRouteRefusal,
} from "@asym/database/worker-record-state";
import { formatGiftDay } from "@asym/lib/hooks/use-locale-format";
import { motion } from "@asym/lib/motion";
import {
  formatCents,
  moneyCurrency,
  moneyProgress,
  MONEY_UNAVAILABLE,
} from "@asym/missionary/components/money-units";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
} from "@asym/ui/components/shadcn/empty";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import { Progress } from "@asym/ui/components/shadcn/progress";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { focusOn, useFocusHandoff } from "@asym/ui/hooks";
import { cn } from "@asym/ui/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { z } from "zod";
import { Calendar, ChevronRight, Clock, Repeat } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatCurrency, getRecurringStatusBadge } from "./donors-model";
import { parseDisplayDate } from "./donors-page-dates";
import {
  fadeInUp,
  staggerContainer,
  smoothTransition,
} from "./donors-page-motion";
import { useDonorsPageViewFields } from "./use-donors-page-view";

import type { Donor } from "./donor-types";

const supportAnswer = z.object({
  support: z.array(MissionarySupportLine),
  truncated: z.boolean().optional(),
});

const SUPPORT_STATUS: Record<MissionarySupportRow["status"], string> = {
  pending: "Starting",
  active: "Active",
  past_due: "Past due",
  stop_pending: "Stop pending",
  cancelled: "Cancelled",
  not_started: "Not started",
};

async function loadMonthlySupport(donorId: string) {
  const response = await ownApiFetch(
    `/api/missionary/recurring?donorId=${encodeURIComponent(donorId)}`,
  );

  if (!response.ok) {
    const refusal = await readRouteRefusal(
      response,
      "Could not load monthly gifts.",
    );

    const failure = { status: response.status, code: refusal.code };

    throw Object.assign(
      new Error(
        isWorkerRecordNotSetUpError(failure)
          ? refusal.error
          : "Could not load monthly gifts.",
      ),
      failure,
    );
  }

  const answer = supportAnswer.safeParse(
    await response.json().catch(() => null),
  );

  if (!answer.success) {
    throw new Error("Could not read monthly gifts.", { cause: answer.error });
  }

  return {
    lines: answer.data.support,
    truncated: answer.data.truncated === true,
  };
}

function supportSchedule(line: MissionarySupportRow) {
  if (line.pause) {
    if (line.pause.resumes_on) {
      return `Paused — Resumes on ${formatGiftDay(line.pause.resumes_on)}`;
    }

    return line.pause.indefinite ? "Paused indefinitely" : "Paused";
  }

  if (line.uncollected) {
    return "Not being collected";
  }

  if (line.status === "stop_pending") {
    return "Payments may continue until the stop is confirmed.";
  }

  if (line.next_date) {
    return `Next scheduled date ${formatGiftDay(line.next_date)}`;
  }

  return line.status === "active" || line.status === "past_due"
    ? "No confirmed next gift date"
    : "No upcoming gift";
}

function skippedGifts(line: MissionarySupportRow) {
  const past = line.skipped_dates ?? [];

  if (line.skipped_next && !past.includes(line.skipped_next)) {
    return `This partner is skipping the gift on ${formatGiftDay(line.skipped_next)}.`;
  }

  return past[0]
    ? `This partner skipped the gift on ${formatGiftDay(past[0])}.`
    : null;
}

const pausedMonthlyReads = new WeakSet<Promise<unknown>>();

function MonthlySupportLines({
  donorId,
  focusTrigger,
}: {
  donorId: string;
  focusTrigger: () => boolean;
}) {
  const { refusedNotSetUp } = useDonorsPageViewFields().status;

  const queryKey = ["missionary", "monthly-support", donorId];

  const support = useQuery({
    ...useListLoadOptions(queryKey),
    queryKey,
    queryFn: () => loadMonthlySupport(donorId),
  });

  const { data, loadError, refreshError } = readKeptLoad(support);
  const refused = isWorkerRecordNotSetUpError(support.error);
  const cache = useQueryClient().getQueryCache();
  const { isPaused, isFetching } = support;
  const query = isPaused || isFetching ? cache.find({ queryKey }) : undefined;

  useEffect(() => {
    if (isPaused && query?.promise) {
      pausedMonthlyReads.add(query.promise);
    }
  }, [isPaused, query]);

  const interrupted =
    isPaused ||
    (query?.promise !== undefined && pausedMonthlyReads.has(query.promise));

  const noticeView = useFocusHandoff(focusTrigger);

  const retry = () => {
    support.refetch({ cancelRefetch: false }).catch(() => undefined);
  };

  useEffect(() => {
    if (refused) {
      refusedNotSetUp();
    }
  }, [refused, refusedNotSetUp]);

  if (loadError) {
    return (
      <Alert ref={noticeView} variant="destructive">
        <AlertDescription>
          {loadError.message}
          <Button
            type="button"
            variant="outline"
            disabled={support.isFetching}
            onClick={retry}
          >
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (!data) {
    return <Skeleton className="h-16 w-full" />;
  }

  return (
    <div className="flex flex-col gap-3">
      {refreshError || interrupted ? (
        <div ref={noticeView}>
          <DataGridRefreshNotice
            className="px-0"
            error={{
              title: "Couldn’t refresh monthly gifts",
              message:
                "These are the monthly gifts loaded last. They may be out of date.",
              onRetry: () => {
                if (!support.isFetching) {
                  retry();
                }
              },
              retryLabel: support.isFetching ? "Trying again…" : "Retry",
            }}
          />
        </div>
      ) : null}
      {data.lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">No monthly gifts.</p>
      ) : null}
      {data.truncated ? (
        <p className="text-sm text-muted-foreground">
          Showing the newest {MONTHLY_SUPPORT_LIMIT} monthly gifts. This partner
          has more.
        </p>
      ) : null}
      {data.lines.map((line, index) => (
        <Card key={`${line.status}-${line.amount_cents}-${index}`}>
          <CardContent className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-foreground">
              {line.status === "active" ||
              line.status === "past_due" ||
              line.status === "stop_pending"
                ? "Last confirmed at "
                : null}
              {formatCents(line.amount_cents, line.currency)} a month
            </p>
            <div className="flex flex-wrap items-center gap-2 empty:hidden">
              {line.status === "active" &&
              (line.uncollected || line.pause || !line.next_date) ? null : (
                <Badge
                  variant={
                    line.status === "past_due" ? "destructive" : "outline"
                  }
                >
                  {SUPPORT_STATUS[line.status]}
                </Badge>
              )}
              {line.invoice_status === "payment_failed" ? (
                <Badge variant="destructive">Last payment failed</Badge>
              ) : null}
            </div>
            <p className="w-full text-xs text-muted-foreground">
              {supportSchedule(line)}
            </p>
            {skippedGifts(line) ? (
              <p className="w-full text-xs text-muted-foreground">
                {skippedGifts(line)}
              </p>
            ) : null}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function MonthlySupport({ donorId }: { donorId: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="flex flex-col gap-3"
      data-testid="monthly-support"
    >
      <CollapsibleTrigger
        ref={trigger}
        render={
          <Button variant="outline" className="self-start">
            Monthly gifts
            <ChevronRight
              aria-hidden="true"
              className="transition-transform in-data-panel-open:rotate-90"
            />
          </Button>
        }
      />
      <CollapsibleContent>
        {open ? (
          <MonthlySupportLines
            donorId={donorId}
            focusTrigger={() => focusOn(trigger.current)}
          />
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function DonorsPageDetailRecurring({ donor }: { donor: Donor }) {
  return (
    <div className="flex flex-col gap-6">
      <motion.div
        initial={fadeInUp.initial}
        animate={fadeInUp.animate}
        exit={fadeInUp.exit}
        transition={smoothTransition}
        className="flex items-center justify-between mb-2"
      >
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            Recurring gifts
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Scheduled giving commitments for this partner
          </p>
        </div>
      </motion.div>

      <MonthlySupport donorId={donor.id} />

      {donor.recurring_donations.length === 0 ? (
        <Empty className="py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Repeat />
            </EmptyMedia>
            <EmptyTitle>No other recurring pledges</EmptyTitle>
            <EmptyDescription>
              Check Monthly gifts above for this partner’s monthly support.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <motion.div
          variants={staggerContainer}
          initial="initial"
          animate="animate"
          className="flex flex-col gap-4"
        >
          {donor.recurring_donations.map((recurring, i) => {
            const progress = moneyProgress(
              recurring.total_paid,
              recurring.currency,
              recurring.total_expected,
              recurring.currency,
            );

            return (
              <motion.div
                key={recurring.id}
                variants={fadeInUp}
                transition={{ delay: i * 0.1 }}
                className={cn(
                  "@container/gift min-w-0 p-3 rounded-2xl border wrap-anywhere @sm/partner:p-5",
                  recurring.status === "active"
                    ? "bg-linear-to-br from-primary/10 to-primary/5 border-primary/20"
                    : "bg-muted border-border",
                )}
              >
                <div className="flex min-w-0 flex-col @xl/gift:flex-row @xl/gift:items-start justify-between gap-4 mb-5">
                  <div className="flex min-w-0 items-start gap-3">
                    <div
                      className={cn(
                        "size-9 rounded-xl flex items-center justify-center shrink-0 @sm/gift:size-12",
                        recurring.status === "active"
                          ? "bg-primary/10"
                          : "bg-muted",
                      )}
                    >
                      <Repeat className="size-4 text-muted-foreground" />
                    </div>
                    <div className="min-w-0">
                      <div className="mb-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                        <h4 className="text-xl font-semibold text-foreground">
                          {formatCurrency(recurring.amount, recurring.currency)}
                        </h4>
                        <span className="text-sm font-medium whitespace-nowrap text-muted-foreground">
                          / {recurring.frequency.toLowerCase()}
                        </span>
                        {getRecurringStatusBadge(recurring.status)}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <Calendar className="size-3.5" />
                          {recurring.start_date
                            ? `Started ${format(parseDisplayDate(recurring.start_date), "MMM d, yyyy")}`
                            : "Start date unavailable"}
                        </span>
                        {recurring.end_date ? (
                          <span className="flex items-center gap-1 text-muted-foreground">
                            <Clock className="size-3.5" />
                            Ends{" "}
                            {format(
                              parseDisplayDate(recurring.end_date),
                              "MMM d, yyyy",
                            )}
                          </span>
                        ) : (
                          <span className="text-primary">No end date</span>
                        )}
                      </div>
                    </div>
                  </div>
                  {recurring.status === "active" &&
                  recurring.next_payment_date ? (
                    <motion.div
                      initial={{
                        opacity: 0,
                        scale: 0.9,
                      }}
                      animate={{ opacity: 1, scale: 1 }}
                      className="shrink-0 bg-card p-3 rounded-xl border border-primary/20 text-center @xl/gift:text-right"
                    >
                      <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                        Next gift
                      </p>
                      <p className="text-lg font-semibold text-foreground">
                        {format(
                          parseDisplayDate(recurring.next_payment_date),
                          "MMM d",
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {formatDistanceToNow(
                          parseDisplayDate(recurring.next_payment_date),
                          { addSuffix: true },
                        )}
                      </p>
                    </motion.div>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 gap-4 p-3 bg-card/60 rounded-xl border border-border @min-[18rem]/gift:grid-cols-2 @2xl/gift:grid-cols-4">
                  {[
                    {
                      label: "Total Paid",
                      value: formatCurrency(
                        recurring.total_paid,
                        recurring.currency,
                      ),
                      color: "text-primary",
                    },
                    {
                      label: "Expected",
                      value: formatCurrency(
                        recurring.total_expected,
                        recurring.currency,
                      ),
                    },
                    {
                      label: "Completed",
                      value: `${recurring.payments_completed} payments`,
                    },
                    {
                      label: "Remaining",
                      value:
                        recurring.payments_remaining > 0
                          ? `${recurring.payments_remaining} payments`
                          : "Ongoing",
                    },
                  ].map((item) => (
                    <div key={item.label} className="min-w-0">
                      <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground mb-1">
                        {item.label}
                      </p>
                      <p
                        className={cn(
                          "text-sm font-semibold",
                          item.color || "text-foreground",
                        )}
                      >
                        {item.value}
                      </p>
                    </div>
                  ))}
                </div>

                <div className="mt-4">
                  {progress ? (
                    <>
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                          Progress
                        </span>
                        <span className="text-xs font-semibold text-muted-foreground">
                          {progress.percent}%
                        </span>
                      </div>
                      <Progress
                        value={progress.percent}
                        aria-label={`Recurring gift progress, ${formatCurrency(recurring.amount, recurring.currency)} ${recurring.frequency.toLowerCase()}`}
                      />
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {moneyCurrency(recurring.currency) &&
                      recurring.total_expected === 0
                        ? "Ongoing recurring gift; no fixed total to compare."
                        : MONEY_UNAVAILABLE}
                    </p>
                  )}
                </div>
              </motion.div>
            );
          })}
        </motion.div>
      )}
    </div>
  );
}
