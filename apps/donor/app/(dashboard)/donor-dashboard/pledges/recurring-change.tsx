"use client";

import {
  RecurringChangePreview,
  RecurringDestination,
} from "@asym/api/donate/recurring-contract";
import type {
  RecurringChangePreviewRow,
  RecurringDestinationRow,
} from "@asym/api/donate/recurring-contract";
import {
  useMonthlyDestinations,
  useMonthlyLineReview,
} from "@asym/database/hooks";
import type {
  MonthlyDestination,
  MonthlyLineChoice,
} from "@asym/database/hooks";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { useId, useState } from "react";

import {
  dayOfMonth,
  destinations,
  followingGifts,
  giftDay,
  money,
  todayIn,
} from "./recurring-gift-text";
import type { Detail } from "./recurring-gift-text";
import {
  dayAfter,
  dayDate,
  GiftDayCalendar,
  localDay,
  ReviewStep,
} from "./recurring-review";
import type { PanelProps, ReviewStepProps } from "./recurring-review";

type Line = Detail["lines"][number];

const NOTHING_NOW = "Nothing is charged or refunded now.";

export function lineEnding(line: Line, gift: Detail) {
  return Boolean(
    line.last_date && gift.next_date && line.last_date < gift.next_date,
  );
}

function reviewedDates([first, ...rest]: string[]) {
  return first ? followingGifts(first, rest) : null;
}

function wholeGiftEnds(review: RecurringChangePreviewRow) {
  return review.final_date
    ? `Every part of your monthly gift then has a last day, so the whole gift stops after ${giftDay(review.final_date)}.`
    : null;
}

function destinationReview(gift: Detail, review: RecurringChangePreviewRow) {
  if (!review.line) {
    return [];
  }

  const { label, amount_cents: cents } = review.line;

  return [
    ...(review.today_goes_through
      ? [`Today’s gift still goes to ${label}.`]
      : []),
    `From ${giftDay(review.next_date)}, ${money(gift, cents)} a month goes to ${review.target_label} instead of ${label}.`,
    `Gifts you already gave stay with ${label}.`,
    `The amount, your gift dates and the rest of your gift stay the same. ${NOTHING_NOW}`,
  ];
}

function lastDateReview(gift: Detail, review: RecurringChangePreviewRow) {
  if (!review.line) {
    return [];
  }

  const amount = `${money(gift, review.line.amount_cents)} a month to ${review.line.label}`;
  const dates = reviewedDates(review.next_dates);

  if (!review.last_date) {
    return [
      `Your ${amount} goes on without a last day.`,
      ...(dates ? [`Next gifts: ${dates}.`] : []),
      NOTHING_NOW,
    ];
  }

  const whole = wholeGiftEnds(review);

  return [
    `Your ${amount} ends after ${giftDay(review.last_date)}. A gift on that day is given.`,
    ...(dates ? [`Next gifts to ${review.line.label}: ${dates}.`] : []),
    ...(whole ? [whole] : []),
    ...(!whole && review.rest_cents !== null
      ? [`After that, your monthly total is ${money(gift, review.rest_cents)}.`]
      : []),
    NOTHING_NOW,
  ];
}

function endReview(gift: Detail, review: RecurringChangePreviewRow) {
  if (!review.line) {
    return [];
  }

  const whole = wholeGiftEnds(review);

  return [
    `End your ${money(gift, review.line.amount_cents)} a month to ${review.line.label}.`,
    review.today_goes_through
      ? "Today’s gift still goes through. It is the last one."
      : "No more gifts go there.",
    ...(review.rest_cents === null
      ? []
      : [
          `From ${giftDay(review.next_date)}, your monthly total is ${money(gift, review.rest_cents)}.`,
        ]),
    ...(whole ? [whole] : []),
    `The rest of your gift stays the same. ${NOTHING_NOW}`,
  ];
}

function nextDateReview(gift: Detail, review: RecurringChangePreviewRow) {
  const [first, ...rest] = review.next_dates;

  return [
    ...(first
      ? [
          `Your next gift moves from ${giftDay(review.next_date)} to ${giftDay(first)}.`,
        ]
      : []),
    ...(rest.length > 0
      ? [`After that: ${reviewedDates(rest)}, and so on.`]
      : []),
    `This moves your whole monthly gift of ${money(gift, gift.amount_cents)}: ${destinations(gift)}.`,
    "Your gift keeps its current date until the payment provider confirms the new one. Nothing is charged now.",
  ];
}

function Review({
  choice,
  ...step
}: ReviewStepProps<RecurringChangePreviewRow> & {
  choice: MonthlyLineChoice | null;
}) {
  const { gift, donorId } = step.panel;

  const review = useMonthlyLineReview(
    { donorId, groupId: gift.group_id, revision: gift.revision },
    choice,
    RecurringChangePreview,
  );

  return <ReviewStep {...step} review={review} asked={choice !== null} />;
}

const destinationId = (row: RecurringDestinationRow) =>
  row.fund_id ?? row.missionary_id;

function DestinationPicker({
  panel,
  selected,
  choose,
}: {
  panel: PanelProps;
  selected: RecurringDestinationRow | null;
  choose: (row: RecurringDestinationRow) => void;
}) {
  const { gift, donorId, busy } = panel;
  const id = useId();
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");

  const found = useMonthlyDestinations(
    { donorId, groupId: gift.group_id },
    search,
    RecurringDestination,
  );

  const rows = found.data ?? [];

  return (
    <div className="grid gap-3">
      <form
        role="search"
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(typed.trim());
        }}
      >
        <FieldLabel htmlFor={`${id}-search`}>Find a destination</FieldLabel>
        <div className="flex flex-wrap gap-2">
          <div className="w-full max-w-sm">
            <Input
              id={`${id}-search`}
              type="search"
              maxLength={200}
              value={typed}
              disabled={busy}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
          <Button type="submit" variant="outline" disabled={busy}>
            Search
          </Button>
        </div>
      </form>
      <div role="status" className="text-muted-foreground empty:sr-only">
        {found.isPending ? "Loading destinations…" : null}
        {found.isSuccess && rows.length === 0
          ? "No open destination matches."
          : null}
      </div>
      {found.isError ? (
        <div className="grid justify-items-start gap-2">
          <p role="alert">We couldn’t load the destinations. Try again.</p>
          <Button
            variant="outline"
            disabled={found.isFetching}
            focusableWhenDisabled
            onClick={() => {
              found.refetch().catch(() => undefined);
            }}
          >
            Try again
          </Button>
        </div>
      ) : null}
      {rows.length > 0 ? (
        <div className="max-h-80 overflow-y-auto">
          <RadioGroup
            aria-label="New destination"
            value={selected ? destinationId(selected) : null}
            disabled={busy}
            onValueChange={(next) => {
              const row = rows.find((entry) => destinationId(entry) === next);

              if (row) {
                choose(row);
              }
            }}
          >
            {rows.map((row) => {
              const value = destinationId(row);

              return (
                <Field key={value} orientation="horizontal">
                  <RadioGroupItem id={`${id}-${value}`} value={value} />
                  <FieldLabel htmlFor={`${id}-${value}`} className="grow">
                    <span className="flex min-h-11 items-center wrap-anywhere">
                      {row.label}
                    </span>
                  </FieldLabel>
                </Field>
              );
            })}
          </RadioGroup>
        </div>
      ) : null}
    </div>
  );
}

const targetOf = (row: RecurringDestinationRow): MonthlyDestination =>
  row.fund_id === null
    ? { fundId: null, missionaryId: row.missionary_id }
    : { fundId: row.fund_id, missionaryId: null };

type LineEdit = "destination" | "last-date" | "no-last-date" | "end-line";

function lineEdits(line: Line, gift: Detail): [LineEdit, string][] {
  const ending = lineEnding(line, gift);

  const othersGoOn = gift.lines.some(
    (other) =>
      !other.is_fee_cover &&
      other.line_id !== line.line_id &&
      !lineEnding(other, gift),
  );

  return [
    ...(ending
      ? []
      : [
          ["destination", "Give to another destination"] satisfies [
            LineEdit,
            string,
          ],
        ]),
    [
      "last-date",
      line.last_date ? "Change its last day" : "Give it a last day",
    ],
    ...(line.last_date
      ? [
          ["no-last-date", "Keep giving, with no last day"] satisfies [
            LineEdit,
            string,
          ],
        ]
      : []),
    ...(!ending && othersGoOn
      ? [["end-line", "End this part of my gift"] satisfies [LineEdit, string]]
      : []),
  ];
}

const lineSteps = {
  destination: { confirm: "Change destination", explain: destinationReview },
  "last-date": { confirm: "Save last day", explain: lastDateReview },
  "no-last-date": { confirm: "Keep giving", explain: lastDateReview },
  "end-line": { confirm: "End this part", explain: endReview },
};

function focusQuestion(question: HTMLLegendElement | null) {
  question?.focus();
}

export function LinePanel(panel: PanelProps & { line: Line }) {
  const { gift, line, panelId, busy } = panel;
  const id = useId();
  const [edit, setEdit] = useState<LineEdit | null>(null);
  const [target, setTarget] = useState<RecurringDestinationRow | null>(null);
  const [date, setDate] = useState(line.last_date ?? null);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [today] = useState(() => todayIn(gift.giving_tz));
  const edits = lineEdits(line, gift);
  const lineId = line.line_id;

  const pickedDate =
    date !== null && date !== line.last_date && date >= (gift.next_date ?? "")
      ? date
      : null;

  const choices: Record<LineEdit, MonthlyLineChoice | null> = {
    destination: target && {
      action: "destination",
      lineId,
      ...targetOf(target),
    },
    "last-date": pickedDate
      ? { action: "last-date", lineId, date: pickedDate }
      : null,
    "no-last-date": { action: "last-date", lineId, date: null },
    "end-line": { action: "end-line", lineId },
  };

  const step = edit ? lineSteps[edit] : null;

  return (
    <div className="grid gap-4 border-t pt-4">
      <FieldSet className="min-w-0 gap-3" disabled={busy}>
        <FieldLegend
          ref={focusQuestion}
          id={panelId}
          tabIndex={-1}
          variant="label"
          className="mb-0"
        >
          <span className="wrap-anywhere">
            What should change for {line.label}?
          </span>
        </FieldLegend>
        <RadioGroup
          aria-labelledby={panelId}
          value={edit}
          disabled={busy}
          onValueChange={(next) => {
            const matched = edits.find(([value]) => value === next);

            if (matched) {
              setEdit(matched[0]);
              setKey(crypto.randomUUID());
            }
          }}
        >
          {edits.map(([value, label]) => (
            <Field key={value} orientation="horizontal">
              <RadioGroupItem id={`${id}-${value}`} value={value} />
              <FieldLabel htmlFor={`${id}-${value}`} className="grow">
                <span className="flex min-h-11 items-center">{label}</span>
              </FieldLabel>
            </Field>
          ))}
        </RadioGroup>
      </FieldSet>
      {edits.some(([value]) => value === "end-line") ||
      lineEnding(line, gift) ? null : (
        <p className="text-muted-foreground">
          To end this gift now, go back and choose “Stop monthly gift”.
        </p>
      )}
      {edit === "destination" ? (
        <DestinationPicker
          panel={panel}
          selected={target}
          choose={(row) => {
            setTarget(row);
            setKey(crypto.randomUUID());
          }}
        />
      ) : null}
      {edit === "last-date" ? (
        <div className="grid max-w-sm gap-3">
          <p className="text-muted-foreground">
            Choose the last day on which this part may be given.
          </p>
          <GiftDayCalendar
            label="Last day of this part of your gift"
            today={today}
            selected={date}
            disabled={{ before: dayDate(gift.next_date ?? today) }}
            choose={(next) => {
              setDate(next);
              setKey(crypto.randomUUID());
            }}
          />
        </div>
      ) : null}
      <Review
        panel={panel}
        choice={edit ? choices[edit] : null}
        confirmLabel={step?.confirm ?? "Save change"}
        destructive={edit === "end-line"}
        explain={step?.explain ?? (() => [])}
        change={(review) => {
          const body = {
            key,
            revision: gift.revision,
            lineId,
            nextDate: review.next_date,
          };

          if (edit === "destination") {
            return target
              ? { action: edit, body: { ...body, ...targetOf(target) } }
              : null;
          }

          return edit === "end-line"
            ? { action: edit, body }
            : {
                action: "last-date",
                body: { ...body, lastDate: review.last_date },
              };
        }}
      />
    </div>
  );
}

function giftAfterNext(gift: Detail) {
  const next = dayDate(gift.next_date ?? "");

  const last = new Date(next.getFullYear(), next.getMonth() + 2, 0).getDate();

  return new Date(
    next.getFullYear(),
    next.getMonth() + 1,
    Math.min(dayOfMonth(gift), last),
  );
}

export function NextDatePanel(panel: PanelProps) {
  const { gift, panelId } = panel;
  const [date, setDate] = useState<string | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [today] = useState(() => todayIn(gift.giving_tz));
  const earliest = dayAfter(today, 2);

  return (
    <div className="grid gap-4 border-t pt-4">
      <h3 id={panelId} tabIndex={-1} className="text-sm font-medium">
        When should your next gift be?
      </h3>
      <p className="text-muted-foreground">
        Later gifts follow on the same day of the month.
      </p>
      <div className="max-w-sm">
        <GiftDayCalendar
          label="Day of your next gift"
          today={today}
          selected={date}
          disabled={(day) =>
            day < earliest ||
            day >= giftAfterNext(gift) ||
            localDay(day) === gift.next_date
          }
          choose={(next) => {
            setDate(next);
            setKey(crypto.randomUUID());
          }}
        />
      </div>
      <Review
        panel={panel}
        choice={date ? { action: "next-date", date } : null}
        confirmLabel="Change next gift date"
        explain={nextDateReview}
        change={(review) =>
          date
            ? {
                action: "next-date",
                body: {
                  key,
                  revision: gift.revision,
                  date,
                  nextDate: review.next_date,
                },
              }
            : null
        }
      />
    </div>
  );
}
