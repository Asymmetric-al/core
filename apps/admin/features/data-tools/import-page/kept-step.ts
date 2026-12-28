import type { LeftOutReason } from "@asym/api/admin/imports-migration/column-labels";
import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { useCallback, useMemo, useState } from "react";

import type { GivenRules } from "./import-api";
import type { SourceAnswer } from "./source-question";
import type { Prepared } from "./step-props";

export type Mapping = NonNullable<Prepared["mapping"]>;

export type Place = "choose" | "file" | "columns" | "review" | "results";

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

interface KeptDraft extends ColumnDraft {
  readonly fit: string;
  readonly base: string;
  readonly partSavedIn?: number;
  readonly sourceBeforeSave?: SourceAnswer | undefined;
  readonly savedIn?: number;
}

export interface RowDraft {
  readonly headerRow: number | undefined;
  readonly separator: Mapping["separator"] | null;
  readonly tried: Mapping["separator"] | null;
}

const fitOf = ({ fileId, headerRow, separator, sheet }: Mapping) =>
  JSON.stringify([fileId, headerRow, separator, sheet]);

const savedChoices = (
  { confirmed, columns }: Mapping,
  source: string | null | undefined,
) =>
  JSON.stringify([
    confirmed,
    source,
    columns.map(
      ({ column, field, chosen, reason, fromAddressService, rules }) => [
        column,
        field,
        chosen,
        reason,
        fromAddressService,
        rules?.dateFormat,
        rules?.country,
        rules?.blankTokens,
        rules?.override && [rules.override.at, rules.override.yours],
      ],
    ),
  ]);

function savedDecision({
  field,
  proposed,
  chosen,
  reason,
}: Mapping["columns"][number]): Decision {
  if (field === null) {
    return { way: "leave", reason: reason ?? null };
  }

  return field === proposed && chosen !== true
    ? { way: "proposed", field }
    : { way: "field", field };
}

const savedDraft = ({ confirmed, columns }: Mapping): ColumnDraft => ({
  decisions: new Map(
    confirmed ? columns.map((each) => [each.column, savedDecision(each)]) : [],
  ),
  rules: new Map(
    columns.flatMap(({ column, rules }) =>
      rules === undefined
        ? []
        : [
            [
              column,
              { ...rules, override: rules.override && { kept: true } },
            ] as const,
          ],
    ),
  ),
  typed: new Map(),
  addressService: confirmed
    ? columns.find(({ fromAddressService: given }) => given !== undefined)
        ?.fromAddressService
    : undefined,
});

function furthestPlace(
  { confirmed, plan, prepared }: ImportAnswer,
  isChecking: boolean,
): Place {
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

function placeOf(
  view: ImportAnswer,
  at: At | undefined,
  savedIn: number,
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
    (at.place === "columns" && !movesOn && hasColumns);

  return stays ? at.place : furthest;
}

export function useKeptStep(view: ImportAnswer | undefined) {
  const [at, setAt] = useState<At>();
  const [savedIn, setSavedIn] = useState(0);
  const [draft, setDraft] = useState<KeptDraft>();
  const [row, setRow] = useState<RowDraft & { readonly revision: number }>();
  const [shownSaved, setShownSaved] = useState(0);

  const mapping = view?.prepared?.mapping ?? undefined;
  const source = view?.prepared?.sources?.chosen;
  const fit = mapping && fitOf(mapping);

  const saved = useMemo(
    () => mapping && savedChoices(mapping, source),
    [mapping, source],
  );

  const current = view?.revision;

  const keep = useCallback(
    (update: (before: ColumnDraft) => ColumnDraft) => {
      if (
        mapping === undefined ||
        fit === undefined ||
        saved === undefined ||
        current === undefined
      ) {
        return;
      }

      setDraft((before) => {
        const matching =
          before?.fit === fit &&
          !(before.savedIn !== undefined && before.savedIn <= current)
            ? before
            : undefined;

        const updated = update(matching ?? savedDraft(mapping));

        return {
          ...updated,
          fit,
          base: matching?.base ?? saved,
          partSavedIn: matching?.partSavedIn,
        };
      });
    },
    [mapping, fit, saved, current],
  );

  if (view === undefined) {
    return null;
  }

  const { revision } = view;
  const place = placeOf(view, at, savedIn);

  if (
    place === "columns" &&
    (at?.place !== "columns" || (at.revision < savedIn && savedIn <= revision))
  ) {
    setAt({ place, revision });
  }

  if (
    draft?.partSavedIn === revision &&
    saved !== undefined &&
    draft.base !== saved
  ) {
    setDraft({
      ...draft,
      base: saved,
      sourceBeforeSave: draft.source,
      source: undefined,
    });
  }

  const open =
    draft?.savedIn !== undefined && draft.savedIn <= revision
      ? undefined
      : draft;

  const fitting = open?.fit === fit ? open : undefined;
  const ownSave: (after: number) => void = setSavedIn;

  return {
    place,
    isPicked:
      at?.picked === true && at.place === place && at.revision === revision,
    pick: (next: Place) => {
      setAt({ place: next, revision, picked: true });
    },
    ownSave,
    row: row?.revision === revision ? row : undefined,
    keepRow: (next: RowDraft) => {
      setRow({ ...next, revision });
    },
    columns:
      mapping === undefined || fit === undefined || saved === undefined
        ? undefined
        : {
            mapping,
            key: `${fit}/${shownSaved}`,
            partSavedIn: open?.partSavedIn,
            sourceBeforeSave:
              fitting?.source === undefined
                ? fitting?.sourceBeforeSave
                : undefined,
            draft: fitting ?? savedDraft(mapping),
            hasDraft: fitting !== undefined,
            startsAgain: open !== undefined && fitting === undefined,
            changedMeanwhile: fitting !== undefined && fitting.base !== saved,
            keep,
            showSaved: () => {
              setDraft(undefined);
              setShownSaved(shownSaved + 1);
            },
            partSaved: (after: number) => {
              setDraft((before) => before && { ...before, partSavedIn: after });
            },
            allSaved: (after: number) => {
              setDraft((before) => before && { ...before, savedIn: after });
            },
          },
  };
}

export type KeptStep = NonNullable<ReturnType<typeof useKeptStep>>;

export type KeptColumns = NonNullable<KeptStep["columns"]>;
