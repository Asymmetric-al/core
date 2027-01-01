"use client";

import type {
  ReconcilableAccount,
  Reconciliation,
} from "@asym/api/admin/accounting/reconciliation-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";

import { counted } from "../bank-words";
import { Day, useDayName } from "../moment";
import { AcceptEvidence } from "./accept-evidence";
import { VIEW_TITLES, moneyWords } from "./reconciliation-words";
import { useReconciliations } from "./use-reconciliation";

type Past = ReconcilableAccount["reconciliations"];

const finishedOf = (past: Past) =>
  past
    .filter(({ state }) => state === "finished")
    .sort((one, other) => one.number - other.number);

const LISTED = new Intl.ListFormat("en-US", { type: "conjunction" });

const MOST_CHANGES = 100;

function Changed({
  changes,
  limited = true,
  title,
  children,
}: {
  changes: Reconciliation["evidenceChanges"];
  limited?: boolean;
  title: string;
  children: ReactNode;
}) {
  return (
    <Alert variant="warning" role="note">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        {children}
        {changes.length > 0 ? (
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {changes.map((one) => (
              <li
                key={`${one.observationId}-${one.change}`}
                className="wrap-anywhere"
              >
                {one.change === "gone" ? "No longer there" : "New"}:{" "}
                <Day on={one.date} />, {moneyWords(one.amountCents)}
                {one.description ? ` · ${one.description}` : null}
              </li>
            ))}
          </ul>
        ) : null}
        {limited && changes.length >= MOST_CHANGES ? (
          <p>The first {MOST_CHANGES} are shown. There can be more.</p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function EarlierChanged({ shown }: { shown: Reconciliation }) {
  const dayName = useDayName();

  if (shown.earlierChangedTo === null) {
    return null;
  }

  const day = dayName(shown.earlierChangedTo);

  const why = `The one to ${day} doesn’t count as reconciled, because its bank evidence changed.`;

  const { matchToTakeApart: lost, earlierChangedTo } = shown;

  const inTheMeantime = (where: string) =>
    lost?.endDate === earlierChangedTo
      ? `Until then you can’t finish this one. Asym also doesn’t offer to enter a row here, because its entry may already be in your books, ${where}.`
      : "Until then you can’t finish this one.";

  const whatToDo = () => {
    if (shown.state !== "working") {
      return `${why} It comes before this one, so this one doesn’t either. To put it right, reopen the finished ones, the last one first, back to that one.`;
    }

    return shown.earlierChangedState === "working"
      ? `The one to ${day} isn’t finished, and one of its matches lost a bank row. Put it right first: open that one and take the match apart under “${VIEW_TITLES.matches}”. ${inTheMeantime("in that match")}`
      : `${why} Put it right first: reopen the finished ones, the last one first, back to that one. ${inTheMeantime("matched in the earlier one")}`;
  };

  return (
    <Alert variant="warning" role="note">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>An earlier one changed</AlertTitle>
      <AlertDescription>{whatToDo()}</AlertDescription>
    </Alert>
  );
}

function LostElsewhere({ shown }: { shown: Reconciliation }) {
  const dayName = useDayName();
  const { matchToTakeApart: lost, reconciliationId, earlierChangedTo } = shown;

  if (
    lost === null ||
    lost.reconciliationId === reconciliationId ||
    lost.endDate === earlierChangedTo
  ) {
    return null;
  }

  const howTo =
    lost.state === "working"
      ? `Open that one and take the match apart under “${VIEW_TITLES.matches}”.`
      : `Reopen the finished ones, the last one first, back to that one. Then take the match apart under “${VIEW_TITLES.matches}”.`;

  return (
    <Alert variant="warning" role="note">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>A match lost its bank row</AlertTitle>
      <AlertDescription>
        {`It is in the one to ${dayName(lost.endDate)}. ${howTo} Until then Asym doesn’t offer to enter a row here, because its entry may already be in your books, in that match.`}
      </AlertDescription>
    </Alert>
  );
}

function FinishedEvidence({ shown }: { shown: Reconciliation }) {
  const dayName = useDayName();
  const { data } = useReconciliations();

  const past =
    data?.bankAccounts.find(
      ({ bankAccountId }) => bankAccountId === shown.bankAccountId,
    )?.reconciliations ?? [];

  const later = finishedOf(past).filter(({ number }) => number > shown.number);
  const days = LISTED.format(later.map(({ endDate }) => dayName(endDate)));

  const howToReopen = () => {
    if (shown.canReopen) {
      return "Reopen it to put it right.";
    }

    if (later.length === 0) {
      return "First reopen every later one, the last one first. Then reopen this one to put it right.";
    }

    return later.length === 1
      ? `First reopen the later one, to ${days}. Then reopen this one to put it right.`
      : `First reopen the later ones, the last one first: to ${days}. Then reopen this one to put it right.`;
  };

  return (
    <>
      {shown.evidenceChanges.length > 0 ? (
        <AcceptEvidence
          key={shown.reconciliationId}
          reconciliationId={shown.reconciliationId}
        >
          {(answer) => (
            <Changed
              changes={answer?.items ?? shown.evidenceChanges}
              limited={!answer}
              title="The bank evidence changed"
            >
              <p>
                It’s no longer what this reconciliation was finished with, so it
                doesn’t count as reconciled. {howToReopen()}
              </p>
            </Changed>
          )}
        </AcceptEvidence>
      ) : null}
      <EarlierChanged shown={shown} />
    </>
  );
}

export function EvidenceChanged({ shown }: { shown: Reconciliation }) {
  if (shown.state === "finished") {
    return <FinishedEvidence shown={shown} />;
  }

  const broken = shown.figures.matchesBroken;

  return (
    <>
      <EarlierChanged shown={shown} />
      <LostElsewhere shown={shown} />
      {shown.evidenceChanges.length === 0 && broken === 0 ? null : (
        <Changed
          changes={shown.evidenceChanges}
          title="The bank evidence changed"
        >
          <p>
            {`${counted(broken, "match", "matches")} ${broken === 1 ? "holds" : "hold"} a bank row that no longer counts. ${broken === 1 ? "Take it" : "Take them"} apart under “${VIEW_TITLES.matches}”. Until then Asym doesn’t offer to enter a row, because its entry may be in ${broken === 1 ? "that match" : "one of them"}.`}
          </p>
        </Changed>
      )}
    </>
  );
}
