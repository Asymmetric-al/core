import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  FILE_WORDS,
  REVIEW_WORDS,
  rowsToDecide,
  rowsToFix,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useRef, useState } from "react";

import { CheckedColumns } from "./checked-columns";
import { GroupCounts } from "./group-counts";
import { GroupLink } from "./group-link";
import { GroupRows } from "./group-rows";
import { confirmImport } from "./import-api";
import type { RowGroup } from "./import-api";
import { SubmitButton } from "./parts";
import type { ReviewAddress } from "./review-address";
import type { StepProps } from "./step-props";
import type { CorrectionDraft } from "./correction-draft";
import type { Decisions } from "./use-decisions";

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
      {plan.new === 0 && onOpen === undefined ? null : (
        <p className="text-muted-foreground">
          {plan.new === 0
            ? FILE_WORDS.noRowsNextStep
            : REVIEW_WORDS.noRunNextStep}
        </p>
      )}
    </div>
  );
}

export function ReviewStep({
  view,
  plan,
  current,
  busy,
  change,
  address,
  replaced,
  checkedAgain,
  counted,
  decisions,
  correction,
  refresh,
  onRowAccess,
  outOfDate,
  onCheck,
  onReplace,
}: StepProps & {
  plan: Plan;
  current: boolean;
  address: ReviewAddress;
  replaced: boolean;
  checkedAgain: boolean;
  counted: boolean;
  decisions: Decisions;
  correction: CorrectionDraft;
  refresh: () => Promise<void>;
  onRowAccess: (current: boolean) => void;
  outOfDate: boolean;
  onCheck: () => void;
  onReplace: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [opened, setOpened] = useState<RowGroup | null>(null);
  const mayOpen = current && view.prepared !== null;
  const wanted = mayOpen && !replaced ? address.group : null;
  const found = view.groups.find((each) => each.group === wanted);

  if (found !== undefined && found.rows > 0 && opened !== wanted) {
    setOpened(wanted);
  }

  const isOpen = found !== undefined && (found.rows > 0 || opened === wanted);
  const group = isOpen ? found.group : null;
  const shown = useRef(group);
  const { leave } = decisions;

  useEffect(() => {
    if (shown.current !== group) {
      shown.current = group;
      leave();
      heading.current?.focus();
    }
  }, [group, leave]);

  const open = mayOpen
    ? (chosen: RowGroup) => {
        address.open(chosen);

        if (chosen === group) {
          heading.current?.focus();
        }
      }
    : undefined;

  const waits = busy || decisions.busy || !counted || !current;

  return (
    <div className="flex min-w-0 max-w-4xl flex-col gap-6">
      {checkedAgain && group === null ? (
        <p className="text-sm font-medium">{REVIEW_WORDS.checkedAgain}</p>
      ) : null}
      <GroupCounts
        groups={view.groups}
        rows={plan.rows}
        current={group}
        onOpen={open}
      />
      {current ? <CheckedColumns overrides={view.overrides ?? []} /> : null}
      {plan.needsCheck ? (
        <p className="text-sm font-medium">
          Check your fixes before you start the import.
        </p>
      ) : null}
      {!plan.needsCheck && view.confirm === null ? (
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
                  requiresRun: true,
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
        {(outOfDate || plan.needsCheck) && mayOpen ? (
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
      {group === null || found === undefined ? null : (
        <GroupRows
          key={`${view.id}/${plan.revision}/${group}/${view.hidden}`}
          view={view}
          group={group}
          label={found.label}
          address={address}
          heading={heading}
          counted={counted}
          decisions={decisions}
          correction={correction}
          refresh={refresh}
          onRowAccess={onRowAccess}
        />
      )}
    </div>
  );
}
