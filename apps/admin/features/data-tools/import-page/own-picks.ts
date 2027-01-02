import type { ColumnMode } from "@asym/api/admin/imports-migration/column-labels";
import type {
  ImportAnswer,
  ValuesAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import {
  columnName,
  MODE_NAMES,
  savedChoiceIs,
} from "@asym/api/admin/imports-migration/import-words";
import { useState } from "react";

import { modesOf } from "./column-modes";
import type { ModeColumn } from "./column-modes";
import { fitOf, isAfter, isReplaced, optionColumns } from "./kept-step";
import type { OwnMode, OwnPick, OwnValue, SentChoices } from "./kept-step";

type Listed = ValuesAnswer["values"][number];

export interface NamedPick {
  readonly step: "review" | "values";
  readonly key: string;
  readonly name: string;
  readonly choice: string;
  readonly saved?: string;
}

const NONE: readonly OwnPick[] = [];

const valueState = ({
  decided,
  optionId,
}: Pick<Listed, "decided" | "optionId">) => ({
  shown: JSON.stringify([decided, optionId]),
});

const modeState = ({ mode }: Pick<OwnMode, "mode">) => ({ shown: mode });

const ownState = (own: OwnPick) =>
  own.about === "mode"
    ? modeState(own)
    : valueState({ decided: true, optionId: own.optionId });

const listedAs = ({ row }: OwnValue, { values }: ValuesAnswer) => {
  const item = values.find((each) => each.row === row);

  return item && valueState(item).shown;
};

const isForSame = (one: OwnPick, other: OwnPick): boolean =>
  one.column === other.column &&
  (one.about === "value"
    ? other.about === "value" && one.row === other.row
    : other.about === "mode");

const columnOf = (view: ImportAnswer | undefined, own: OwnPick) =>
  own.about === "mode"
    ? view?.columnModes?.find(
        ({ column, label }) => column === own.column && label === own.label,
      )
    : undefined;

function named(view: ImportAnswer | undefined, own: OwnPick): NamedPick {
  if (own.about === "value") {
    return {
      step: "values",
      key: `${own.column}/${own.row}`,
      name: own.source,
      choice: own.option,
    };
  }

  const now = columnOf(view, own);

  return {
    step: "review",
    key: `${own.column}`,
    name: now?.header?.trim() || columnName(own.column),
    choice: MODE_NAMES[own.mode],
    saved: savedChoiceIs(now === undefined ? [] : [MODE_NAMES[now.mode]]),
  };
}

function fits(view: ImportAnswer, own: OwnPick): boolean {
  const mapping = view.prepared?.mapping ?? undefined;

  if (mapping === undefined || fitOf(mapping) !== own.fit) {
    return false;
  }

  if (own.about === "value") {
    return optionColumns({ ...view, hidden: false }).some(
      ({ column, field }) => column === own.column && field === own.field,
    );
  }

  const now = columnOf(view, own);

  return (
    view.plan === null ||
    view.hidden ||
    (now !== undefined && modesOf(now).includes(own.mode))
  );
}

export function useOwnPicks(
  view: ImportAnswer | undefined,
  earlier: readonly OwnPick[] | undefined,
  running: SentChoices | undefined,
) {
  const [picks, setPicks] = useState(NONE);
  const [isRestored, setIsRestored] = useState(false);

  if (view !== undefined && earlier !== undefined && !isRestored) {
    setIsRestored(true);
    setPicks(earlier);
  }

  if (view?.prepared === null && picks.length > 0) {
    setPicks(NONE);
  }

  const revision = view?.revision ?? 0;
  const mapping = view?.prepared?.mapping ?? undefined;
  const sent = running?.pick;
  const isSent = ({ act }: OwnPick) => act === sent?.act;

  const isLater = (own: OwnPick, than: number) =>
    isAfter(
      own,
      sent !== undefined && isForSame(sent, own) && !isSent(own)
        ? sent
        : undefined,
      than,
    );

  const open =
    view === undefined || view.confirmed
      ? NONE
      : picks.filter(({ savedIn }) => savedIn === undefined);

  const fitting =
    view === undefined ? NONE : open.filter((own) => fits(view, own));

  const unsaved = fitting.filter((own) => {
    const now = columnOf(view, own);
    const saved = now === undefined ? own.base : modeState(now);

    return saved?.shown !== ownState(own).shown || isLater(own, revision);
  });

  const fittingValues = fitting.filter((own) => own.about === "value");
  const values = fittingValues.filter((own) => unsaved.includes(own));
  const modes = unsaved.filter((own) => own.about === "mode");

  const shownOver = (seen: number) => (own: OwnPick) =>
    own.savedIn === undefined ? unsaved.includes(own) : own.savedIn > seen;

  const put = (own: OwnPick) => {
    setPicks((before) => [
      ...before.filter((each) => !isForSame(each, own)),
      own,
    ]);
  };

  const drop = (dropped: readonly OwnPick[]) => {
    const acts = new Set(dropped.map(({ act }) => act));
    setPicks((before) => before.filter(({ act }) => !acts.has(act)));
  };

  const isBehind = (own: OwnPick) => isSent(own) && !fitting.includes(own);

  const known = fitting.filter(
    (own) => !unsaved.includes(own) && own.base?.shown !== ownState(own).shown,
  );

  if (known.length > 0) {
    drop(known);
  }

  const dropUnsaved = (about: OwnPick["about"]) => {
    setPicks((before) =>
      before.filter((own) => own.about !== about || own.savedIn !== undefined),
    );
  };

  const changeSame = (own: OwnPick, changed: (each: OwnPick) => OwnPick) => {
    setPicks((before) =>
      before.map((each) => (isForSame(each, own) ? changed(each) : each)),
    );
  };

  return {
    left: picks.filter((own) => !isBehind(own)),
    staysBehind: picks.some(isBehind),
    named: unsaved.map((own) => named(view, own)),
    gone: open.filter((own) => !isSent(own) && !fitting.includes(own)),
    drop,
    saved: (own: OwnPick, savedIn: number) => {
      changeSame(own, (each) => ({
        ...each,
        base: ownState(own),
        baseIn: savedIn,
        savedIn: each.act === own.act ? savedIn : each.savedIn,
      }));
    },
    lost: (own: OwnPick, expectedRevision: number) => {
      changeSame(own, (each) => ({
        ...each,
        base: undefined,
        baseIn: expectedRevision + 1,
      }));
    },
    values: {
      unsaved: values,
      shownIn: (column: number, list: ValuesAnswer) =>
        new Map(
          picks
            .filter((own) => own.about === "value")
            .filter((own) => own.column === column)
            .filter(shownOver(list.revision))
            .map((own) => [own.row, own]),
        ),
      foundIn: (column: number, list: ValuesAnswer) =>
        fittingValues.filter(
          (own) =>
            own.column === column &&
            !isSent(own) &&
            !isLater(own, list.revision) &&
            own.seenIn < list.revision &&
            listedAs(own, list) === ownState(own).shown,
        ),
      missedIn: (column: number, list: ValuesAnswer) =>
        fittingValues.filter((own) => {
          const shown = listedAs(own, list);

          return (
            own.column === column &&
            !values.includes(own) &&
            shown !== undefined &&
            shown !== ownState(own).shown
          );
        }),
      pick: (
        picked: Pick<
          OwnValue,
          "column" | "field" | "option" | "optionId" | "seenIn"
        >,
        item: Listed,
      ) => {
        if (mapping === undefined) {
          return false;
        }

        const own: OwnValue = {
          ...picked,
          about: "value",
          act: Symbol("act"),
          fit: fitOf(mapping),
          row: item.row,
          source: item.source,
          base: valueState(item),
          baseIn: 0,
        };

        const before = picks.find((each) => isForSame(each, own));
        const isAhead = before !== undefined && before.baseIn > own.seenIn;

        put(
          isAhead ? { ...own, base: before.base, baseIn: before.baseIn } : own,
        );

        return values.every((each) => isForSame(each, own));
      },
      takeNewest: () => {
        const acts = new Set(values.map(({ act }) => act));

        setPicks((before) =>
          before.map((own) =>
            own.about === "value" && acts.has(own.act)
              ? { ...own, seenIn: revision }
              : own,
          ),
        );
      },
      showSaved: () => {
        dropUnsaved("value");
      },
    },
    modes: {
      unsaved: modes,
      shown: new Map(
        picks
          .filter((own) => own.about === "mode")
          .filter((own) => own.isAside !== true)
          .filter(shownOver(revision))
          .map((own) => [own.column, own.mode]),
      ),
      changedMeanwhile: modes.some((own) => {
        const now = columnOf(view, own);

        return now !== undefined && isReplaced(own, modeState(now), revision);
      }),
      pick: (now: ModeColumn, mode: ColumnMode) => {
        if (mapping === undefined) {
          return false;
        }

        const own: OwnMode = {
          about: "mode",
          act: Symbol("act"),
          fit: fitOf(mapping),
          column: now.column,
          label: now.label,
          mode,
          base: modeState(now),
          baseIn: 0,
        };

        const before = picks.find((each) => isForSame(each, own));

        const isAhead =
          before !== undefined &&
          (before.savedIn === undefined || before.savedIn > revision);

        put(
          isAhead ? { ...own, base: before.base, baseIn: before.baseIn } : own,
        );

        return modes.every((each) => isForSame(each, own));
      },
      setAside: () => {
        setPicks((before) =>
          before.map((own) =>
            own.about === "mode" && own.savedIn === undefined
              ? { ...own, isAside: true }
              : own,
          ),
        );
      },
      takeNewest: () => {
        setPicks((before) =>
          before.map((own) => {
            if (own.about !== "mode") {
              return own;
            }

            const now = columnOf(view, own);

            return {
              ...own,
              ...(now && { base: modeState(now), baseIn: revision }),
              isAside: false,
            };
          }),
        );
      },
      showSaved: () => {
        dropUnsaved("mode");
      },
    },
  };
}

export type OwnPicks = ReturnType<typeof useOwnPicks>;
