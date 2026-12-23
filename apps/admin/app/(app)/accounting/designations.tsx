"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { centsOf, inDollars, plainAmount } from "./amounts";
import { ChangeForm } from "./change-form";
import { hasText } from "./chart-words";
import { Day, Moment } from "./moment";
import { TextField } from "./text-field";
import { useChartChange } from "./use-chart-change";

import { CHART_REFUSED } from "@asym/api/admin/accounting/chart-answer";
import type { ChartChange } from "./accounting-api";
import type {
  AccountingChart,
  Designation,
} from "@asym/api/admin/accounting/chart-answer";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

function dayProblem(day: string, today: string, last: Designation | null) {
  if (!DAY.test(day) || day < "1900-01-01") {
    return CHART_REFUSED.decided_on_invalid;
  }

  if (day > today) {
    return CHART_REFUSED.decided_on_in_the_future;
  }

  return last && day < last.decidedOn
    ? CHART_REFUSED.decided_on_before_the_last
    : undefined;
}

function DesignationForm({
  chart,
  last,
  pending,
  onSend,
  onCancel,
  children,
}: {
  chart: AccountingChart;
  last: Designation | null;
  pending: boolean;
  onSend: (change: ChartChange) => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const [name, setName] = useState(last?.name ?? "");

  const [amount, setAmount] = useState(
    last ? plainAmount(last.amountCents) : "",
  );

  const [decidedBy, setDecidedBy] = useState(last?.decidedBy ?? "");
  const [decidedOn, setDecidedOn] = useState("");
  const cents = centsOf(amount);

  const amountRight = cents !== null && (cents > 0 || last !== null);

  const send = (reason: string) => {
    if (cents === null) {
      return;
    }

    onSend({
      kind: "designate",
      body: {
        legalEntityId: chart.legalEntityId,
        designationId: last?.designationId ?? null,
        expectedRevision: last?.revision ?? 0,
        name: name.trim(),
        amountCents: cents,
        decidedBy: decidedBy.trim(),
        decidedOn,
        reason,
      },
    });
  };

  return (
    <ChangeForm
      id={id}
      title={last ? `Change ${last.name}` : "Record a board designation"}
      description="Write down what the board decided. This doesn’t move any money."
      reasonLabel="What did the board decide, and where is it written?"
      submitLabel={last ? "Save decision" : "Record designation"}
      pending={pending}
      problems={[
        {
          id: `${id}-name`,
          message: hasText(name, 120)
            ? undefined
            : CHART_REFUSED.designation_name_invalid,
        },
        {
          id: `${id}-amount`,
          message: amountRight
            ? undefined
            : CHART_REFUSED.designation_amount_invalid,
        },
        {
          id: `${id}-by`,
          message: hasText(decidedBy, 200)
            ? undefined
            : CHART_REFUSED.decided_by_invalid,
        },
        {
          id: `${id}-on`,
          message: dayProblem(decidedOn, chart.today, last),
        },
      ]}
      onSubmit={send}
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <>
          <TextField
            id={`${id}-name`}
            label="What is it for?"
            value={name}
            onChange={setName}
            problem={problemOf(`${id}-name`)}
            autoFocus
          />
          <div className="sm:w-56">
            <TextField
              id={`${id}-amount`}
              label="Amount in U.S. dollars"
              description={
                last
                  ? "The new total. Enter 0 to end the designation."
                  : undefined
              }
              value={amount}
              onChange={setAmount}
              problem={problemOf(`${id}-amount`)}
              inputMode="decimal"
            />
          </div>
          <TextField
            id={`${id}-by`}
            label="Who decided?"
            value={decidedBy}
            onChange={setDecidedBy}
            problem={problemOf(`${id}-by`)}
          />
          <div className="sm:w-56">
            <TextField
              id={`${id}-on`}
              label="When did they decide?"
              value={decidedOn}
              onChange={setDecidedOn}
              problem={problemOf(`${id}-on`)}
              type="date"
            />
          </div>
        </>
      )}
    >
      {children}
    </ChangeForm>
  );
}

function Decided({ decision }: { decision: Designation }) {
  return (
    <>
      <p className="wrap-anywhere">
        Decided on <Day on={decision.decidedOn} /> by {decision.decidedBy}
      </p>
      <p className="wrap-anywhere">Why: {decision.reason}</p>
      <p className="wrap-anywhere">
        Recorded <Moment at={decision.recordedAt} />
        {decision.recordedByName ? ` by ${decision.recordedByName}` : null}
      </p>
    </>
  );
}

function DesignationItem({
  latest,
  earlier,
  children,
}: {
  latest: Designation;
  earlier: readonly Designation[];
  children?: ReactNode;
}) {
  return (
    <li className="flex flex-col gap-2 py-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1 basis-40 font-medium wrap-anywhere">
          {latest.name}
        </p>
        <p className="font-medium tabular-nums">
          {latest.amountCents === 0 ? "Ended" : inDollars(latest.amountCents)}
        </p>
        {children}
      </div>
      <div className="flex flex-col gap-0.5 text-muted-foreground">
        <Decided decision={latest} />
      </div>
      {earlier.length > 0 ? (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">Earlier decisions</summary>
          <ul className="flex flex-col gap-3 pt-2 pl-4">
            {earlier.map((decision) => (
              <li key={decision.revision} className="flex flex-col gap-0.5">
                <p className="wrap-anywhere">
                  {decision.name}: {inDollars(decision.amountCents)}
                </p>
                <Decided decision={decision} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}

export function Designations({
  chart,
  canManage,
}: {
  chart: AccountingChart;
  canManage: boolean;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  const [task, setTask] = useState<{ designationId: string | null } | null>(
    null,
  );

  const change = useChartChange(chart, heading, () => setTask(null));

  const latest = chart.designations.filter(
    ({ designationId, revision }) =>
      !chart.designations.some(
        (other) =>
          other.designationId === designationId && other.revision > revision,
      ),
  );

  const leave = () => {
    setTask(null);
    change.reset();
    heading.current?.focus();
  };

  const open = (designationId: string | null) => {
    change.reset();
    setTask({ designationId });
  };

  const last =
    latest.find(({ designationId }) => designationId === task?.designationId) ??
    null;

  const writing = canManage && task !== null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight outline-none"
        >
          What the board set aside
        </h2>
        <p className="text-sm text-muted-foreground">
          Money your board sets aside stays in net assets without donor
          restrictions. It’s neither income nor a donor’s restriction, and the
          board can change it.
        </p>
      </div>
      {change.savedUnseen}
      {writing ? (
        <DesignationForm
          key={task.designationId}
          chart={chart}
          last={last}
          pending={change.pending}
          onSend={change.send}
          onCancel={leave}
        >
          {change.problem}
        </DesignationForm>
      ) : (
        <>
          {change.problem}
          {canManage ? (
            <Button
              variant="outline"
              className="self-start"
              onClick={() => open(null)}
            >
              Record designation
            </Button>
          ) : null}
        </>
      )}
      {latest.length > 0 ? (
        <>
          <p className="text-sm">
            Set aside today:{" "}
            <span className="font-medium tabular-nums">
              {inDollars(chart.designatedCents)}
            </span>
          </p>
          <ul
            aria-labelledby={headingId}
            className="flex flex-col divide-y divide-border"
          >
            {latest.map((designation) => (
              <DesignationItem
                key={designation.designationId}
                latest={designation}
                earlier={chart.designations.filter(
                  ({ designationId, revision }) =>
                    designationId === designation.designationId &&
                    revision < designation.revision,
                )}
              >
                {canManage && !writing && designation.amountCents > 0 ? (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Change ${designation.name}`}
                    onClick={() => open(designation.designationId)}
                  >
                    Change
                  </Button>
                ) : null}
              </DesignationItem>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          The board hasn’t set anything aside in these books.
        </p>
      )}
    </section>
  );
}
