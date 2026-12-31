import {
  COLUMN_WORDS,
  PAGE_WORDS,
  STEP_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect } from "react";
import type { ReactNode } from "react";

import type { ChoiceStep } from "./choice-saves";
import { refusalOf } from "./import-api";
import type { Advice } from "./kept-step";
import type { NamedPick } from "./own-picks";
import { Notice } from "./parts";
import { isSignedOut } from "./polling";
import type { ClosedSteps } from "./unsaved-choices";

function whatHappened(
  error: Error | null,
  changedMeanwhile: boolean,
): string | undefined {
  if (isSignedOut(error) && !changedMeanwhile) {
    return COLUMN_WORDS.signedOutBefore;
  }

  if (error !== null && !isSignedOut(error)) {
    return refusalOf(error)?.error ?? PAGE_WORDS.notKnown;
  }

  return changedMeanwhile ? COLUMN_WORDS.changedMeanwhile : undefined;
}

export function UnsavedNotice({
  error,
  changedMeanwhile,
  apart = null,
  picks,
  hasUnsaved,
  busy,
  onSave,
  onShowSaved,
}: {
  error: Error | null;
  changedMeanwhile: boolean;
  apart?: ReactNode;
  picks: readonly NamedPick[];
  hasUnsaved: boolean;
  busy: boolean;
  onSave: () => void;
  onShowSaved: () => void;
}) {
  const announce = useStatusAnnouncer();
  const isApart = apart !== null;
  const refused = whatHappened(error, changedMeanwhile);
  const isKept = refused !== undefined && hasUnsaved;
  const happened = refused ?? (isApart ? COLUMN_WORDS.startAgain : undefined);
  const seesLatest = isApart ? COLUMN_WORDS.keptApart : PAGE_WORDS.showsLatest;
  const nextStep = isKept ? COLUMN_WORDS.notSavedNextStep : seesLatest;

  useEffect(() => {
    if (happened !== undefined) {
      announce("");
      announce(`${happened} ${nextStep}`);
    }
  }, [announce, happened, nextStep]);

  if (happened === undefined) {
    return null;
  }

  return (
    <Notice title={happened} nextStep={nextStep}>
      {isKept && picks.length > 0 ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {picks.map(({ key, name, choice, saved }) => (
            <li key={key} className="wrap-anywhere">
              <p>
                <bdi>{name}</bdi>: <bdi>{choice}</bdi>
              </p>
              {saved === undefined ? null : <p>{saved}</p>}
            </li>
          ))}
        </ul>
      ) : null}
      {isKept ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="multiline"
            aria-disabled={busy ? true : undefined}
            onClick={() => {
              if (!busy) {
                onSave();
              }
            }}
          >
            {COLUMN_WORDS.saveMine}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="multiline"
            onClick={onShowSaved}
          >
            {COLUMN_WORDS.showSaved}
          </Button>
        </div>
      ) : null}
      {apart}
    </Notice>
  );
}

const ELSEWHERE = {
  file: { unsaved: STEP_WORDS.fileUnsaved, goThere: STEP_WORDS.toFile },
  columns: {
    unsaved: STEP_WORDS.columnsUnsaved,
    goThere: STEP_WORDS.toColumns,
  },
  values: { unsaved: STEP_WORDS.valuesUnsaved, goThere: STEP_WORDS.toValues },
  review: { unsaved: STEP_WORDS.reviewUnsaved, goThere: STEP_WORDS.toReview },
} as const satisfies Record<ChoiceStep, Record<string, string>>;

export const unsavedOn = (steps: readonly ChoiceStep[]): string =>
  steps.map((step) => ELSEWHERE[step].unsaved).join(" ");

export function UnsavedElsewhere({
  steps,
  closed,
  saveFirst,
  onGo,
  onShowSaved,
}: {
  steps: readonly ChoiceStep[];
  closed: ClosedSteps;
  saveFirst?: string | undefined;
  onGo: (step: ChoiceStep) => void;
  onShowSaved?: (() => void) | undefined;
}) {
  const announce = useStatusAnnouncer();
  const title = unsavedOn(steps);
  const open = steps.filter((step) => closed[step] === undefined);

  const nextStep =
    [
      ...new Set([
        open.length > 0 ? saveFirst : undefined,
        ...steps.map((step) => closed[step]),
      ]),
    ]
      .filter((each) => each !== undefined)
      .join(" ") || undefined;

  useEffect(() => {
    if (title !== "") {
      announce("");
      announce(nextStep === undefined ? title : `${title} ${nextStep}`);
    }
  }, [announce, nextStep, title]);

  if (steps.length === 0) {
    return null;
  }

  return (
    <Notice title={title} nextStep={nextStep}>
      <div className="mt-2 flex flex-wrap gap-2">
        {open.map((step) => (
          <Button
            key={step}
            type="button"
            variant="outline"
            size="multiline"
            onClick={() => {
              onGo(step);
            }}
          >
            {ELSEWHERE[step].goThere}
          </Button>
        ))}
        {onShowSaved === undefined ? null : (
          <Button
            type="button"
            variant="outline"
            size="multiline"
            onClick={onShowSaved}
          >
            {COLUMN_WORDS.showSaved}
          </Button>
        )}
      </div>
    </Notice>
  );
}

export function SavedStatus({
  id,
  isSaving,
  hasSaved,
  isHeld,
}: {
  id?: string;
  isSaving: boolean;
  hasSaved: boolean;
  isHeld: boolean;
}) {
  const saved = hasSaved ? COLUMN_WORDS.allSaved : "";
  const told = isSaving ? COLUMN_WORDS.saving : saved;

  return (
    <p id={id} role="status" className="min-h-5 text-sm text-muted-foreground">
      {isHeld ? COLUMN_WORDS.notSavedYet : told}
    </p>
  );
}

export function NotSaved({
  id,
  refused,
  saved,
}: {
  id: string;
  refused: Advice | undefined;
  saved?: string | undefined;
}) {
  return (
    <div id={id} className="text-sm wrap-anywhere">
      <p className="font-medium">
        {refused?.happened ?? COLUMN_WORDS.notSavedYet}
      </p>
      <p className="text-muted-foreground">{refused?.nextStep ?? saved}</p>
    </div>
  );
}
