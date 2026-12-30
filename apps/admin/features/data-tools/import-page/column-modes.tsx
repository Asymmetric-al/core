import type { ColumnMode } from "@asym/api/admin/imports-migration/column-labels";
import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  columnName,
  fieldUse,
  MODE_NAMES,
  MODE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { chooseMode } from "./import-api";
import { Choice } from "./parts";
import type { StepProps } from "./step-props";

type Column = NonNullable<ImportAnswer["columnModes"]>[number];

interface Wish {
  readonly column: number;
  readonly mode: ColumnMode;
}

const NONE: readonly Wish[] = [];
const NO_MODES: readonly ColumnMode[] = [];
const MODES_BEFORE_REPLACE: readonly ColumnMode[] = ["fill_empty", "ignore"];

const modesOf = ({ mayChoose, modes }: Column): readonly ColumnMode[] =>
  modes ?? (mayChoose ? MODES_BEFORE_REPLACE : NO_MODES);

const requestFor = (planRevision: number, { column, mode }: Wish) =>
  `mode/${planRevision}/${column}/${mode}`;

function ColumnChoice({
  id,
  column,
  mode,
  onChoose,
}: {
  id: string;
  column: Column;
  mode: ColumnMode;
  onChoose: ((mode: ColumnMode) => void) | undefined;
}) {
  const group = useRef<HTMLDivElement>(null);
  const hasFocus = useRef(false);
  const [hasChosen, setHasChosen] = useState(false);

  const modes =
    onChoose !== undefined && (column.mayChoose || hasChosen)
      ? modesOf(column)
      : NO_MODES;

  useEffect(() => {
    if (
      modes.length > 0 &&
      hasFocus.current &&
      document.activeElement === document.body
    ) {
      group.current?.querySelector<HTMLElement>('[role="radio"]')?.focus();
    }
  }, [modes]);

  const isOffered = modes.includes(mode);
  const isSaved = mode === column.mode;
  const changes = isSaved ? column.changes : null;
  const note = isSaved ? column.note : null;

  const describedBy = [
    ...(isOffered ? [] : [`${id}-mode`]),
    ...(changes ? [`${id}-changes`] : []),
    ...(note ? [`${id}-note`] : []),
  ].join(" ");

  const facts = (
    <>
      {changes ? <p id={`${id}-changes`}>{changes}</p> : null}
      {note ? (
        <p id={`${id}-note`} className="text-muted-foreground">
          {note}
        </p>
      ) : null}
    </>
  );

  return (
    <li className="flex min-w-0 flex-col gap-x-6 gap-y-2 border-t py-3 sm:flex-row sm:justify-between">
      <div className="min-w-0 wrap-anywhere">
        <p id={`${id}-name`} className="font-medium">
          <bdi>{column.header?.trim() || columnName(column.column)}</bdi>
        </p>
        <p id={`${id}-field`} className="text-muted-foreground">
          {fieldUse(column.label)}
        </p>
      </div>
      <div className="flex min-w-0 flex-col gap-2 sm:w-72 sm:shrink-0">
        {isOffered ? null : (
          <>
            <p id={`${id}-mode`}>{MODE_NAMES[mode]}</p>
            {facts}
          </>
        )}
        {modes.length === 0 ? null : (
          <RadioGroup
            ref={group}
            aria-labelledby={`${id}-name ${id}-field`}
            aria-describedby={describedBy || undefined}
            value={isOffered ? mode : ""}
            onFocus={() => {
              hasFocus.current = true;
            }}
            onBlur={() => {
              hasFocus.current = false;
            }}
            onValueChange={(value: string) => {
              const chosen = modes.find((each) => each === value);

              if (chosen !== undefined) {
                setHasChosen(true);
                onChoose?.(chosen);
              }
            }}
          >
            {modes.map((each) => (
              <Choice key={each} id={`${id}-${each}`} value={each}>
                {MODE_NAMES[each]}
              </Choice>
            ))}
          </RadioGroup>
        )}
        {isOffered ? facts : null}
      </div>
    </li>
  );
}

export function ColumnModes({
  view,
  planRevision,
  isOpen,
  waits,
  failed,
  sending,
  change,
}: Pick<StepProps, "view" | "change"> & {
  planRevision: number;
  isOpen: boolean;
  waits: boolean;
  failed: boolean;
  sending: string | undefined;
}) {
  const id = useId();
  const announce = useStatusAnnouncer();
  const [waiting, setWaiting] = useState(NONE);
  const columns = view.columnModes ?? [];

  if (failed && waiting.length > 0) {
    setWaiting(NONE);
  }

  const send = (wish: Wish) => {
    change({
      same: requestFor(planRevision, wish),
      carryOut: async (operationId) => {
        setWaiting((before) => before.filter((each) => each !== wish));

        const saved = await chooseMode(
          {
            importId: view.id,
            operationId: operationId(0),
            expectedRevision: view.revision,
          },
          { ...wish, planRevision },
        );

        announce("");
        announce(MODE_WORDS.saved);

        return saved;
      },
    });
  };

  const sendNext = useEffectEvent(() => {
    const [next] = waiting;

    if (next !== undefined) {
      send(next);
    }
  });

  useEffect(() => {
    if (!waits && !failed && waiting.length > 0) {
      sendNext();
    }
  }, [failed, waiting, waits]);

  const modeShown = (each: Column): ColumnMode => {
    const { column, mode } = each;
    const modes = modesOf(each);
    const wish = waiting.find((other) => other.column === column);

    return (
      modes.find((other) => other === wish?.mode) ??
      modes.find(
        (other) =>
          sending === requestFor(planRevision, { column, mode: other }),
      ) ??
      mode
    );
  };

  const choose = (wish: Wish) => {
    if (waits) {
      setWaiting((before) => [
        ...before.filter(({ column }) => column !== wish.column),
        wish,
      ]);
    } else {
      send(wish);
    }
  };

  return columns.length === 0 ? null : (
    <section
      aria-labelledby={`${id}-heading`}
      className="flex max-w-2xl flex-col gap-2 text-sm"
    >
      <h4 id={`${id}-heading`} className="font-medium">
        {MODE_WORDS.heading}
      </h4>
      <p className="text-muted-foreground">{MODE_WORDS.hint}</p>
      {columns.some(
        (each) => each.mode === "replace" || modesOf(each).includes("replace"),
      ) ? (
        <p className="text-muted-foreground">{MODE_WORDS.replaceHint}</p>
      ) : null}
      <ul className="flex flex-col">
        {columns.map((each) => (
          <ColumnChoice
            key={each.column}
            id={`${id}-${each.column}`}
            column={each}
            mode={modeShown(each)}
            onChoose={
              isOpen
                ? (mode) => {
                    choose({ column: each.column, mode });
                  }
                : undefined
            }
          />
        ))}
      </ul>
    </section>
  );
}
