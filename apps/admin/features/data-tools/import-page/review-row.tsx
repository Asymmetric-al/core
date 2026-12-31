import {
  ADDITION_WORDS,
  CHANGE_WORDS,
  decisionMade,
  PAGE_WORDS,
  REVIEW_WORDS,
  rowName,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { ReviewRow } from "./import-api";
import { Choice, Notice } from "./parts";
import { Cells, Changes } from "./row-values";
import type { Decisions } from "./use-decisions";

export function Side({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h6 className="text-xs font-medium text-muted-foreground">{title}</h6>
      {children}
    </div>
  );
}

function EarlierDecision({ yours }: { yours: boolean }) {
  const message = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const at = document.activeElement;

    if (
      at === document.body ||
      message.current?.closest("li")?.contains(at) === true
    ) {
      message.current?.focus();
    }
  }, []);

  return (
    <div
      ref={message}
      tabIndex={-1}
      className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <Notice
        title={yours ? REVIEW_WORDS.decidedByYou : REVIEW_WORDS.decidedByOther}
        nextStep={
          yours ? REVIEW_WORDS.decideAgainYours : REVIEW_WORDS.decideAgain
        }
      />
    </div>
  );
}

const noticeOf = ({ decision, choices, notice }: ReviewRow) =>
  choices?.find(({ choice }) => choice === decision?.choice)?.noticeIfChosen ??
  notice;

function DecideRow({
  recordId,
  noticeId,
  row,
  contested,
  search,
  current,
  decisions,
}: {
  row: ReviewRow;
  recordId: string | undefined;
  noticeId: string | undefined;
  contested: boolean;
  search: string;
  current: boolean;
  decisions: Decisions;
}) {
  const { decision, choices, notPossible } = row;

  const idle = current && !decisions.busy;

  const canChoose = (choice: string) =>
    idle &&
    (choice !== "use_match" ||
      !row.matches ||
      (recordId !== undefined &&
        !row.matches.some(
          (person) => person.id === recordId && person.chosen,
        )));

  const others = (choices ?? []).filter(
    ({ choice }) =>
      choice !== decision?.choice ||
      (choice === "use_match" && row.matches !== undefined),
  );

  return (
    <>
      {others.length === 0 ? null : (
        <div
          role="group"
          aria-label={`${decision === null ? REVIEW_WORDS.yourDecision : REVIEW_WORDS.changeDecision}: ${rowName(row.row)}`}
          className="flex flex-wrap gap-2"
        >
          {contested ? (
            <Button
              type="button"
              size="multiline"
              aria-disabled={idle ? undefined : true}
              onClick={() => {
                if (idle) {
                  decisions.keepTheirs(row);
                }
              }}
            >
              {REVIEW_WORDS.keepDecision}
            </Button>
          ) : null}
          {others.map((offered) => (
            <Button
              key={offered.choice}
              type="button"
              variant="outline"
              size="multiline"
              aria-describedby={
                offered.choice === "add_as_new" ? noticeId : undefined
              }
              aria-disabled={canChoose(offered.choice) ? undefined : true}
              onClick={() => {
                if (canChoose(offered.choice)) {
                  decisions.decideRow(
                    row,
                    offered,
                    search,
                    offered.choice === "use_match" ? recordId : undefined,
                  );
                }
              }}
            >
              {offered.label}
            </Button>
          ))}
        </div>
      )}
      {(notPossible ?? []).map(({ choice, label, happened, nextStep }) => (
        <p key={choice} className="text-muted-foreground">
          {label}: {happened} {nextStep}
        </p>
      ))}
    </>
  );
}

function InAsym({ match }: Pick<ReviewRow, "match">) {
  if (match === null) {
    return <p>{REVIEW_WORDS.noPerson}</p>;
  }

  return (
    <p>
      <bdi className="wrap-anywhere">{match.record}</bdi>
      {match.how === null ? null : (
        <span className="text-muted-foreground"> {match.how}</span>
      )}
    </p>
  );
}

export function ReviewRowDetail({
  row,
  hidden,
  collision,
  search,
  current,
  decisions,
}: {
  row: ReviewRow;
  hidden: boolean;
  collision: { readonly yours: boolean } | undefined;
  search: string;
  current: boolean;
  decisions: Decisions;
}) {
  const { cells, problems, reason, address, match, fits, matches, decision } =
    row;

  const notice = noticeOf(row);
  const noticeId = useId();
  const groupId = useId();
  const [picked, setPicked] = useState<string>();

  const selected = matches?.find((person) =>
    picked === undefined ? person.chosen : person.id === picked,
  );

  const changes = matches ? (selected?.changes ?? null) : row.changes;

  const showChanges =
    decision === null ||
    decision.choice === "use_match" ||
    selected !== undefined;

  const hiddenValues = (
    <p className="text-muted-foreground">{PAGE_WORDS.hiddenValues}</p>
  );

  const visible =
    matches && matches.length > 0 ? (
      <RadioGroup
        aria-label={`${REVIEW_WORDS.choosePerson}: ${rowName(row.row)}`}
        value={selected?.id ?? null}
        disabled={!current || decisions.busy}
        onValueChange={(value: string) => setPicked(value)}
      >
        {matches.map((person, index) => (
          <Choice
            key={person.id}
            id={`${groupId}-person-${index}`}
            value={person.id}
            hint={person.restricted ? ADDITION_WORDS.doNotContact : undefined}
          >
            {person.record}
          </Choice>
        ))}
      </RadioGroup>
    ) : (
      <InAsym match={match} />
    );

  return (
    <div className="@container flex min-w-0 flex-col gap-3">
      {collision === undefined ? null : (
        <EarlierDecision key={row.decision?.id} yours={collision.yours} />
      )}
      {problems.map(({ label, happened, nextStep }) => (
        <p key={`${label}/${happened}`} className="wrap-anywhere">
          {label}: {happened}{" "}
          <span className="text-muted-foreground">{nextStep}</span>
        </p>
      ))}
      {decision === null ? null : (
        <p className="font-medium">{decisionMade(decision.label)}</p>
      )}
      {notice === undefined ? null : <p id={noticeId}>{notice}</p>}
      {[reason, address].map((why) =>
        why === null || why === undefined ? null : (
          <p key={why.happened}>
            {why.happened}
            {decision === null ? (
              <span className="text-muted-foreground"> {why.nextStep}</span>
            ) : null}
          </p>
        ),
      )}
      <div className="grid gap-4 @2xl:grid-cols-2">
        <Side title={CHANGE_WORDS.inYourFile}>
          <Cells row={row.row} cells={cells} />
        </Side>
        {reason === null && match === null ? null : (
          <Side title={REVIEW_WORDS.inAsym}>
            {hidden ? hiddenValues : visible}
            {fits === undefined ? null : <p>{fits}</p>}
          </Side>
        )}
      </div>
      {changes === null || !showChanges ? null : (
        <Side
          title={
            row.group === "needs_decision"
              ? REVIEW_WORDS.ifMatched
              : REVIEW_WORDS.changes
          }
        >
          <Changes label={rowName(row.row)} changes={changes} />
        </Side>
      )}
      <DecideRow
        recordId={selected?.id}
        noticeId={notice === undefined ? undefined : noticeId}
        row={row}
        contested={collision !== undefined}
        search={search}
        current={current}
        decisions={decisions}
      />
    </div>
  );
}
