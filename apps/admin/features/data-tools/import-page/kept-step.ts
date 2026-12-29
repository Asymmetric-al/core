import type { LeftOutReason } from "@asym/api/admin/imports-migration/column-labels";
import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { useCallback, useState } from "react";

import type { ColumnChoice, GivenRules } from "./import-api";
import type { SourceAnswer } from "./source-question";
import type { Prepared, PreparedFile } from "./step-props";

export type Mapping = NonNullable<Prepared["mapping"]>;

export type Place =
  | "choose"
  | "file"
  | "columns"
  | "values"
  | "review"
  | "results";

export type Decision =
  | { readonly way: "proposed"; readonly field: string }
  | { readonly way: "field"; readonly field: string | null }
  | { readonly way: "leave"; readonly reason: LeftOutReason | null };

export interface ColumnDraft {
  readonly decisions: ReadonlyMap<number, Decision>;
  readonly rules: ReadonlyMap<number, GivenRules>;
  readonly typed: ReadonlyMap<number, string>;
  readonly source?: SourceAnswer | undefined;
  readonly addressService?: boolean | undefined;
}

export interface Advice {
  readonly happened: string;
  readonly nextStep: string;
}

interface SavedState {
  readonly shown: string;
  readonly hidden?: string | undefined;
}

interface Kept {
  readonly act: symbol;
  readonly base: SavedState | undefined;
  readonly baseIn: number;
  readonly savedIn?: number | undefined;
  readonly isWriting?: boolean | undefined;
  readonly refused?: Advice | undefined;
}

export interface OwnColumn extends Kept {
  readonly decision: Decision | undefined;
  readonly rules: GivenRules | undefined;
}

export interface OwnAnswer<Answer> extends Kept {
  readonly answer: Answer;
}

interface KeptDraft {
  readonly fit: string;
  readonly columns: ReadonlyMap<number, OwnColumn>;
  readonly typed: ReadonlyMap<number, string>;
  readonly source?: OwnAnswer<SourceAnswer> | undefined;
  readonly address?: OwnAnswer<boolean> | undefined;
  readonly partSavedIn?: number | undefined;
  readonly sourceBeforeSave?: SourceAnswer | undefined;
}

export interface RowDraft {
  readonly headerRow: number | undefined;
  readonly separator: Mapping["separator"] | null;
  readonly tried: Mapping["separator"] | null;
}

export interface OwnRow extends RowDraft, Kept {
  readonly fit: string;
}

export interface SentChoices {
  readonly columns: ReadonlyMap<
    number,
    { readonly own: OwnColumn; readonly choice: ColumnChoice }
  >;
  readonly source?: OwnAnswer<SourceAnswer> | undefined;
  readonly address?: OwnAnswer<boolean> | undefined;
}

const fitOf = ({ fileId, headerRow, separator, sheet }: Mapping) =>
  JSON.stringify([fileId, headerRow, separator, sheet]);

type MappedColumn = Mapping["columns"][number];

type ColumnState = Pick<ColumnChoice, "field"> & {
  readonly chosen?: boolean | undefined;
  readonly reason?: LeftOutReason | undefined;
  readonly rules?:
    | Pick<GivenRules, "blankTokens" | "country" | "dateFormat">
    | undefined;
};

const stateOf = (
  { field, chosen, reason, rules }: ColumnState,
  override: string | null | undefined,
  hidden: boolean,
): SavedState => ({
  shown: JSON.stringify([
    field,
    chosen === true,
    reason,
    rules?.dateFormat,
    rules?.country,
  ]),
  hidden: hidden
    ? undefined
    : JSON.stringify([rules?.blankTokens ?? [], override ?? ""]),
});

const answerState = (answer: string | boolean | null | undefined) => ({
  shown: JSON.stringify(answer ?? null),
});

const savedState = (column: MappedColumn, hidden: boolean) =>
  stateOf(column, column.rules?.override?.reason, hidden);

function sentState(
  choice: ColumnChoice,
  before: MappedColumn | undefined,
  hidden: boolean,
): SavedState {
  const override = choice.rules?.override;

  return stateOf(
    choice,
    override !== undefined && "reason" in override
      ? override.reason.trim()
      : override && before?.rules?.override?.reason,
    hidden,
  );
}

const isSameState = (before: SavedState, now: SavedState) =>
  before.shown === now.shown &&
  (before.hidden === undefined ||
    now.hidden === undefined ||
    before.hidden === now.hidden);

const addressOf = ({ columns }: Pick<Mapping, "columns">) =>
  columns.find(({ fromAddressService: given }) => given !== undefined)
    ?.fromAddressService;

function savedDecision(
  { field, proposed, chosen, reason }: MappedColumn,
  confirmed: boolean,
): Decision | undefined {
  if (field === null) {
    return confirmed || reason !== undefined
      ? { way: "leave", reason: reason ?? null }
      : undefined;
  }

  return field === proposed && chosen !== true
    ? { way: "proposed", field }
    : { way: "field", field };
}

const savedRules = ({ rules }: MappedColumn): GivenRules | undefined =>
  rules && { ...rules, override: rules.override && { kept: true } };

const choiceKey = (
  decision: Decision | undefined,
  rules: GivenRules | undefined,
) =>
  JSON.stringify([
    decision ?? null,
    rules?.dateFormat ?? null,
    rules?.country ?? null,
    rules?.blankTokens ?? [],
    rules?.override ?? null,
  ]);

const differs = (
  { decision, rules }: OwnColumn,
  saved: MappedColumn | undefined,
  confirmed: boolean,
) =>
  saved === undefined ||
  choiceKey(decision, rules) !==
    choiceKey(savedDecision(saved, confirmed), savedRules(saved));

const isHeld = (
  { savedIn }: Kept,
  revision: number,
  partSavedIn?: number,
): boolean =>
  savedIn === undefined || savedIn > revision || savedIn === partSavedIn;

const heldAt = <Each extends Kept>(kept: Each | undefined, revision: number) =>
  kept !== undefined && isHeld(kept, revision) ? kept : undefined;

function heldDraft(
  draft: KeptDraft | undefined,
  fit: string,
  revision: number,
): KeptDraft {
  if (draft?.fit !== fit) {
    return { fit, columns: new Map(), typed: new Map() };
  }

  return {
    ...draft,
    columns: new Map(
      [...draft.columns].filter(([, own]) =>
        isHeld(own, revision, draft.partSavedIn),
      ),
    ),
    source: heldAt(draft.source, revision),
    address: heldAt(draft.address, revision),
  };
}

function draftOver(
  { confirmed, columns: saved }: Mapping,
  { columns, typed, source, address }: KeptDraft,
): ColumnDraft {
  const decisions = new Map<number, Decision>();
  const rules = new Map<number, GivenRules>();

  for (const each of saved) {
    const own = columns.get(each.column);

    const [decision, given] =
      own === undefined
        ? [savedDecision(each, confirmed), savedRules(each)]
        : [own.decision, own.rules];

    if (decision !== undefined) {
      decisions.set(each.column, decision);
    }

    if (given !== undefined) {
      rules.set(each.column, given);
    }
  }

  return {
    decisions,
    rules,
    typed,
    source: source?.answer,
    addressService: address?.answer ?? addressOf({ columns: saved }),
  };
}

const isReplaced = (
  { base, baseIn }: Kept,
  now: SavedState,
  revision: number,
): boolean =>
  base !== undefined && revision >= baseIn && !isSameState(base, now);

export function optionColumns({ prepared, hidden, confirmed }: ImportAnswer) {
  if (!prepared?.mapping || hidden || confirmed) {
    return [];
  }

  const fields = new Set(
    prepared.fields
      .filter(({ kind }) => kind === "option")
      .map(({ key }) => key),
  );

  return prepared.mapping.columns.filter(
    ({ field }) => field !== null && fields.has(field),
  );
}

export const canMatchValues = (view: ImportAnswer) =>
  view.prepared?.mapping?.confirmed === true &&
  (view.plan !== null ||
    (view.prepared.hasValueChoices === true && view.check === null)) &&
  optionColumns(view).length > 0;

function furthestPlace(view: ImportAnswer, isChecking: boolean): Place {
  const { confirmed, plan, prepared } = view;

  if (
    canMatchValues(view) &&
    (plan === null ||
      (plan.needsFixing > 0 &&
        !prepared?.hasValueChoices &&
        !prepared?.mapping?.hasEdits))
  ) {
    return "values";
  }

  if (confirmed) {
    return "results";
  }

  if (plan !== null || prepared === null || isChecking) {
    return "review";
  }

  if (prepared.mapping && isReady(prepared)) {
    return "columns";
  }

  return prepared.file ? "file" : "choose";
}

export const isReady = ({ file }: Prepared) =>
  file?.state === "read" && file.letters === null;

export const checkOf = ({ check, plan, prepared }: ImportAnswer) =>
  plan === null && prepared?.mapping?.confirmed === true ? check : null;

interface At {
  readonly place: Place;
  readonly revision: number;
  readonly picked?: boolean;
}

function waitingAmong(
  unsaved: readonly (Kept | undefined)[],
): "refused" | "unfinished" | undefined {
  const waiting = unsaved.filter((each) => each !== undefined);

  if (waiting.length === 0) {
    return undefined;
  }

  return waiting.some(({ refused }) => refused !== undefined)
    ? "refused"
    : "unfinished";
}

const rowFitOf = ({ id, readRevision, sheet }: PreparedFile) =>
  JSON.stringify([id, readRevision, sheet]);

const rowState = (
  { mapping }: Prepared,
  {
    headerRow,
    separator,
  }: { headerRow?: number | null; separator?: string | null },
): SavedState => ({
  shown: JSON.stringify([
    headerRow ?? null,
    separator ?? null,
    mapping?.headerRow,
    mapping?.separator,
    mapping?.sheet,
  ]),
});

function savedRow({ mapping, picked }: Prepared, file: PreparedFile): RowDraft {
  const isMapped =
    mapping?.separator === file.separator && mapping?.sheet === file.sheet;

  const mappedRow = isMapped ? mapping?.headerRow : undefined;

  return {
    separator: picked?.separator ?? file.separator,
    headerRow: picked === null ? mappedRow : (picked.headerRow ?? undefined),
    tried: file.separator,
  };
}

function placeOf(
  view: ImportAnswer,
  at: At | undefined,
  savedIn: number,
  keepsRow: boolean,
): Place {
  const furthest = furthestPlace(view, checkOf(view) !== null);

  const { prepared } = view;

  if (at === undefined || view.confirmed || prepared === null) {
    return furthest;
  }

  const movesOn = at.revision < savedIn && savedIn <= view.revision;
  const hasColumns = Boolean(prepared.mapping) && isReady(prepared);

  const stays =
    at.revision === view.revision ||
    (!movesOn &&
      ((at.place === "columns" && hasColumns) ||
        (at.place === "file" && keepsRow)));

  return stays ? at.place : furthest;
}

function useRowPick(view: ImportAnswer | undefined, onPick: () => void) {
  const [own, setOwn] = useState<OwnRow>();
  const prepared = view?.prepared ?? undefined;
  const file = prepared?.file ?? undefined;

  if (view === undefined || prepared === undefined || file === undefined) {
    return null;
  }

  const { revision } = view;
  const fit = rowFitOf(file);
  const saved = savedRow(prepared, file);
  const now = rowState(prepared, prepared.picked ?? {});

  const isNew = (row: OwnRow) =>
    row.headerRow !== saved.headerRow || row.separator !== saved.separator;

  const held =
    own?.fit === fit &&
    (own.savedIn === undefined || !isReplaced(own, now, revision))
      ? own
      : undefined;

  const unsaved =
    held !== undefined && held.savedIn === undefined && isNew(held)
      ? held
      : undefined;

  return {
    shown: held ?? saved,
    isHeld: held !== undefined,
    unsaved,
    waiting: waitingAmong([unsaved]),
    changedMeanwhile:
      unsaved !== undefined && isReplaced(unsaved, now, revision),
    keep: (next: RowDraft) => {
      onPick();
      setOwn({
        ...next,
        fit,
        act: Symbol("act"),
        base: held?.base ?? now,
        baseIn: held?.baseIn ?? 0,
      });
    },
    saved: (sent: OwnRow, savedIn: number) => {
      setOwn(
        (before) =>
          before && {
            ...before,
            base: rowState(prepared, sent),
            baseIn: savedIn,
            savedIn: before === sent ? savedIn : before.savedIn,
          },
      );
    },
    refused: (sent: OwnRow, refused: Advice) => {
      setOwn((before) => (before === sent ? { ...sent, refused } : before));
    },
    takeNewest: () => {
      setOwn(
        (before) =>
          before && {
            ...before,
            base: now,
            baseIn: revision,
            refused: undefined,
          },
      );
    },
    showSaved: () => {
      setOwn(undefined);
    },
  };
}

export type KeptRow = NonNullable<ReturnType<typeof useRowPick>>;

const hasNewReason = (
  rules: GivenRules | undefined,
  before: GivenRules | undefined,
) =>
  rules?.override !== undefined &&
  "reason" in rules.override &&
  JSON.stringify(rules.override) !== JSON.stringify(before?.override);

const isSameSource = (
  { picked }: SourceAnswer,
  chosen: string | null | undefined,
) => picked === (chosen ?? null);

function useColumnDraft(view: ImportAnswer | undefined) {
  const [draft, setDraft] = useState<KeptDraft>();
  const [shownSaved, setShownSaved] = useState(0);

  const mapping = view?.prepared?.mapping ?? undefined;
  const chosenSource = view?.prepared?.sources?.chosen;
  const fit = mapping && fitOf(mapping);
  const revision = view?.revision ?? 0;
  const hidden = view?.hidden ?? false;

  const change = useCallback(
    (update: (held: KeptDraft) => KeptDraft) => {
      if (fit !== undefined) {
        setDraft((before) => update(heldDraft(before, fit, revision)));
      }
    },
    [fit, revision],
  );

  const changeColumns = useCallback(
    (
      columns: readonly number[],
      decided: (
        before: Pick<OwnColumn, "decision" | "rules">,
        own: OwnColumn | undefined,
      ) => Pick<OwnColumn, "decision" | "isWriting" | "rules">,
    ) => {
      const act = Symbol("act");

      change((held) => {
        const own = new Map(held.columns);

        for (const each of mapping?.columns ?? []) {
          if (columns.includes(each.column)) {
            const before = own.get(each.column);

            own.set(each.column, {
              act,
              base: before?.base ?? savedState(each, hidden),
              baseIn: before?.baseIn ?? 0,
              ...decided(
                before ?? {
                  decision: savedDecision(each, mapping?.confirmed === true),
                  rules: savedRules(each),
                },
                before,
              ),
            });
          }
        }

        return { ...held, columns: own };
      });
    },
    [change, hidden, mapping],
  );

  const decide = useCallback(
    (columns: readonly number[], decision: Decision) => {
      changeColumns(columns, ({ rules }, own) => ({
        decision,
        rules,
        isWriting: own?.isWriting,
      }));
    },
    [changeColumns],
  );

  const giveRules = useCallback(
    (column: number, rules: GivenRules | undefined, typed?: string) => {
      if (rules !== undefined) {
        changeColumns([column], (before, own) => ({
          decision: before.decision,
          rules,
          isWriting: hasNewReason(rules, before.rules) || own?.isWriting,
        }));
      }

      if (typed !== undefined) {
        change((held) => ({
          ...held,
          typed: new Map(held.typed).set(column, typed),
        }));
      }
    },
    [change, changeColumns],
  );

  const finishWriting = useCallback(
    (place: number | "source") => {
      change((held) => {
        if (place === "source") {
          return {
            ...held,
            source: held.source && { ...held.source, isWriting: false },
          };
        }

        const own = held.columns.get(place);

        return own?.isWriting === true
          ? {
              ...held,
              columns: new Map(held.columns).set(place, {
                ...own,
                isWriting: false,
              }),
            }
          : held;
      });
    },
    [change],
  );

  if (view === undefined || mapping === undefined || fit === undefined) {
    return null;
  }

  const { confirmed } = mapping;
  const held = heldDraft(draft, fit, revision);
  const stored = new Map(mapping.columns.map((each) => [each.column, each]));

  const changed = new Map(
    [...held.columns].filter(([column, own]) =>
      differs(own, stored.get(column), confirmed),
    ),
  );

  const unsaved = new Map(
    [...changed].filter(([, { savedIn }]) => savedIn === undefined),
  );

  const ownSource =
    held.source && !isSameSource(held.source.answer, chosenSource)
      ? held.source
      : undefined;

  const ownAddress =
    held.address?.answer === addressOf(mapping) ? undefined : held.address;

  const source = ownSource?.savedIn === undefined ? ownSource : undefined;
  const address = ownAddress?.savedIn === undefined ? ownAddress : undefined;

  const isLost =
    draft !== undefined &&
    draft.fit !== fit &&
    ([...draft.columns.values()].some(({ savedIn }) => savedIn === undefined) ||
      [...draft.typed.values()].some((text) => text !== ""));

  return {
    mapping,
    key: `${fit}/${shownSaved}`,
    partSavedIn: held.partSavedIn,
    sourceBeforeSave:
      held.source === undefined ? held.sourceBeforeSave : undefined,
    draft: draftOver(mapping, held),
    unsaved: { columns: unsaved, source, address },
    waiting: waitingAmong([...unsaved.values(), source, address]),
    hasDraft:
      changed.size > 0 || ownSource !== undefined || ownAddress !== undefined,
    startsAgain: isLost,
    changedMeanwhile:
      [...changed].some(([column, own]) => {
        const now = stored.get(column);

        return (
          now !== undefined &&
          isReplaced(own, savedState(now, hidden), revision)
        );
      }) ||
      (source !== undefined &&
        isReplaced(source, answerState(chosenSource), revision)) ||
      (address !== undefined &&
        isReplaced(address, answerState(addressOf(mapping)), revision)),
    decide,
    giveRules,
    finishWriting,
    answerSource: (answer: SourceAnswer) => {
      change((before) => ({
        ...before,
        source: {
          answer,
          act: Symbol("act"),
          base: before.source ? before.source.base : answerState(chosenSource),
          baseIn: before.source?.baseIn ?? 0,
          isWriting: answer.name !== (before.source?.answer.name ?? ""),
        },
      }));
    },
    answerAddress: (answer: boolean) => {
      change((before) => ({
        ...before,
        address: {
          answer,
          act: Symbol("act"),
          base: before.address?.base ?? answerState(addressOf(mapping)),
          baseIn: before.address?.baseIn ?? 0,
        },
      }));
    },
    showSaved: () => {
      setDraft(undefined);
      setShownSaved(shownSaved + 1);
    },
    takeNewest: () => {
      change((before) => ({
        ...before,
        columns: new Map(
          [...before.columns].map(([column, own]) => {
            const now = stored.get(column);

            return [
              column,
              {
                ...own,
                base: now === undefined ? own.base : savedState(now, hidden),
                baseIn: revision,
                isWriting: false,
                refused: undefined,
              },
            ];
          }),
        ),
        source: before.source && {
          ...before.source,
          base: answerState(chosenSource),
          baseIn: revision,
          isWriting: false,
          refused: undefined,
        },
        address: before.address && {
          ...before.address,
          base: answerState(addressOf(mapping)),
          baseIn: revision,
          refused: undefined,
        },
      }));
    },
    saved: (sent: SentChoices, savedIn: number, isPart = false) => {
      const keptFrom = <Each extends Kept>(
        now: Each | undefined,
        own: Each | undefined,
        base: SavedState | undefined,
      ) =>
        own === undefined || now === undefined
          ? now
          : {
              ...now,
              base,
              baseIn: savedIn,
              savedIn: now === own ? savedIn : now.savedIn,
            };

      setDraft((before) => {
        if (before === undefined) {
          return before;
        }

        const columns = new Map(before.columns);

        for (const [column, { own, choice }] of sent.columns) {
          const now = keptFrom(
            columns.get(column),
            own,
            sentState(choice, stored.get(column), hidden),
          );

          if (now !== undefined) {
            columns.set(column, now);
          }
        }

        return {
          ...before,
          columns,
          source: keptFrom(before.source, sent.source, undefined),
          address: keptFrom(
            before.address,
            sent.address,
            answerState(sent.address?.answer),
          ),
          partSavedIn: isPart ? savedIn : undefined,
          sourceBeforeSave: isPart
            ? (before.source?.answer ?? before.sourceBeforeSave)
            : undefined,
        };
      });
    },
    refused: (act: symbol, refused: Advice) => {
      const told = <Each extends Kept>(own: Each): Each =>
        own.act === act ? { ...own, refused } : own;

      setDraft(
        (before) =>
          before && {
            ...before,
            columns: new Map(
              [...before.columns].map(([column, own]) => [column, told(own)]),
            ),
            source: before.source && told(before.source),
            address: before.address && told(before.address),
          },
      );
    },
    allSaved: () => {
      setDraft((before) => before && { ...before, partSavedIn: undefined });
    },
  };
}

export type KeptColumns = NonNullable<ReturnType<typeof useColumnDraft>>;

export function useKeptStep(view: ImportAnswer | undefined) {
  const [at, setAt] = useState<At>();
  const [savedIn, setSavedIn] = useState(0);
  const [resetIn, setResetIn] = useState<number>();
  const revision = view?.revision ?? 0;

  const row = useRowPick(view, () => {
    setAt({ place: "file", revision });
  });

  const columns = useColumnDraft(view);

  if (view === undefined) {
    return null;
  }

  const place = placeOf(view, at, savedIn, row?.isHeld === true);

  const hasMovedOn =
    at?.place === "columns" && at.revision < savedIn && savedIn <= revision;

  if (place === "columns" && (at?.place !== "columns" || hasMovedOn)) {
    setAt({ place, revision });
  } else if (hasMovedOn) {
    setAt(undefined);
  }

  const ownSave: (after: number) => void = setSavedIn;

  return {
    place,
    isPicked:
      at?.picked === true && at.place === place && at.revision === revision,
    pick: (next: Place) => {
      setAt({ place: next, revision, picked: true });
      setResetIn(undefined);
    },
    ownSave,
    resetsEdits:
      view.prepared?.mapping?.hasEdits === true && resetIn === revision,
    chooseReset: (isChosen: boolean) => {
      setResetIn(isChosen ? revision : undefined);
    },
    keepReset: (after: number) => {
      setResetIn((before) => (before === undefined ? before : after));
    },
    row,
    columns,
  };
}

export type KeptStep = NonNullable<ReturnType<typeof useKeptStep>>;
