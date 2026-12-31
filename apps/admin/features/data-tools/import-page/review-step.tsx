import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  FILE_WORDS,
  groupChanged,
  REVIEW_WORDS,
  rowsToDecide,
  rowsToFix,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useId, useRef, useState } from "react";

import { CheckedColumns } from "./checked-columns";
import { GroupCounts } from "./group-counts";
import { GroupLink } from "./group-link";
import { GroupRows } from "./group-rows";
import { confirmImport } from "./import-api";
import type { RowGroup } from "./import-api";
import { ColumnsLeftOut, FieldsNotWritten } from "./not-taken";
import { Notice, SubmitButton, TryAgain } from "./parts";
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
  readImportAgain,
}: {
  view: ImportAnswer;
  plan: Plan;
  onOpen: ((group: RowGroup) => void) | undefined;
  readImportAgain: () => Promise<object>;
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
                  size="multiline"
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

  if (view.cannotConfirm !== null) {
    return null;
  }

  if (view.confirmUnchecked) {
    return (
      <div className="text-sm">
        <p className="font-medium">{REVIEW_WORDS.runUnchecked}</p>
        <TryAgain query={{ refetch: readImportAgain }} />
      </div>
    );
  }

  const hasNoRows = plan.new + plan.updates === 0;

  return (
    <div className="text-sm">
      <p className="font-medium">
        {hasNoRows ? FILE_WORDS.noRows : REVIEW_WORDS.noRun}
      </p>
      {hasNoRows && onOpen === undefined ? null : (
        <p className="text-muted-foreground">
          {hasNoRows ? FILE_WORDS.noRowsNextStep : REVIEW_WORDS.noRunNextStep}
        </p>
      )}
    </div>
  );
}

function WhatChanged({
  groups,
}: {
  groups: NonNullable<ImportAnswer["whatChanged"]>;
}) {
  const heading = useId();

  return (
    <div className="text-sm">
      <p id={heading} className="font-medium">
        {REVIEW_WORDS.whatChanged}
      </p>
      <ul aria-labelledby={heading} className="text-muted-foreground">
        {groups.map(({ group, label, before, now }) => (
          <li key={group}>{groupChanged(label, before, now)}</li>
        ))}
      </ul>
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
  unsaved,
  decisions,
  correction,
  refresh,
  readImportAgain,
  isRefreshed,
  behind,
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
  unsaved: string | undefined;
  decisions: Decisions;
  correction: CorrectionDraft;
  refresh: () => Promise<void>;
  readImportAgain: () => Promise<object>;
  isRefreshed: boolean;
  behind: boolean;
  onRowAccess: (current: boolean) => void;
  outOfDate: boolean;
  onCheck: () => void;
  onReplace: () => void;
}) {
  const ends = useId();
  const note = useId();
  const held = useId();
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

  const besideConfirm = [
    ...(unsaved === undefined ? [] : [held]),
    ...(view.confirmNote === null ? [] : [note]),
    ...(view.accessEnds === null ? [] : [ends]),
  ];

  return (
    <div className="flex min-w-0 max-w-4xl flex-col gap-6">
      {checkedAgain && group === null ? (
        <p className="text-sm font-medium">{REVIEW_WORDS.checkedAgain}</p>
      ) : null}
      {view.whatChanged === null ? null : (
        <WhatChanged groups={view.whatChanged} />
      )}
      <GroupCounts
        groups={view.groups}
        rows={plan.rows}
        current={group}
        onOpen={open}
      />
      <FieldsNotWritten fields={view.notWritten} />
      <ColumnsLeftOut columns={view.leftOut} />
      <CheckedColumns overrides={view.overrides ?? []} />
      {view.cannotConfirm === null || view.readingChanged ? null : (
        <Notice
          title={view.cannotConfirm.happened}
          nextStep={view.cannotConfirm.nextStep}
        />
      )}
      {view.confirm === null ? (
        <NoConfirm
          view={view}
          plan={plan}
          onOpen={open}
          readImportAgain={readImportAgain}
        />
      ) : null}
      {view.confirm === null || unsaved === undefined || behind ? null : (
        <p id={held} className="text-sm">
          {unsaved}
        </p>
      )}
      {view.confirm === null || view.confirmNote === null || behind ? null : (
        <p id={note} className="text-sm">
          {view.confirmNote}
        </p>
      )}
      {view.accessEnds === null || behind ? null : (
        <p id={ends} className="text-sm">
          {view.accessEnds}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {view.confirm === null || behind ? null : (
          <form
            onSubmit={(event) => {
              event.preventDefault();

              if (!waits && unsaved === undefined) {
                change({
                  requiresRun: true,
                  same: `confirm/${plan.revision}/${view.revision}`,
                  carryOut: async (operationId) =>
                    await confirmImport(
                      {
                        importId: view.id,
                        operationId: operationId(0),
                        expectedRevision: view.revision,
                      },
                      plan.revision,
                      view.notWritten.map(({ field }) => field),
                    ),
                });
              }
            }}
          >
            <SubmitButton
              busy={waits}
              waits={unsaved !== undefined}
              busyText={busy ? REVIEW_WORDS.starting : undefined}
              describedBy={besideConfirm.join(" ") || undefined}
            >
              {view.confirm}
            </SubmitButton>
          </form>
        )}
        {(outOfDate || (plan.needsCheck && !view.readingChanged)) && mayOpen ? (
          <Button
            type="button"
            variant="outline"
            size="multiline"
            onClick={onCheck}
          >
            {REVIEW_WORDS.checkAgain}
          </Button>
        ) : null}
        {mayOpen ? (
          <Button
            type="button"
            variant="outline"
            size="multiline"
            onClick={onReplace}
          >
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
          isRefreshed={isRefreshed}
          onRowAccess={onRowAccess}
        />
      )}
    </div>
  );
}
