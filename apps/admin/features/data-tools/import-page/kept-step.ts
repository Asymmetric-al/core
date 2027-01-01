import type {
  ColumnMode,
  LeftOutReason,
} from "@asym/api/admin/imports-migration/column-labels";
import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { useCallback, useState } from "react";

import type { ColumnChoice, GivenRules } from "./import-api";
import { sourceOf } from "./source-question";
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

export interface ApartColumn {
  readonly column: number;
  readonly header: string;
  readonly act: symbol | undefined;
  readonly decision: Decision | undefined;
  readonly rules: GivenRules | undefined;
  readonly typed: string;
}

interface Apart<Source, Address> {
  readonly columns: readonly ApartColumn[];
  readonly source: Source | undefined;
  readonly address: Address | undefined;
}

export type ApartChoices = Apart<SourceAnswer, boolean>;

type KeptApart = Apart<OwnAnswer<SourceAnswer>, OwnAnswer<boolean>>;

interface KeptDraft {
  readonly fit: string;
  readonly headers: ReadonlyMap<number, string>;
  readonly apart?: KeptApart | undefined;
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
  readonly fileId: string;
  readonly sheet: PreparedFile["sheet"];
}

interface OfColumn extends Kept {
  readonly column: number;
  readonly fit: string;
}

export interface OwnValue extends OfColumn {
  readonly about: "value";
  readonly field: string;
  readonly row: number;
  readonly source: string;
  readonly optionId: string | null;
  readonly option: string;
  readonly seenIn: number;
}

export interface OwnMode extends OfColumn {
  readonly about: "mode";
  readonly label: string;
  readonly mode: ColumnMode;
  readonly isAside?: boolean;
}

export type OwnPick = OwnMode | OwnValue;

export interface SentChoices {
  readonly pick?: OwnPick | undefined;
  readonly row?: OwnRow | undefined;
  readonly columns: ReadonlyMap<
    number,
    { readonly own: OwnColumn; readonly choice: ColumnChoice }
  >;
  readonly source?: OwnAnswer<SourceAnswer> | undefined;
  readonly address?: OwnAnswer<boolean> | undefined;
}

export const fitOf = ({ fileId, headerRow, separator, sheet }: Mapping) =>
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

function sentSource(answer: SourceAnswer): SavedState | undefined {
  const source = sourceOf(answer);

  return source !== undefined && "id" in source
    ? answerState(source.id)
    : undefined;
}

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

const isUnsaved = (kept: Kept | undefined) =>
  kept !== undefined && kept.savedIn === undefined;

export const isAfter = (own: Kept, sent: Kept | undefined, revision: number) =>
  own.savedIn === undefined &&
  (own.baseIn > revision || (sent !== undefined && sent !== own));

const orNone = (apart: KeptApart): KeptApart | undefined =>
  apart.columns.length === 0 &&
  apart.source === undefined &&
  apart.address === undefined
    ? undefined
    : apart;

function setApart({
  headers,
  columns: own,
  typed,
  source,
  address,
  apart: earlier,
}: KeptDraft): KeptApart | undefined {
  const columns = [...headers].flatMap(
    ([column, header]): readonly ApartColumn[] => {
      const kept = own.get(column);
      const text = typed.get(column)?.trim() ?? "";

      if (!isUnsaved(kept) && text === "") {
        return [];
      }

      const older = earlier?.columns.find(
        (each) => each.column === column && each.header === header,
      );

      const newest = kept ?? older;

      return [
        {
          column,
          header,
          act: newest?.act,
          decision: newest?.decision,
          rules: newest?.rules,
          typed: text === "" ? (older?.typed ?? "") : text,
        },
      ];
    },
  );

  const isNewer = (before: ApartColumn) =>
    columns.some(
      ({ column, header }) =>
        column === before.column && header === before.header,
    );

  return orNone({
    columns: [
      ...columns,
      ...(earlier?.columns ?? []).filter((each) => !isNewer(each)),
    ],
    source: isUnsaved(source) ? source : earlier?.source,
    address: isUnsaved(address) ? address : earlier?.address,
  });
}

const isSameAct = (
  one: Pick<ApartColumn, "act"> | undefined,
  other: Kept | undefined,
) => other !== undefined && one?.act === other.act;

const partOf = (
  apart: KeptApart | undefined,
  sent: SentChoices | undefined,
  isOfSent: boolean,
): KeptApart | undefined =>
  apart &&
  orNone({
    columns: apart.columns.filter((each) => {
      const own = sent?.columns.get(each.column)?.own;

      return (each.typed === "" && isSameAct(each, own)) === isOfSent;
    }),
    source:
      isSameAct(apart.source, sent?.source) === isOfSent
        ? apart.source
        : undefined,
    address:
      isSameAct(apart.address, sent?.address) === isOfSent
        ? apart.address
        : undefined,
  });

const answersIn = ({ columns, source, address }: KeptApart): ApartChoices => ({
  columns,
  source: source?.answer,
  address: address?.answer,
});

export const leftAfter = <Source, Address>(
  all: Apart<Source, Address>,
  used: ApartChoices,
): Apart<Source, Address> => ({
  columns: all.columns.filter(
    (each) =>
      !used.columns.some(
        ({ column, header }) =>
          column === each.column && header === each.header,
      ),
  ),
  source: used.source === undefined ? all.source : undefined,
  address: used.address === undefined ? all.address : undefined,
});

const hasOwn = ({ columns, typed, source, address }: KeptDraft): boolean =>
  columns.size > 0 ||
  typed.size > 0 ||
  source !== undefined ||
  address !== undefined;

const emptyDraft = (
  { fit, headers }: Pick<KeptDraft, "fit" | "headers">,
  apart: KeptApart | undefined,
): KeptDraft => ({
  fit,
  headers,
  apart,
  columns: new Map(),
  typed: new Map(),
});

const newDraft = (
  { columns }: Mapping,
  fit: string,
  apart: KeptApart | undefined,
): KeptDraft =>
  emptyDraft(
    {
      fit,
      headers: new Map(columns.map(({ column, header }) => [column, header])),
    },
    apart,
  );

function heldDraft(
  draft: KeptDraft | undefined,
  mapping: Mapping,
  revision: number,
): KeptDraft {
  const fit = fitOf(mapping);

  if (draft?.fit !== fit) {
    return newDraft(mapping, fit, draft && setApart(draft));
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

export const isReplaced = (
  { base, baseIn }: Kept,
  now: SavedState,
  revision: number,
): boolean =>
  base !== undefined && revision >= baseIn && !isSameState(base, now);

const isMadeElsewhere = (
  own: Kept | undefined,
  now: SavedState | undefined,
  revision: number,
): boolean =>
  own !== undefined && now !== undefined && isReplaced(own, now, revision);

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
  readonly leftIn?: number;
}

const isLeft = (
  { leftIn = Number.POSITIVE_INFINITY }: At,
  { revision }: ImportAnswer,
) => leftIn <= revision;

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
  keepsRow: boolean,
): Place {
  const furthest = furthestPlace(view, checkOf(view) !== null);

  const { prepared } = view;

  if (at === undefined || view.confirmed || prepared === null) {
    return furthest;
  }

  if (at.place === "values" && !canMatchValues(view)) {
    return furthest;
  }

  const hasColumns = Boolean(prepared.mapping) && isReady(prepared);

  const stays =
    at.revision === view.revision ||
    (!isLeft(at, view) &&
      ((at.place === "columns" && hasColumns) ||
        (at.place === "file" && keepsRow) ||
        (at.place === "review" && view.plan !== null) ||
        at.place === "values"));

  return stays ? at.place : furthest;
}

const WORK_PLACES: ReadonlySet<Place> = new Set([
  "columns",
  "values",
  "review",
]);

const isWorkedOn = (place: Place, { plan }: ImportAnswer): boolean =>
  WORK_PLACES.has(place) && (place !== "review" || plan !== null);

type Cell<Value> = ReturnType<typeof useState<Value>>;

const NO_ROWS: readonly OwnRow[] = [];

function useRowPick(
  view: ImportAnswer | undefined,
  [own, setOwn]: Cell<OwnRow>,
  [earlier = NO_ROWS, setEarlier]: Cell<readonly OwnRow[]>,
  running: SentChoices | undefined,
  onPick: () => void,
) {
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
    held !== undefined &&
    held.savedIn === undefined &&
    (isNew(held) || isAfter(held, running?.row, revision))
      ? held
      : undefined;

  if (
    held !== undefined &&
    unsaved === undefined &&
    isMadeElsewhere(held, now, revision)
  ) {
    setOwn({ ...held, base: now, baseIn: revision, savedIn: revision });
  }

  const isOlder =
    own !== undefined && own.fit !== fit && isUnsaved(own) && isNew(own);

  const kept = isOlder ? [own, ...earlier] : earlier;
  const onItsWay = kept.filter((row) => isSameAct(row, running?.row));
  const apart = kept.find((row) => !onItsWay.includes(row));

  const keep = (next: RowDraft) => {
    onPick();
    setOwn({
      headerRow: next.headerRow,
      separator: next.separator,
      tried: next.tried,
      fileId: file.id,
      sheet: file.sheet,
      fit,
      act: Symbol("act"),
      base: held?.base ?? now,
      baseIn: held?.baseIn ?? 0,
    });
  };

  const canUse =
    apart !== undefined &&
    isReady(prepared) &&
    apart.fileId === file.id &&
    apart.sheet === file.sheet &&
    (apart.headerRow === undefined || apart.separator === file.separator) &&
    unsaved === undefined &&
    isNew(apart);

  return {
    shown: held ?? saved,
    isHeld: held !== undefined,
    unsaved,
    waiting: waitingAmong([unsaved]),
    changedMeanwhile:
      unsaved !== undefined && isReplaced(unsaved, now, revision),
    apart,
    keepsApart: kept.length > 0,
    staysBehind: onItsWay.length > 0,
    left: {
      row: isOlder ? undefined : own,
      earlierRows: kept.filter((row) => !onItsWay.includes(row)),
    },
    closeApart: () => {
      setEarlier(onItsWay);

      if (isOlder) {
        setOwn(undefined);
      }
    },
    takeBack: canUse
      ? () => {
          setEarlier(undefined);
          keep({ ...apart, tried: file.separator });
        }
      : undefined,
    keep: (next: RowDraft) => {
      setEarlier(kept);
      keep(next);
    },
    saved: (sent: OwnRow, savedIn: number) => {
      setEarlier((before) => before?.filter((row) => !isSameAct(row, sent)));
      setOwn((before) =>
        before?.fit === sent.fit
          ? {
              ...before,
              base: rowState(prepared, sent),
              baseIn: savedIn,
              savedIn: before === sent ? savedIn : before.savedIn,
            }
          : before,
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
      onPick();
      setOwn(undefined);
    },
    drop: (sent: OwnRow) => {
      setOwn((before) => (before?.act === sent.act ? undefined : before));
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

function useColumnDraft(
  view: ImportAnswer | undefined,
  [draft, setDraft]: Cell<KeptDraft>,
  running: SentChoices | undefined,
) {
  const [shownSaved, setShownSaved] = useState(0);

  const mapping = view?.prepared?.mapping ?? undefined;
  const chosenSource = view?.prepared?.sources?.chosen;
  const fit = mapping && fitOf(mapping);
  const revision = view?.revision ?? 0;
  const hidden = view?.hidden ?? false;

  const change = useCallback(
    (update: (held: KeptDraft) => KeptDraft) => {
      if (mapping !== undefined) {
        setDraft((before) => update(heldDraft(before, mapping, revision)));
      }
    },
    [mapping, revision, setDraft],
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

  if (view !== undefined && draft && draft.fit !== fit && hasOwn(draft)) {
    setDraft(emptyDraft(draft, setApart(draft)));
  }

  const kept = draft?.apart;
  const onItsWay = partOf(kept, running, true);
  const settled = partOf(kept, running, false);

  const shared = {
    apart: settled && answersIn(settled),
    keepsApart: kept !== undefined,
    staysBehind: onItsWay !== undefined,
    left: draft && { ...draft, apart: settled },
    closeApart: () => {
      setDraft((before) => before && { ...before, apart: onItsWay });
    },
  };

  if (view === undefined || mapping === undefined || fit === undefined) {
    return { ...shared, columns: null };
  }

  const { confirmed } = mapping;
  const held = heldDraft(draft, mapping, revision);
  const stored = new Map(mapping.columns.map((each) => [each.column, each]));

  const changed = new Map(
    [...held.columns].filter(
      ([column, own]) =>
        differs(own, stored.get(column), confirmed) ||
        isAfter(own, running?.columns.get(column)?.own, revision),
    ),
  );

  const unsaved = new Map(
    [...changed].filter(([, { savedIn }]) => savedIn === undefined),
  );

  const ownSource =
    held.source &&
    (!isSameSource(held.source.answer, chosenSource) ||
      isAfter(held.source, running?.source, revision))
      ? held.source
      : undefined;

  const ownAddress =
    held.address &&
    (held.address.answer !== addressOf(mapping) ||
      isAfter(held.address, running?.address, revision))
      ? held.address
      : undefined;

  const stillOwn = new Map(
    [...held.columns].filter(([column, own]) => {
      const now = stored.get(column);

      return (
        changed.has(column) ||
        !isMadeElsewhere(own, now && savedState(now, hidden), revision)
      );
    }),
  );

  const isSourceKnown =
    ownSource === undefined &&
    isMadeElsewhere(held.source, answerState(chosenSource), revision);

  const isAddressKnown =
    ownAddress === undefined &&
    isMadeElsewhere(held.address, answerState(addressOf(mapping)), revision);

  if (stillOwn.size < held.columns.size || isSourceKnown || isAddressKnown) {
    setDraft({
      ...held,
      columns: stillOwn,
      source: isSourceKnown ? undefined : held.source,
      address: isAddressKnown ? undefined : held.address,
    });
  }

  const source = ownSource?.savedIn === undefined ? ownSource : undefined;
  const address = ownAddress?.savedIn === undefined ? ownAddress : undefined;

  const shownDraft = {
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
    takeBack: (fitting: ApartChoices) => {
      const act = Symbol("act");
      const again = { act, baseIn: revision };

      change((before) => {
        const own = new Map(before.columns);
        const typed = new Map(before.typed);

        for (const each of fitting.columns) {
          if (each.act !== undefined) {
            const now = stored.get(each.column);

            own.set(each.column, {
              ...again,
              base: now && savedState(now, hidden),
              decision: each.decision,
              rules: each.rules,
            });
          }

          if (each.typed !== "") {
            typed.set(each.column, each.typed);
          }
        }

        return {
          ...before,
          columns: own,
          typed,
          source:
            fitting.source === undefined
              ? before.source
              : {
                  ...again,
                  answer: fitting.source,
                  base: answerState(chosenSource),
                },
          address:
            fitting.address === undefined
              ? before.address
              : {
                  ...again,
                  answer: fitting.address,
                  base: answerState(addressOf(mapping)),
                },
          apart: before.apart && orNone(leftAfter(before.apart, fitting)),
        };
      });
    },
    showSaved: () => {
      setDraft(kept && newDraft(mapping, fit, kept));
      setShownSaved(shownSaved + 1);
    },
    drop: (finished: SentChoices) => {
      change((before) => ({
        ...before,
        columns: new Map(
          [...before.columns].filter(
            ([column, own]) =>
              finished.columns.get(column)?.own.act !== own.act,
          ),
        ),
        source:
          before.source?.act === finished.source?.act
            ? undefined
            : before.source,
        address:
          before.address?.act === finished.address?.act
            ? undefined
            : before.address,
      }));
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

        const apartStill = partOf(before.apart, sent, false);

        if (before.fit !== fit) {
          return { ...before, apart: apartStill };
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
          apart: apartStill,
          columns,
          source: keptFrom(
            before.source,
            sent.source,
            sent.source && sentSource(sent.source.answer),
          ),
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

  return { ...shared, columns: shownDraft };
}

export type KeptColumns = NonNullable<
  ReturnType<typeof useColumnDraft>["columns"]
>;

export interface KeptState {
  readonly at: At | undefined;
  readonly row: OwnRow | undefined;
  readonly earlierRows: readonly OwnRow[] | undefined;
  readonly columns: KeptDraft | undefined;
}

export function useKeptStep(
  view: ImportAnswer | undefined,
  earlier: KeptState | undefined,
  running: SentChoices | undefined,
) {
  const [at, setAt] = useState<At>();
  const [resetIn, setResetIn] = useState<number>();
  const ownRow = useState<OwnRow>();
  const earlierRows = useState<readonly OwnRow[]>();
  const draft = useState<KeptDraft>();
  const [isRestored, setIsRestored] = useState(false);
  const revision = view?.revision ?? 0;

  const row = useRowPick(view, ownRow, earlierRows, running, () => {
    setAt({ place: "file", revision });
  });

  const { left, staysBehind, ...ofColumns } = useColumnDraft(
    view,
    draft,
    running,
  );

  if (view === undefined) {
    return null;
  }

  if (
    view.prepared === null &&
    [ownRow, earlierRows, draft].some(([own]) => own !== undefined)
  ) {
    ownRow[1](undefined);
    earlierRows[1](undefined);
    draft[1](undefined);
  }

  const place = placeOf(view, at, row?.isHeld === true);

  const isPaused =
    at?.place === "values" && (view.hidden || checkOf(view) !== null);

  const isOther = at?.place !== place && !isPaused;

  const hasMovedOn =
    at !== undefined && WORK_PLACES.has(at.place) && isLeft(at, view);

  if (isWorkedOn(place, view) && (isOther || hasMovedOn)) {
    setAt({ place, revision });
  } else if (hasMovedOn) {
    setAt(undefined);
  }

  if (earlier !== undefined && !isRestored) {
    setIsRestored(true);
    setAt(earlier.at);
    ownRow[1](earlier.row);
    earlierRows[1](earlier.earlierRows);
    draft[1](earlier.columns);
  }

  const state: KeptState = {
    at,
    row: row?.left.row,
    earlierRows: row?.left.earlierRows,
    columns: left,
  };

  return {
    state,
    staysBehind: staysBehind || row?.staysBehind === true,
    place,
    isPicked:
      at?.picked === true && at.place === place && at.revision === revision,
    hidesValues:
      at?.place === "values" &&
      view.hidden &&
      optionColumns({ ...view, hidden: false }).length > 0,
    pick: (next: Place) => {
      setAt({ place: next, revision, picked: true });
      setResetIn(undefined);
    },
    stay: (here: Place) => {
      setAt({ place: here, revision });
    },
    leave: (places: readonly Place[], leftIn: number) => {
      setAt((before) =>
        before !== undefined && places.includes(before.place)
          ? { ...before, leftIn }
          : before,
      );
    },
    resetsEdits:
      view.prepared?.mapping?.hasEdits === true && resetIn === revision,
    chooseReset: (isChosen: boolean) => {
      setResetIn(isChosen ? revision : undefined);
    },
    keepReset: (after: number) => {
      setResetIn((before) => (before === undefined ? before : after));
    },
    row,
    ...ofColumns,
  };
}

export type KeptStep = NonNullable<ReturnType<typeof useKeptStep>>;
