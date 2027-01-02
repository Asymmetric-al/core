"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { WaitsForCheck } from "./book-check";
import { RadioQuestion } from "./books-form";
import { ChangeForm } from "./change-form";
import { CloseMonth } from "./close";
import { inDollars } from "./amounts";
import { REGION_WORDS } from "./entries-words";
import { Day, Moment, useMonthName } from "./moment";
import {
  STATE_WORDS,
  STEP_WORDS,
  changeWords,
  fiscalYears,
  lastCloseOf,
  nextSteps,
  waitWords,
} from "./periods-words";
import { SECTIONS } from "./section-ids";
import { useBookHold } from "./use-book-check";
import { useCloseChange } from "./use-close";
import { PeriodsStatus, usePeriodChange, usePeriods } from "./use-periods";

import type {
  AccountingPeriods,
  Period,
  PeriodAction,
  PeriodChange,
  SharedCost,
} from "@asym/api/admin/accounting/periods-answer";
import type { PeriodAsked } from "./accounting-api";
import type { Step } from "./periods-words";
import type { Sending } from "./use-change";

interface Task {
  step: Step;
  period: Period;
  revision: number;
  hasLater: boolean;
}

function PeriodForm({
  task: { step, period, revision, hasLater },
  shown,
  sending,
  onCancel,
  children,
}: {
  task: Task;
  shown: AccountingPeriods;
  sending: Sending<PeriodAsked>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const month = useMonthName()(period.periodStart);
  const [fully, setFully] = useState(false);
  const closing = step !== "reopen";
  const hard = period.state === "hard_closed";

  const reopening: PeriodAction =
    hard && !fully ? "reopen_to_soft_closed" : "reopen_to_open";

  const opens =
    reopening === "reopen_to_soft_closed"
      ? "It goes back to soft closed."
      : "Any entry can go into it again.";

  const later = hasLater
    ? " It and every later month you closed will be out of date until you close them again, in order."
    : "";

  return (
    <ChangeForm
      id={id}
      title={closing ? `Soft close ${month}?` : `Reopen ${month}?`}
      description={
        closing
          ? "After this, only someone with that right can add reconciling and adjusting entries or let a release in. You can reopen it."
          : `${opens}${later}`
      }
      reasonLabel={
        closing ? "What did you check?" : "Why are you reopening it?"
      }
      submitLabel={closing ? STEP_WORDS[step] : "Reopen month"}
      sending={sending}
      problems={[]}
      changeOf={(reason): PeriodAsked => ({
        legalEntityId: shown.legalEntityId,
        action: closing ? "soft_close" : reopening,
        periodStart: period.periodStart,
        expectedRevision: revision,
        reason,
      })}
      onCancel={onCancel}
      renderQuestion={() =>
        hard && shown.mayOpenFully ? (
          <RadioQuestion
            id={`${id}-extent`}
            question="How far do you want to open it?"
            options={[
              { value: "soft", title: "Back to soft closed" },
              { value: "fully", title: "Fully, so that any entry can go in" },
            ]}
            value={fully ? "fully" : "soft"}
            onChange={(value) => setFully(value === "fully")}
            problem={undefined}
          />
        ) : null
      }
    >
      {children}
    </ChangeForm>
  );
}

function Changed({ change }: { change: PeriodChange }) {
  return (
    <>
      <p className="wrap-anywhere">
        {changeWords(change)} <Moment at={change.changedAt} />
        {change.changedByName ? ` by ${change.changedByName}` : null}
      </p>
      <p className="wrap-anywhere">Why: {change.reason}</p>
    </>
  );
}

function SharedCosts({ costs }: { costs: readonly SharedCost[] }) {
  return (
    <div className="flex flex-col gap-0.5 text-muted-foreground">
      <p>
        Shared costs still to divide before this month can close for good. Post
        an entry that moves them to program, management or fundraising, on the
        same account and fund.
      </p>
      <ul className="flex list-disc flex-col gap-0.5 pl-5">
        {costs.map((cost) => (
          <li
            key={`${cost.fundId}-${cost.accountId}-${cost.activityRegion}`}
            className="wrap-anywhere"
          >
            {cost.fundName ?? "No fund"} · {cost.accountNumber}{" "}
            {cost.accountName} · {REGION_WORDS[cost.activityRegion].title}:{" "}
            <span className="tabular-nums">
              {inDollars(Math.abs(cost.amountCents))}
            </span>
            {cost.amountCents < 0 ? " too much divided" : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function PeriodItem({
  period,
  mayOpenFully,
  children,
}: {
  period: Period;
  mayOpenFully: boolean;
  children: ReactNode;
}) {
  const month = useMonthName()(period.periodStart);
  const { title, variant } = STATE_WORDS[period.state];
  const [latest, ...earlier] = period.changes;
  const waits = waitWords(period, mayOpenFully);

  return (
    <li className="flex flex-col gap-2 py-3 text-sm">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium">{month}</p>
          <Badge variant={variant}>{title}</Badge>
          {period.outOfDate ? (
            <Badge variant="warning">Close again</Badge>
          ) : null}
        </div>
        {children}
      </div>
      {latest || waits ? (
        <div className="flex flex-col gap-0.5 text-muted-foreground">
          {latest ? <Changed change={latest} /> : null}
          {waits ? <p>{waits}</p> : null}
        </div>
      ) : null}
      {period.sharedCosts.length > 0 ? (
        <SharedCosts costs={period.sharedCosts} />
      ) : null}
      {earlier.length > 0 ? (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">
            Earlier changes<span className="sr-only"> to {month}</span>
          </summary>
          <ul className="flex flex-col gap-3 pt-2 pl-4">
            {earlier.map((change) => (
              <li key={change.sequence} className="flex flex-col gap-0.5">
                <Changed change={change} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}

function FiscalYear({
  start,
  periods,
  mayOpenFully,
  children,
}: {
  start: string;
  periods: readonly Period[];
  mayOpenFully: boolean;
  children: (period: Period) => ReactNode;
}) {
  const headingId = useId();
  const lastClose = lastCloseOf(periods);

  return (
    <div className="flex flex-col">
      <h3 id={headingId} className="text-sm font-medium">
        Fiscal year from <Day on={start} />
      </h3>
      {lastClose ? (
        <p className="pt-1 text-sm text-muted-foreground wrap-anywhere">
          This fiscal year is closed. The last month was closed for good{" "}
          <Moment at={lastClose.changedAt} />
          {lastClose.changedByName ? ` by ${lastClose.changedByName}` : null}.
        </p>
      ) : null}
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border"
      >
        {periods.map((period) => (
          <PeriodItem
            key={period.periodStart}
            period={period}
            mayOpenFully={mayOpenFully}
          >
            {children(period)}
          </PeriodItem>
        ))}
      </ul>
    </div>
  );
}

function StepButtons({
  period,
  mayOpenFully,
  waitsId,
  onStep,
}: {
  period: Period;
  mayOpenFully: boolean;
  waitsId: string | null;
  onStep: (step: Step) => void;
}) {
  const month = useMonthName()(period.periodStart);
  const steps = nextSteps(period, mayOpenFully);

  return steps.length > 0 ? (
    <span className="flex flex-wrap gap-2">
      {steps.map((step) => (
        <Button
          key={step}
          variant="outline"
          size="sm"
          aria-label={`${STEP_WORDS[step]} ${month}`}
          disabled={waitsId !== null}
          focusableWhenDisabled
          aria-describedby={waitsId ?? undefined}
          onClick={() => onStep(step)}
        >
          {STEP_WORDS[step]}
        </Button>
      ))}
    </span>
  ) : null;
}

function TaskForm({
  task,
  shown,
  change,
  forGood,
  onCancel,
}: {
  task: Task;
  shown: AccountingPeriods;
  change: ReturnType<typeof usePeriodChange>;
  forGood: ReturnType<typeof useCloseChange>;
  onCancel: () => void;
}) {
  return task.step === "close_for_good" ? (
    <CloseMonth
      legalEntityId={shown.legalEntityId}
      periodStart={task.period.periodStart}
      sending={forGood.sending}
      onCancel={onCancel}
    >
      {forGood.problem}
    </CloseMonth>
  ) : (
    <PeriodForm
      task={task}
      shown={shown}
      sending={change.sending}
      onCancel={onCancel}
    >
      {change.problem}
    </PeriodForm>
  );
}

function PeriodList({
  shown,
  canManage,
}: {
  shown: AccountingPeriods;
  canManage: boolean;
}) {
  const headingId = SECTIONS.periods;
  const heading = useRef<HTMLHeadingElement>(null);
  const [task, setTask] = useState<Task | null>(null);
  const change = usePeriodChange(shown, heading, () => setTask(null));
  const forGood = useCloseChange(shown, heading, () => setTask(null));
  const { current, earlier, needsWork } = fiscalYears(shown);
  const waitsId = useId();
  const held = useBookHold() !== null;

  const startAgain = () => {
    change.reset();
    forGood.reset();
  };

  const leave = () => {
    setTask(null);
    startAgain();
    heading.current?.focus();
  };

  const writing = canManage && task !== null;

  const buttonsFor = (period: Period) =>
    canManage && !writing ? (
      <StepButtons
        period={period}
        mayOpenFully={shown.mayOpenFully}
        waitsId={held ? waitsId : null}
        onStep={(step) => {
          startAgain();
          setTask({
            step,
            period,
            revision: shown.revision,
            hasLater: shown.periods.some(
              ({ periodStart, state }) =>
                periodStart > period.periodStart && state !== "open",
            ),
          });
        }}
      />
    ) : null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight outline-none"
        >
          Periods
        </h2>
        <p className="text-sm text-muted-foreground">
          Soft close each month once you’ve checked it, in order. Then close it
          for good. That is the hard close: nothing more goes in.
          {shown.twoPeople
            ? " Your organization asks for a second person: someone other than the one who last soft closed or reopened the month closes it for good."
            : null}
        </p>
        {canManage ? (
          <WaitsForCheck id={waitsId} />
        ) : (
          <p className="text-sm text-muted-foreground">
            Finance staff and administrators of this organization can close and
            reopen months.
          </p>
        )}
      </div>
      {change.saved}
      {forGood.saved}
      {writing ? (
        <TaskForm
          key={task.period.periodStart}
          task={task}
          shown={shown}
          change={change}
          forGood={forGood}
          onCancel={leave}
        />
      ) : (
        <>
          {change.problem}
          {forGood.problem}
        </>
      )}
      {current ? (
        <FiscalYear {...current} mayOpenFully={shown.mayOpenFully}>
          {buttonsFor}
        </FiscalYear>
      ) : (
        <p className="text-sm text-muted-foreground">
          These books have no months yet.
        </p>
      )}
      {earlier.length > 0 ? (
        <details open={needsWork}>
          <summary className="cursor-pointer text-sm font-medium">
            Earlier fiscal years
          </summary>
          <div className="flex flex-col gap-6 pt-4">
            {earlier.map((year) => (
              <FiscalYear
                key={year.start}
                {...year}
                mayOpenFully={shown.mayOpenFully}
              >
                {buttonsFor}
              </FiscalYear>
            ))}
          </div>
        </details>
      ) : null}
    </section>
  );
}

export function Periods({ canManage }: { canManage: boolean }) {
  const reading = usePeriods();
  const { shown } = reading;

  return (
    <>
      <PeriodsStatus {...reading} />
      {shown?.state === "native" ? (
        <PeriodList shown={shown} canManage={canManage} />
      ) : null}
    </>
  );
}
