import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  FILE_WORDS,
  REVIEW_WORDS,
  rowsToDecide,
  rowsToFix,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useRef } from "react";

import { GroupCounts } from "./group-counts";
import { GroupLink } from "./group-link";
import { GroupRows } from "./group-rows";
import { confirmImport } from "./import-api";
import type { RowGroup } from "./import-api";
import { SubmitButton } from "./parts";
import { useReviewAddress } from "./review-address";
import type { StepProps } from "./step-props";
import { useDecisions } from "./use-decisions";

const IN_THE_WAY = [
  ["needs_fixing", rowsToFix],
  ["needs_decision", rowsToDecide],
] as const;

type Plan = NonNullable<ImportAnswer["plan"]>;

function NoConfirm({
  view,
  plan,
  onOpen,
}: {
  view: ImportAnswer;
  plan: Plan;
  onOpen: ((group: RowGroup) => void) | undefined;
}) {
  const inTheWay = IN_THE_WAY.flatMap(([group, words]) => {
    const rows = view.groups.find((each) => each.group === group)?.rows ?? 0;

    return rows === 0 ? [] : [{ group, words: words(rows) }];
  });

  if (inTheWay.length > 0) {
    return (
      <div className="flex flex-col gap-2 text-sm">
        <p className="font-medium">{REVIEW_WORDS.notYet}</p>
        <ul className="flex flex-wrap gap-2">
          {inTheWay.map(({ group, words }) => (
            <li key={group}>
              {onOpen === undefined ? (
                words
              ) : (
                <GroupLink
                  group={group}
                  onOpen={onOpen}
                  variant="outline"
                  size="sm"
                >
                  {words}
                </GroupLink>
              )}
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div className="text-sm">
      <p className="font-medium">
        {plan.new === 0 ? FILE_WORDS.noRows : REVIEW_WORDS.noRun}
      </p>
      <p className="text-muted-foreground">
        {plan.new === 0
          ? FILE_WORDS.noRowsNextStep
          : REVIEW_WORDS.noRunNextStep}
      </p>
    </div>
  );
}

export function ReviewStep({
  view,
  plan,
  busy,
  change,
  refresh,
  outOfDate,
  onCheck,
  onReplace,
}: StepProps & {
  plan: Plan;
  refresh: () => Promise<void>;
  outOfDate: boolean;
  onCheck: () => void;
  onReplace: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const address = useReviewAddress();

  const decisions = useDecisions({
    view,
    planRevision: plan.revision,
    refresh,
  });

  const mayOpen = view.prepared !== null;
  const group = mayOpen ? address.group : null;
  const label = view.groups.find((each) => each.group === group)?.label;
  const shown = useRef(group);

  useEffect(() => {
    if (shown.current !== group) {
      shown.current = group;
      heading.current?.focus();
    }
  }, [group]);

  const open = mayOpen
    ? (wanted: RowGroup) => {
        address.open(wanted);

        if (wanted === group) {
          heading.current?.focus();
        }
      }
    : undefined;

  const waits = busy || decisions.busy || !decisions.counted;

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <GroupCounts
        groups={view.groups}
        rows={plan.rows}
        current={group}
        onOpen={open}
      />
      {view.confirm === null ? (
        <NoConfirm view={view} plan={plan} onOpen={open} />
      ) : null}
      <div className="flex flex-wrap gap-3">
        {view.confirm === null ? null : (
          <form
            onSubmit={(event) => {
              event.preventDefault();

              if (!waits) {
                change({
                  same: `confirm/${plan.revision}`,
                  carryOut: async (operationId) =>
                    await confirmImport(view.id, operationId(0), plan.revision),
                });
              }
            }}
          >
            <SubmitButton
              busy={waits}
              busyText={busy ? REVIEW_WORDS.starting : undefined}
            >
              {view.confirm}
            </SubmitButton>
          </form>
        )}
        {outOfDate ? (
          <Button type="button" variant="outline" onClick={onCheck}>
            {REVIEW_WORDS.checkAgain}
          </Button>
        ) : null}
        {mayOpen ? (
          <Button type="button" variant="outline" onClick={onReplace}>
            {FILE_WORDS.replace}
          </Button>
        ) : null}
      </div>
      {group === null || label === undefined ? null : (
        <GroupRows
          key={group}
          view={view}
          planRevision={plan.revision}
          group={group}
          label={label}
          address={address}
          heading={heading}
          decisions={decisions}
          refresh={refresh}
        />
      )}
    </div>
  );
}
