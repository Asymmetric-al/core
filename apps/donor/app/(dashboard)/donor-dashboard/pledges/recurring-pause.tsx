"use client";

import { RecurringPausePreview } from "@asym/api/donate/recurring-contract";
import type {
  RecurringPause,
  RecurringPausePreviewRow,
} from "@asym/api/donate/recurring-contract";
import { useMonthlyPauseReview } from "@asym/database/hooks";
import type { MonthlyChange, MonthlyPauseChoice } from "@asym/database/hooks";
import { Button } from "@asym/ui/components/shadcn/button";
import { Calendar } from "@asym/ui/components/shadcn/calendar";
import {
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { useId, useState } from "react";
import type { Ref } from "react";

import { giftDay, listFormat, money, todayIn } from "./recurring-gift-text";
import type { Detail } from "./recurring-gift-text";

const NO_CHARGE_LATER = "You won’t owe the paused gifts later.";

const blockedText = new Map([
  [
    "card_missing",
    "Your gift is still paused because it has no card to charge. Change the card to start it again.",
  ],
  [
    "card_expired",
    "Your gift is still paused because its card has expired. Change the card to start it again.",
  ],
  [
    "account_disconnected",
    "Your gift is still paused because the organization can’t take payments right now. Contact the organization to start it again.",
  ],
]);

function pausedText(pause: RecurringPause, gift: Detail) {
  const later =
    pause.starts_on !== null && pause.starts_on > todayIn(gift.giving_tz);

  if (!pause.resumes_on) {
    return later && pause.starts_on
      ? `Your pause starts on ${giftDay(pause.starts_on)} and lasts until you resume it.`
      : "Paused indefinitely. Your gift stays paused until you resume it.";
  }

  const next = gift.next_date
    ? `Next gift ${giftDay(gift.next_date)}.`
    : "No gift follows, because your last gift date comes first.";

  const confirming = pause.confirming ? " This change is being confirmed." : "";
  const resumes = `Resumes on ${giftDay(pause.resumes_on)}. ${next}${confirming}`;

  return later && pause.starts_on
    ? `Your pause starts on ${giftDay(pause.starts_on)}. ${resumes}`
    : `Paused — ${resumes}`;
}

function blocked(pause: RecurringPause) {
  const reason =
    blockedText.get(pause.reason ?? "") ??
    "Your gift is still paused because we couldn’t start it again. Contact the organization.";

  return pause.resumes_on
    ? `Paused — Resumes on ${giftDay(pause.resumes_on)}. ${reason}`
    : reason;
}

export const PAUSE_REQUESTED = "Pause requested — being confirmed.";

const pauseStates: Record<
  RecurringPause["state"],
  (pause: RecurringPause, gift: Detail) => string
> = {
  requested: (pause, gift) =>
    pause.first_date && pause.first_date < todayIn(gift.giving_tz)
      ? `${PAUSE_REQUESTED} Your gift on ${giftDay(pause.first_date)} may be charged.`
      : PAUSE_REQUESTED,
  paused: pausedText,
  uncertain: () =>
    "We couldn’t confirm that your gift is paused. It may still be charged. Contact the organization before trying again.",
  failed: (pause) =>
    pause.first_date
      ? `We couldn’t pause your gift, so it is not paused. Your gift on ${giftDay(pause.first_date)} may be charged.`
      : "We couldn’t pause your gift, so it is not paused. It may still be charged.",
  resume_requested: () => "Resume requested, being confirmed.",
  resume_uncertain: () =>
    "We couldn’t confirm that your gift has started again. Contact the organization before trying again.",
  resume_blocked: blocked,
  changed: (pause) =>
    pause.provider_paused
      ? "Your gift is paused at the payment provider. It isn’t charged while it is paused. Contact the organization to start it again."
      : "Your gift was changed at the payment provider. Contact the organization to find out whether it will be charged.",
};

export function pauseText(pause: RecurringPause, gift: Detail) {
  return pauseStates[pause.state](pause, gift);
}

function destinations(gift: Detail) {
  return listFormat.format(
    gift.lines.map(
      (line) => `${line.label} (${money(gift, line.amount_cents)})`,
    ),
  );
}

function notTaken(review: RecurringPausePreviewRow) {
  if (review.paused_count === 0) {
    return "No gift falls in this pause, so none is affected.";
  }

  if (review.paused_count === null) {
    return review.first_paused
      ? `No gifts will be taken from ${giftDay(review.first_paused)} until you resume.`
      : "No gifts will be taken until you resume.";
  }

  if (review.paused_count > review.paused_dates.length) {
    const first = review.first_paused
      ? `, the first on ${giftDay(review.first_paused)}`
      : "";

    return `${review.paused_count} gifts will not be taken${first}.`;
  }

  const dates = listFormat.format(review.paused_dates.map(giftDay));

  return review.paused_count === 1
    ? `This gift will not be taken: ${dates}.`
    : `These gifts will not be taken: ${dates}.`;
}

function followingGifts(first: string, rest: string[]) {
  return rest.length > 0
    ? `${giftDay(first)}, then ${listFormat.format(rest.map(giftDay))}`
    : giftDay(first);
}

function noneFollows(review: RecurringPausePreviewRow) {
  return review.final_date
    ? `No gift follows, because your last gift date is ${giftDay(review.final_date)}.`
    : "No gift follows.";
}

function pauseReview(gift: Detail, review: RecurringPausePreviewRow) {
  const [first, ...rest] = review.next_dates;

  const lines = [
    `Pause your monthly gift of ${money(gift, gift.amount_cents)}: ${destinations(gift)}.`,
  ];

  if (review.today_goes_through && review.starts_on) {
    lines.push(
      `Today’s gift goes through. The pause starts tomorrow, ${giftDay(review.starts_on)}.`,
    );
  } else if (review.today_stays_paused) {
    lines.push("Today’s gift stays paused.");
  } else if (
    review.starts_on &&
    gift.skip?.state === "confirmed" &&
    gift.skip.date === todayIn(gift.giving_tz)
  ) {
    lines.push(
      `Today’s gift stays skipped. The pause starts tomorrow, ${giftDay(review.starts_on)}.`,
    );
  }

  lines.push(notTaken(review));

  if (review.paused_count !== 0) {
    lines.push(NO_CHARGE_LATER);
  }

  if (!review.resumes_on) {
    lines.push("Your gift stays paused until you resume it here.");
  } else if (first) {
    lines.push(
      `Your gift resumes on ${giftDay(review.resumes_on)}. First gift after the pause: ${followingGifts(first, rest)}.`,
    );
  } else {
    lines.push(noneFollows(review));
  }

  if (gift.status === "past_due") {
    lines.push(
      "Your unpaid gift stays unpaid. Pausing doesn’t collect it or cancel it.",
    );
  }

  return lines;
}

function resumeReview(gift: Detail, review: RecurringPausePreviewRow) {
  const [first, ...rest] = review.next_dates;
  const amount = money(gift, gift.amount_cents);

  const noCard =
    gift.pause?.reason === "card_missing" ||
    gift.pause?.reason === "card_expired";

  const card =
    gift.pm_last4 && !noCard
      ? ` from ${gift.pm_brand || "card"} ending in ${gift.pm_last4}`
      : "";

  const lines = [
    ...(review.today_goes_through
      ? [`Today’s gift of ${amount} goes through.`]
      : []),
    first
      ? `Next gift: ${amount}${card} on ${followingGifts(first, rest)}.`
      : noneFollows(review),
    `Destinations: ${destinations(gift)}.`,
  ];

  if (review.today_stays_paused) {
    lines.push("Today’s gift stays paused.");
  }

  if (noCard) {
    lines.push(
      "When we last checked, this gift had no card we can charge. Change the card first, or your next gift may fail.",
    );
  }

  if (!review.today_goes_through) {
    lines.push("Nothing is charged now.");
  }

  return lines;
}

function errorText(error: Error) {
  return "status" in error && error.status !== 500 && error.status !== 503
    ? error.message
    : "We couldn’t load the details of this change. Try again.";
}

const longDay = new Intl.DateTimeFormat("en-US", { dateStyle: "full" });

function localDay(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");

  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, "0")}`;
}

function dayDate(day: string) {
  const [year, month, date] = day.split("-").map(Number);

  return new Date(year ?? 0, (month ?? 1) - 1, date);
}

function dayAfter(day: string, days = 1) {
  const next = dayDate(day);
  next.setDate(next.getDate() + days);

  return next;
}

function startsTomorrow(gift: Detail, today: string) {
  const held =
    gift.pause?.state === "resume_blocked" ||
    gift.pause?.state === "resume_requested";

  const day = dayDate(today);
  const last = new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate();
  const giftDate = Math.min(Number(gift.anchor_date.slice(8, 10)), last);

  return !held && today > gift.anchor_date && day.getDate() === giftDate;
}

type PanelProps = {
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

function Review({
  panel,
  choice,
  confirmLabel,
  explain,
  change,
}: {
  panel: PanelProps;
  choice: MonthlyPauseChoice | null;
  confirmLabel: string;
  explain: (gift: Detail, review: RecurringPausePreviewRow) => string[];
  change: (review: RecurringPausePreviewRow) => MonthlyChange | null;
}) {
  const { gift, donorId, busy, error, submit, reload, close, backRef } = panel;
  const reviewId = useId();

  const review = useMonthlyPauseReview(
    { donorId, groupId: gift.group_id, revision: gift.revision },
    choice,
    RecurringPausePreview,
  );

  const answer = review.isError ? undefined : review.data;
  const outdated = answer !== undefined && answer.revision !== gift.revision;
  const current = outdated ? undefined : answer;
  const request = current ? change(current) : null;

  return (
    <>
      <div id={reviewId} aria-live="polite" className="grid gap-2 empty:hidden">
        {choice && review.isPending ? (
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

type Until = "date" | "self";

export function PausePanel(
  panel: PanelProps & { present: RecurringPause | null },
) {
  const { gift, present, panelId, busy } = panel;
  const id = useId();

  const [until, setUntil] = useState<Until | null>(() => {
    if (!present) {
      return null;
    }

    return present.resumes_on ? "date" : "self";
  });

  const [date, setDate] = useState(present?.resumes_on ?? null);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [today] = useState(() => todayIn(gift.giving_tz));

  const starts =
    present?.starts_on && present.starts_on > today ? present.starts_on : today;

  const earliest = dayAfter(
    starts,
    !present && startsTomorrow(gift, today) ? 2 : 1,
  );

  const unchanged =
    present !== null &&
    (until === "self"
      ? present.resumes_on === null
      : until === "date" && date !== null && date === present.resumes_on);

  let choice: MonthlyPauseChoice | null = null;

  if (until === "self") {
    choice = { action: "pause", resumesOn: null };
  } else if (until === "date" && date) {
    choice = { action: "pause", resumesOn: date };
  }

  function change(review: RecurringPausePreviewRow): MonthlyChange | null {
    if (!review.starts_on || unchanged) {
      return null;
    }

    return {
      action: "pause",
      body: {
        key,
        revision: gift.revision,
        startsOn: review.starts_on,
        resumesOn: review.resumes_on,
      },
    };
  }

  const options: [Until, string][] = [
    ["date", "Resume on a date"],
    ["self", "I’ll resume it myself"],
  ];

  return (
    <div className="grid gap-4 border-t pt-4">
      <FieldSet className="min-w-0 gap-3" disabled={busy}>
        <FieldLegend
          id={panelId}
          tabIndex={-1}
          variant="label"
          className="mb-0"
        >
          When should your gift start again?
        </FieldLegend>
        <RadioGroup
          aria-labelledby={panelId}
          value={until}
          disabled={busy}
          onValueChange={(next) => {
            const matched = options.find(([value]) => value === next);

            if (matched) {
              setUntil(matched[0]);
              setKey(crypto.randomUUID());
            }
          }}
        >
          {options.map(([value, label]) => (
            <Field key={value} orientation="horizontal">
              <RadioGroupItem id={`${id}-${value}`} value={value} />
              <FieldLabel htmlFor={`${id}-${value}`} className="grow">
                <span className="flex min-h-11 items-center">{label}</span>
              </FieldLabel>
            </Field>
          ))}
        </RadioGroup>
        {until === "date" ? (
          <div className="max-w-sm">
            <Calendar
              mode="single"
              required
              aria-label="Day your gift resumes"
              labels={{
                labelDayButton: (day, { today: isToday, selected }) =>
                  `${isToday ? "Today, " : ""}${longDay.format(day)}${selected ? ", selected" : ""}`,
              }}
              size="touch"
              today={dayDate(today)}
              startMonth={dayDate(today)}
              defaultMonth={dayDate(date ?? today)}
              selected={date ? dayDate(date) : undefined}
              disabled={{ before: earliest }}
              onSelect={(next) => {
                setDate(localDay(next));
                setKey(crypto.randomUUID());
              }}
            />
          </div>
        ) : null}
      </FieldSet>
      {until === "date" && !date ? (
        <p className="text-muted-foreground">
          Choose the day your gift resumes. A gift on that day is given.
        </p>
      ) : null}
      {unchanged ? (
        <p className="text-muted-foreground">
          This is how your pause is set now.
        </p>
      ) : null}
      <Review
        panel={panel}
        choice={choice}
        confirmLabel={present ? "Save pause changes" : "Pause giving"}
        explain={pauseReview}
        change={change}
      />
    </div>
  );
}

export function ResumePanel(panel: PanelProps) {
  const [key] = useState(() => crypto.randomUUID());

  return (
    <div className="grid gap-4 border-t pt-4">
      <h3 id={panel.panelId} tabIndex={-1} className="text-sm font-medium">
        Resume your monthly gift
      </h3>
      <Review
        panel={panel}
        choice={{ action: "resume" }}
        confirmLabel="Confirm resume"
        explain={resumeReview}
        change={(review) =>
          review.ends_on
            ? {
                action: "resume",
                body: {
                  key,
                  revision: panel.gift.revision,
                  endsOn: review.ends_on,
                },
              }
            : null
        }
      />
    </div>
  );
}
