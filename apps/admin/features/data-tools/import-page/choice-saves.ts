import type { SavedAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { MODE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { isDocumentScopeRetired } from "@asym/database/document-scope";
import { registerUnsavedWork } from "@asym/database/unsaved-work";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { choiceFor, isComplete } from "./column-decisions";
import type { DecidedColumn } from "./column-decisions";
import {
  chooseMode,
  chooseValue,
  refusalOf,
  saveColumns,
  saveRowPick,
} from "./import-api";
import type { Edit } from "./import-api";
import type {
  Advice,
  KeptState,
  KeptStep,
  OwnPick,
  SentChoices,
} from "./kept-step";
import { keepAccess, tellAbove, useLostChanges } from "./own-changes";
import type { OwnPicks } from "./own-picks";
import { isWithdrawn } from "./polling";
import { sourceOf } from "./source-question";
import type { Prepared } from "./step-props";
import { Content, useImportChange } from "./use-import-change";

import {
  isUnknownOutcome,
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

export const CHOICE_STEPS = ["file", "columns", "values", "review"] as const;

export type ChoiceStep = (typeof CHOICE_STEPS)[number];

const SAVE_ORDER = [
  "review",
  "values",
  "file",
  "columns",
] as const satisfies readonly ChoiceStep[];

export interface ChoiceSave {
  readonly step: ChoiceStep;
  readonly act: symbol;
  readonly sent: SentChoices;
  readonly isRefused: boolean;
  readonly same: string;
  readonly seenIn?: number;
  readonly news?: string;
  readonly carryOut: (edit: Edit) => Promise<SavedAnswer>;
  readonly saved: (revision: number) => void;
  readonly lost?: (expectedRevision: number) => void;
  readonly refused?: (advice: Advice) => void;
  readonly setAside?: () => void;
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
    sourceOf(source.answer) !== undefined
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

const pickSave = (
  { saved, lost, drop }: OwnPicks,
  own: OwnPick,
): Pick<
  ChoiceSave,
  "act" | "drop" | "isRefused" | "lost" | "saved" | "sent"
> => ({
  act: own.act,
  sent: { pick: own, columns: new Map() },
  isRefused: false,
  saved: (revision) => {
    saved(own, revision);
  },
  lost: (expectedRevision) => {
    lost(own, expectedRevision);
  },
  drop: () => {
    drop([own]);
  },
});

export const valueSaves = (picks: OwnPicks): readonly ChoiceSave[] =>
  picks.values.unsaved.map((own) => ({
    ...pickSave(picks, own),
    step: "values",
    same: `value/${JSON.stringify([own.column, own.row, own.optionId])}`,
    seenIn: own.seenIn,
    carryOut: async (edit) =>
      await chooseValue(edit, own.column, own.row, own.optionId),
  }));

export const modeSaves = (
  picks: OwnPicks,
  planRevision: number,
): readonly ChoiceSave[] =>
  picks.modes.unsaved.map((own) => ({
    ...pickSave(picks, own),
    step: "review",
    same: `mode/${JSON.stringify([planRevision, own.column, own.mode])}`,
    news: MODE_WORDS.saved,
    carryOut: async (edit) =>
      await chooseMode(edit, {
        planRevision,
        column: own.column,
        mode: own.mode,
      }),
    setAside: picks.modes.setAside,
  }));

export interface StepChoices {
  readonly finished: readonly ChoiceSave[];
  readonly due: readonly ChoiceSave[];
  readonly changedMeanwhile: boolean;
  readonly isApart: boolean;
  readonly closeApart?: (() => void) | undefined;
  readonly hasWork: boolean;
}

export type UnsavedChoices = Readonly<Record<ChoiceStep, StepChoices>>;

interface OwnChoices {
  readonly draft: KeptState;
  readonly picks: readonly OwnPick[];
}

interface OpenChoices extends OwnChoices {
  readonly finished: readonly ChoiceStep[];
  readonly isUnsaved: boolean;
}

export interface LeftChoices extends OpenChoices {
  readonly mayComeBack: () => boolean;
  readonly onTaken: () => void;
}

export interface EarlierChoices extends LeftChoices {
  readonly error: Error;
}

interface Refusal {
  readonly error: Error;
  readonly holds: boolean;
}

export interface News {
  readonly happened: string;
  readonly nextStep?: string | undefined;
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

interface Offered extends OwnChoices {
  readonly staysBehind: boolean;
  readonly choices: UnsavedChoices;
}

const finishedIn = (choices: UnsavedChoices): readonly ChoiceSave[] =>
  CHOICE_STEPS.flatMap((step) => choices[step].finished);

export const hasApart = (choices: UnsavedChoices): boolean =>
  CHOICE_STEPS.some((step) => choices[step].isApart);

const isUnsaved = (choices: UnsavedChoices): boolean =>
  finishedIn(choices).length > 0 || hasApart(choices);

const leftOf = (offered: Offered | null): OpenChoices | undefined =>
  offered !== null && hasOpenWork(offered.choices)
    ? {
        draft: offered.draft,
        picks: offered.picks,
        finished: CHOICE_STEPS.filter(
          (step) => offered.choices[step].finished.length > 0,
        ),
        isUnsaved: isUnsaved(offered.choices),
      }
    : undefined;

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

const guardUntil = (ended: Promise<void>) => {
  const stopAsking = askBeforeUnload();
  const stopCounting = registerUnsavedWork(() => true);

  runDetached(
    ended.finally(() => {
      stopAsking();
      stopCounting();
    }),
  );
};

export function useChoiceSaves({
  importId,
  isOpen,
  earlier,
  refresh,
  onRowAccess,
}: {
  importId: string;
  isOpen: boolean;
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
  const links = useRef(new Map<number, number>());
  const sending = useRef<Promise<void>>(null);
  const sent = useRef<symbol>(undefined);
  const isForgotten = useRef(false);
  const rest = useRef<readonly ChoiceSave[]>([]);
  const offered = useRef<Offered>(null);
  const client = useQueryClient();
  const [access] = useState(() => new AbortController());
  const isReplaced = useRef(false);
  const isTaken = useRef(false);
  const behind = useRef<symbol>(undefined);
  const [running, setRunning] = useState<SentChoices>();
  const [asks, setAsks] = useState(false);
  const [hasSaved, setHasSaved] = useState(false);
  const [savedIn, setSavedIn] = useState(0);
  const [told, setTold] = useState<News>();
  const announce = useStatusAnnouncer();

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

  const unsent = (): readonly ChoiceSave[] => {
    const finished =
      offered.current === null ? [] : finishedIn(offered.current.choices);

    const onTheirWay = isOpen
      ? rest.current.map(({ act }) => act)
      : [sent.current];

    return sending.current === null
      ? finished
      : finished.filter(({ act }) => !onTheirWay.includes(act));
  };

  const dropUnsent = () => {
    const dropped = unsent();
    const choices = offered.current?.choices;
    const isSending = sending.current !== null;
    offered.current = null;
    setAsks(isSending);

    if (!isOpen) {
      rest.current = [];
      isForgotten.current = isSending;
    }

    for (const each of dropped) {
      each.drop();
    }

    for (const step of CHOICE_STEPS) {
      choices?.[step].closeApart?.();
    }
  };

  const { isLeft, lose, settle, mayComeBack, comeBack } = useLostChanges(
    importId,
    {
      isThere: isOpen,
      hasUnsaved: () =>
        !isTaken.current &&
        offered.current !== null &&
        (unsent().length > 0 || hasApart(offered.current.choices)),
      letGo: dropUnsent,
    },
  );

  const back = isOpen && earlier?.mayComeBack() === true ? earlier : undefined;

  const endWithAccess = useCallback(
    (current: boolean, error?: Error | null) => {
      if (isReplaced.current) {
        return;
      }

      isReplaced.current = !current;

      behind.current =
        !current && offered.current?.staysBehind === true
          ? sent.current
          : undefined;

      if (!current && error && isWithdrawn(error)) {
        access.abort();
        keepAccess(client, importId, error);
      }

      const left = leftOf(offered.current);

      onRowAccess(
        current,
        error,
        left && {
          ...left,
          isUnsaved: left.isUnsaved || sending.current !== null,
          mayComeBack,
          onTaken: () => {
            isTaken.current = true;
            settle();
          },
        },
      );
    },
    [access, client, importId, mayComeBack, onRowAccess, settle],
  );

  const { isPending, mutateAsync } = useImportChange({
    importId,
    onRowAccess: endWithAccess,
    onOutOfDate: refresh,
  });

  useEffect(() => (asks ? askBeforeUnload() : undefined), [asks]);
  useEffect(
    () =>
      registerUnsavedWork(
        () => sending.current !== null || leftOf(offered.current) !== undefined,
      ),
    [],
  );

  useLayoutEffect(
    () => () => {
      if (sending.current !== null) {
        guardUntil(sending.current);
      }
    },
    [],
  );

  const end = useCallback(() => {
    offered.current = null;
    rest.current = [];
    setAsks(false);
  }, []);

  const follow = (from: number): number => {
    const after = links.current.get(from);

    return after === undefined ? from : follow(after);
  };

  const holdAtItsPlace = (save: ChoiceSave, error: Error) => {
    const refusal = refusalOf(error);

    const advice = refusal && {
      happened: refusal.error,
      nextStep: refusal.nextStep,
    };

    if (
      advice !== undefined &&
      save.refused &&
      ABOUT_THE_CHOICE.has(refusal?.code)
    ) {
      save.refused(advice);
    } else {
      setRefusals((before) => ({
        ...before,
        [save.step]: { error, holds: true },
      }));
    }

    if (!isUnknownOutcome(error)) {
      save.setAside?.();
    }

    if (behind.current === save.act) {
      tellAbove(client, importId);
    } else if (isLeft.current && !isTaken.current) {
      lose();
    }
  };

  const saveInTurn = async (
    save: ChoiceSave,
    newest: number,
  ): Promise<void> => {
    const expectedRevision =
      save.seenIn === undefined ? newest : follow(save.seenIn);

    let revision = expectedRevision;
    let next: ChoiceSave | undefined;
    sent.current = save.act;
    setRunning(save.sent);

    try {
      const answer = await mutateAsync({
        same: `choice/${expectedRevision}`,
        content: new Content(save.same),
        isForColumn: save.sent.pick !== undefined,
        losesNothing: true,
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
        throw new UnknownOutcomeError();
      }

      revision = answer.revision;
      own.current = revision;
      latest.current = answer.revision;

      if (revision > expectedRevision) {
        links.current.set(expectedRevision, revision);
      }

      save.saved(revision);
      setSavedIn(revision);
      setHasSaved(true);
      setTold(undefined);

      if (save.news !== undefined && !isLeft.current) {
        announce("");
        announce(save.news);
      }

      rest.current = rest.current.filter(({ act }) => act !== save.act);
      next = isLeft.current ? rest.current[0] : undefined;
    } catch (error_) {
      const error =
        error_ instanceof Error ? error_ : new Error("No known answer");

      if (isForgotten.current) {
        tellAbove(client, importId);
      } else {
        holdAtItsPlace(save, error);
      }

      setHasSaved(false);

      if (isUnknownOutcome(error)) {
        save.lost?.(expectedRevision);
        runDetached(refresh());
      }
    }

    isForgotten.current = false;

    if (next === undefined) {
      sending.current = null;
      setRunning(undefined);

      return;
    }

    await saveInTurn(next, revision);
  };

  return {
    back,
    refusals,
    running,
    isSaving: isPending,
    hasSaved,
    savedIn,
    told,
    tell: setTold,
    onRowAccess: endWithAccess,
    end,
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
      left: Omit<Offered, "choices">,
      choices: UnsavedChoices,
      waits: boolean,
    ) => {
      if (!comeBack()) {
        return;
      }

      offered.current = { ...left, choices };
      back?.onTaken();

      if (!isLeft.current) {
        rest.current = SAVE_ORDER.flatMap((step) => choices[step].due);
      }

      setAsks(isUnsaved(choices) || sending.current !== null);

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
