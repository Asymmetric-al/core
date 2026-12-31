import type { SavedAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { isDocumentScopeRetired } from "@asym/database/document-scope";
import { registerUnsavedWork } from "@asym/database/unsaved-work";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { choiceFor, isComplete } from "./column-decisions";
import type { DecidedColumn } from "./column-decisions";
import { refusalOf, saveColumns, saveRowPick } from "./import-api";
import type { Edit } from "./import-api";
import type { Advice, KeptState, KeptStep, SentChoices } from "./kept-step";
import { sourceOf } from "./source-question";
import type { Prepared } from "./step-props";
import { useImportChange } from "./use-import-change";

import {
  isUnknownOutcome,
  UNKNOWN_CHANGE,
  UnknownOutcomeError,
} from "@/features/mission-control/route-answer";
import { runDetached } from "@/lib/detached";

const ABOUT_THE_CHOICE: ReadonlySet<string | undefined> = new Set([
  "column_refused",
  "columns_not_confirmed",
  "field_not_editable",
  "reason_not_usable",
  "request_refused",
  "restriction_blank",
  "restriction_repeated",
  "restriction_required",
  "source_name_not_usable",
  "source_not_named",
]);

export const CHOICE_STEPS = ["file", "columns"] as const;

export type ChoiceStep = (typeof CHOICE_STEPS)[number];

export interface ChoiceSave {
  readonly step: ChoiceStep;
  readonly act: symbol;
  readonly sent: SentChoices;
  readonly isRefused: boolean;
  readonly same: string;
  readonly carryOut: (edit: Edit) => Promise<SavedAnswer>;
  readonly saved: (revision: number) => void;
  readonly refused: (advice: Advice) => void;
  readonly drop: () => void;
}

export function rowSaves({ row, keepReset }: KeptStep): readonly ChoiceSave[] {
  const own = row?.unsaved;

  if (row === null || own === undefined) {
    return [];
  }

  const picked = {
    ...(own.headerRow !== undefined && { headerRow: own.headerRow }),
    ...(own.separator !== null && { separator: own.separator }),
  };

  return [
    {
      step: "file",
      act: own.act,
      sent: { row: own, columns: new Map() },
      isRefused: own.refused !== undefined,
      same: `pick/${JSON.stringify([own.fit, picked])}`,
      carryOut: async (edit) => await saveRowPick(edit, picked),
      saved: (revision) => {
        row.saved(own, revision);
        keepReset(revision);
      },
      refused: (advice) => {
        row.refused(own, advice);
      },
      drop: () => {
        row.drop(own);
      },
    },
  ];
}

interface Together extends Pick<SentChoices, "address" | "source"> {
  readonly act: symbol;
  readonly isRefused: boolean;
  readonly found: readonly DecidedColumn[];
}

function savedTogether(
  { source, address, columns }: NonNullable<KeptStep["columns"]>["unsaved"],
  decided: readonly DecidedColumn[],
  sources: Prepared["sources"],
): readonly Together[] {
  const complete = decided.filter(isComplete);

  const own = complete.flatMap(
    ({ column: { column } }) => columns.get(column) ?? [],
  );

  const acts = new Set(
    own.flatMap(({ act, isWriting }) => (isWriting === true ? [] : [act])),
  );

  const all: Together[] = [...acts].map((act) => ({
    act,
    isRefused: own.some(
      (each) => each.act === act && each.refused !== undefined,
    ),
    found: complete.filter(
      ({ column: { column } }) => columns.get(column)?.act === act,
    ),
  }));

  const ids = complete.filter(
    ({ field }) =>
      field !== undefined && sources?.fields.includes(field.key) === true,
  );

  if (
    source !== undefined &&
    source.isWriting !== true &&
    sourceOf(source.answer) !== undefined &&
    ids.length > 0
  ) {
    const { act, refused } = source;
    all.push({ act, isRefused: refused !== undefined, found: ids, source });
  }

  const addresses = complete.filter(({ field }) => field?.address === true);

  if (address !== undefined && addresses.length > 0) {
    const { act, refused } = address;

    all.push({
      act,
      isRefused: refused !== undefined,
      found: addresses,
      address,
    });
  }

  return all;
}

export function columnsSaves(
  { columns, resetsEdits, keepReset }: KeptStep,
  decided: readonly DecidedColumn[],
  sources: Prepared["sources"],
): readonly ChoiceSave[] {
  if (columns === null) {
    return [];
  }

  const { unsaved } = columns;

  return savedTogether(unsaved, decided, sources).map(
    ({ act, isRefused, found, source, address }) => {
      const choices = found.map(choiceFor);

      const sent: SentChoices = {
        source,
        address,
        columns: new Map(
          choices.flatMap((choice) => {
            const own = unsaved.columns.get(choice.column);

            return own === undefined ? [] : [[choice.column, { own, choice }]];
          }),
        ),
      };

      return {
        step: "columns",
        act,
        sent,
        isRefused,
        same: `choices/${JSON.stringify([columns.key, choices, source?.answer, address?.answer])}`,
        carryOut: async (edit) =>
          await saveColumns(
            edit,
            choices,
            source && sourceOf(source.answer),
            address?.answer,
            resetsEdits,
          ),
        saved: (revision) => {
          columns.saved(sent, revision);
          keepReset(revision);
        },
        refused: (advice) => {
          columns.refused(act, advice);
        },
        drop: () => {
          columns.drop(sent);
        },
      };
    },
  );
}

export interface StepChoices {
  readonly finished: readonly ChoiceSave[];
  readonly due: readonly ChoiceSave[];
  readonly changedMeanwhile: boolean;
  readonly isApart: boolean;
  readonly hasWork: boolean;
}

export type UnsavedChoices = Readonly<Record<ChoiceStep, StepChoices>>;

export interface LeftChoices {
  readonly draft: KeptState;
  readonly finished: readonly ChoiceStep[];
}

export interface EarlierChoices extends LeftChoices {
  readonly error: Error;
}

interface Refusal {
  readonly error: Error;
  readonly holds: boolean;
}

export function settled(
  refusal: Refusal | undefined,
  { finished, changedMeanwhile, isApart }: StepChoices,
): Refusal | undefined {
  if (refusal === undefined || finished.length > 0 || changedMeanwhile) {
    return refusal;
  }

  if (!isApart) {
    return undefined;
  }

  return refusal.holds ? { ...refusal, holds: false } : refusal;
}

export const hasOpenWork = (choices: UnsavedChoices): boolean =>
  CHOICE_STEPS.some((step) => choices[step].hasWork);

interface Offered {
  readonly draft: KeptState;
  readonly choices: UnsavedChoices;
}

const leftOf = (offered: Offered | null): LeftChoices | undefined =>
  offered !== null && hasOpenWork(offered.choices)
    ? {
        draft: offered.draft,
        finished: CHOICE_STEPS.filter(
          (step) => offered.choices[step].finished.length > 0,
        ),
      }
    : undefined;

const isUnsaved = (choices: UnsavedChoices): boolean =>
  CHOICE_STEPS.some(
    (step) => choices[step].finished.length > 0 || choices[step].isApart,
  );

export function askBeforeUnload() {
  const ask = (event: BeforeUnloadEvent) => {
    if (!isDocumentScopeRetired()) {
      event.preventDefault();
    }
  };

  window.addEventListener("beforeunload", ask);

  return () => {
    window.removeEventListener("beforeunload", ask);
  };
}

export function useChoiceSaves({
  importId,
  earlier,
  refresh,
  onRowAccess,
}: {
  importId: string;
  earlier: EarlierChoices | undefined;
  refresh: () => Promise<void>;
  onRowAccess: (
    current: boolean,
    error?: Error | null,
    left?: LeftChoices,
  ) => void;
}) {
  const own = useRef(0);
  const latest = useRef(0);
  const seen = useRef(0);
  const sending = useRef<Promise<void>>(null);
  const rest = useRef<readonly ChoiceSave[]>([]);
  const isLeft = useRef(false);
  const offered = useRef<Offered>(null);
  const [access] = useState(() => new AbortController());
  const [running, setRunning] = useState<SentChoices>();
  const [asks, setAsks] = useState(false);
  const [hasSaved, setHasSaved] = useState(false);

  const [refusals, setRefusals] = useState<
    Partial<Record<ChoiceStep, Refusal | undefined>>
  >(() =>
    Object.fromEntries(
      earlier?.finished.map((step) => [
        step,
        { error: earlier.error, holds: true },
      ]) ?? [],
    ),
  );

  const endWithAccess = useCallback(
    (current: boolean, error?: Error | null) => {
      if (!current) {
        access.abort();
      }

      onRowAccess(current, error, leftOf(offered.current));
    },
    [access, onRowAccess],
  );

  const { isPending, mutateAsync } = useImportChange({
    importId,
    onRowAccess: endWithAccess,
    onOutOfDate: refresh,
  });

  useEffect(() => (asks ? askBeforeUnload() : undefined), [asks]);
  useEffect(
    () => registerUnsavedWork(() => leftOf(offered.current) !== undefined),
    [],
  );

  useLayoutEffect(() => {
    isLeft.current = false;

    return () => {
      isLeft.current = true;

      if (sending.current !== null) {
        runDetached(sending.current.finally(askBeforeUnload()));
      }
    };
  }, []);

  const saveInTurn = async (
    save: ChoiceSave,
    expectedRevision: number,
  ): Promise<void> => {
    let revision = expectedRevision;
    let next: ChoiceSave | undefined;
    setRunning(save.sent);

    try {
      const answer = await mutateAsync({
        same: `${expectedRevision}/${save.same}`,
        carryOut: async (operationId) => {
          access.signal.throwIfAborted();

          return await save.carryOut({
            importId,
            operationId: operationId(0),
            expectedRevision,
          });
        },
      });

      const isRepeatAfterAColleague = answer.revision > expectedRevision + 1;

      if (isRepeatAfterAColleague) {
        throw new UnknownOutcomeError(UNKNOWN_CHANGE);
      }

      revision = answer.revision;
      own.current = revision;
      latest.current = answer.revision;
      save.saved(revision);
      setHasSaved(true);
      rest.current = rest.current.filter(({ act }) => act !== save.act);
      next = isLeft.current ? rest.current[0] : undefined;
    } catch (error_) {
      const error =
        error_ instanceof Error ? error_ : new Error("No known answer");

      const refusal = refusalOf(error);

      if (refusal !== undefined && ABOUT_THE_CHOICE.has(refusal.code)) {
        save.refused({ happened: refusal.error, nextStep: refusal.nextStep });
      } else {
        setRefusals((before) => ({
          ...before,
          [save.step]: { error, holds: true },
        }));
      }

      setHasSaved(false);

      if (isUnknownOutcome(error)) {
        runDetached(refresh());
      }
    }

    if (next === undefined) {
      sending.current = null;
      setRunning(undefined);

      return;
    }

    await saveInTurn(next, revision);
  };

  return {
    refusals,
    running,
    isSaving: isPending,
    hasSaved,
    onRowAccess: endWithAccess,
    letGo: (step: ChoiceStep) => {
      setRefusals((before) => ({ ...before, [step]: undefined }));
      setHasSaved(false);
    },
    newest: async (revision: number) => {
      await sending.current;

      return Math.max(revision, own.current);
    },
    offer: (
      revision: number,
      draft: KeptState,
      choices: UnsavedChoices,
      waits: boolean,
    ) => {
      offered.current = { draft, choices };
      rest.current = CHOICE_STEPS.flatMap((step) => choices[step].due);
      setAsks(isUnsaved(choices));

      for (const step of CHOICE_STEPS) {
        if (settled(refusals[step], choices[step]) !== refusals[step]) {
          setRefusals((before) => ({
            ...before,
            [step]: settled(before[step], choices[step]),
          }));
        }
      }

      if (waits || sending.current !== null) {
        return;
      }

      const [next] = rest.current;

      if (next !== undefined) {
        sending.current = saveInTurn(next, Math.max(revision, own.current));
      } else if (latest.current > Math.max(revision, seen.current)) {
        seen.current = latest.current;
        runDetached(refresh());
      }
    },
  };
}

export type ChoiceSaves = ReturnType<typeof useChoiceSaves>;
