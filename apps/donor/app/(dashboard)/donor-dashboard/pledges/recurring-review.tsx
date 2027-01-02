"use client";

import type { MonthlyChange } from "@asym/database/hooks";
import { Button } from "@asym/ui/components/shadcn/button";
import { Calendar } from "@asym/ui/components/shadcn/calendar";
import type { UseQueryResult } from "@tanstack/react-query";
import { useId } from "react";
import type { ComponentProps, Ref } from "react";

import type { Detail } from "./recurring-gift-text";

function errorText(error: Error) {
  return "status" in error && error.status !== 500 && error.status !== 503
    ? error.message
    : "We couldn’t load the details of this change. Try again.";
}

const longDay = new Intl.DateTimeFormat("en-US", { dateStyle: "full" });

export function localDay(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");

  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, "0")}`;
}

export function dayDate(day: string) {
  const [year, month, date] = day.split("-").map(Number);

  return new Date(year ?? 0, (month ?? 1) - 1, date);
}

export function dayAfter(day: string, days = 1) {
  const next = dayDate(day);
  next.setDate(next.getDate() + days);

  return next;
}

export type PanelProps = {
  panelId: string;
  backRef: Ref<HTMLButtonElement>;
  donorId: string;
  gift: Detail;
  busy: boolean;
  error: string;
  submit: (change: MonthlyChange) => void;
  reload: () => void;
  close: () => void;
};

export type ReviewStepProps<T> = {
  panel: PanelProps;
  confirmLabel: string;
  destructive?: boolean;
  explain: (gift: Detail, review: T) => string[];
  change: (review: T) => MonthlyChange | null;
};

export function ReviewStep<T extends { revision: number }>({
  panel,
  review,
  asked,
  confirmLabel,
  destructive = false,
  explain,
  change,
}: ReviewStepProps<T> & {
  review: UseQueryResult<T>;
  asked: boolean;
}) {
  const { gift, busy, error, submit, reload, close, backRef } = panel;
  const reviewId = useId();
  const answer = review.isError ? undefined : review.data;
  const outdated = answer !== undefined && answer.revision !== gift.revision;
  const current = outdated ? undefined : answer;
  const request = current ? change(current) : null;

  return (
    <>
      <div id={reviewId} aria-live="polite" className="grid gap-2 empty:hidden">
        {asked && review.isPending ? (
          <p className="text-muted-foreground">Working out your gift dates…</p>
        ) : null}
        {current
          ? explain(gift, current).map((line) => (
              <p key={line} className="wrap-anywhere">
                {line}
              </p>
            ))
          : null}
      </div>
      {outdated ? (
        <div className="grid justify-items-start gap-2">
          <p role="alert">
            This gift has changed since you opened it, so nothing was changed
            here.
          </p>
          <Button
            variant="outline"
            size="multiline"
            className="max-w-full"
            onClick={reload}
          >
            Show its current details
          </Button>
        </div>
      ) : null}
      {review.isError ? (
        <div className="grid justify-items-start gap-2">
          <p role="alert">{errorText(review.error)}</p>
          <Button
            variant="outline"
            size="multiline"
            className="max-w-full"
            disabled={review.isFetching}
            focusableWhenDisabled
            onClick={() => {
              review.refetch().catch(() => undefined);
            }}
          >
            Try again
          </Button>
        </div>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={destructive ? "destructive" : "default"}
          size="multiline"
          className="max-w-full"
          aria-describedby={reviewId}
          disabled={busy || !request}
          onClick={() => {
            if (request) {
              submit(request);
            }
          }}
        >
          {busy ? "Working…" : confirmLabel}
        </Button>
        <Button
          ref={backRef}
          variant="outline"
          size="multiline"
          className="max-w-full"
          disabled={busy}
          onClick={close}
        >
          Back
        </Button>
      </div>
    </>
  );
}

export function GiftDayCalendar({
  label,
  today,
  selected,
  disabled,
  choose,
}: {
  label: string;
  today: string;
  selected: string | null;
  disabled: ComponentProps<typeof Calendar>["disabled"];
  choose: (day: string) => void;
}) {
  return (
    <Calendar
      mode="single"
      required
      aria-label={label}
      labels={{
        labelDayButton: (day, { today: isToday, selected: isSelected }) =>
          `${isToday ? "Today, " : ""}${longDay.format(day)}${isSelected ? ", selected" : ""}`,
      }}
      size="touch"
      today={dayDate(today)}
      startMonth={dayDate(today)}
      defaultMonth={dayDate(selected ?? today)}
      selected={selected ? dayDate(selected) : undefined}
      disabled={disabled}
      onSelect={(next) => choose(localDay(next))}
    />
  );
}
