import {
  CHANGE_WORDS,
  decisionMade,
  PAGE_WORDS,
  REVIEW_WORDS,
  rowName,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";

import type { ReviewRow } from "./import-api";
import { Notice } from "./parts";
import { Cells, Changes } from "./row-values";
import type { Decisions } from "./use-decisions";

function Side({ title, children }: { title: string; children: ReactNode }) {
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

function DecideRow({
  row,
  contested,
  search,
  current,
  decisions,
}: {
  row: ReviewRow;
  contested: boolean;
  search: string;
  current: boolean;
  decisions: Decisions;
}) {
  const { decision, choices, notPossible } = row;
  const noticeId = useId();

  const notice =
    choices?.find(({ choice }) => choice === decision?.choice)
      ?.noticeIfChosen ?? row.notice;

  const idle = current && !decisions.busy;

  const others = (choices ?? []).filter(
    ({ choice }) => choice !== decision?.choice,
  );

  return (
    <>
      {decision === null ? null : (
        <p className="font-medium">{decisionMade(decision.label)}</p>
      )}
      {choices !== null && notice !== undefined ? (
        <p id={noticeId}>{notice}</p>
      ) : null}
      {others.length === 0 ? null : (
        <div
          role="group"
          aria-label={`${decision === null ? REVIEW_WORDS.yourDecision : REVIEW_WORDS.changeDecision}: ${rowName(row.row)}`}
          className="flex flex-wrap gap-2"
        >
          {contested ? (
            <Button
              type="button"
              size="sm"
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
              size="sm"
              aria-describedby={
                offered.choice === "add_as_new" && notice !== undefined
                  ? noticeId
                  : undefined
              }
              aria-disabled={idle ? undefined : true}
              onClick={() => {
                if (idle) {
                  decisions.decideRow(row, offered, search);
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
  const { cells, problems, reason, address, notice, match, fits, changes } =
    row;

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
      {row.choices === null && notice !== undefined ? <p>{notice}</p> : null}
      {[reason, address].map((why) =>
        why === null || why === undefined ? null : (
          <p key={why.happened}>
            {why.happened}{" "}
            <span className="text-muted-foreground">{why.nextStep}</span>
          </p>
        ),
      )}
      <div className="grid gap-4 @2xl:grid-cols-2">
        <Side title={CHANGE_WORDS.inYourFile}>
          <Cells row={row.row} cells={cells} />
        </Side>
        {reason === null && match === null ? null : (
          <Side title={REVIEW_WORDS.inAsym}>
            {hidden ? (
              <p className="text-muted-foreground">{PAGE_WORDS.hiddenValues}</p>
            ) : (
              <InAsym match={match} />
            )}
            {fits === undefined ? null : <p>{fits}</p>}
          </Side>
        )}
      </div>
      {changes === null ? null : (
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
        row={row}
        contested={collision !== undefined}
        search={search}
        current={current}
        decisions={decisions}
      />
    </div>
  );
}
