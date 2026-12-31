import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  CLEAR_WORDS,
  MODE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useEffect, useEffectEvent, useState } from "react";

import type { ClearPress } from "./column-clear";
import { clearColumn } from "./import-api";
import type { StepProps } from "./step-props";

interface ClearWish extends ClearPress {
  readonly column: number;
}

const requestsFor = (revision: number, column: number) =>
  `clear/${revision}/${column}/`;

const isOffered = (
  { columnModes }: ImportAnswer,
  { column, action, values }: ClearWish,
) => {
  const clear = columnModes?.find((each) => each.column === column)?.clear;

  return (
    clear?.may.includes(action) === true &&
    (values === undefined || clear.values === values)
  );
};

export function useColumnClear({
  view,
  planRevision,
  waits,
  isHeld,
  failed,
  sending,
  change,
}: Pick<StepProps, "change" | "view"> & {
  planRevision: number;
  waits: boolean;
  isHeld: boolean;
  failed: boolean;
  sending: string | undefined;
}) {
  const announce = useStatusAnnouncer();
  const [waiting, setWaiting] = useState<ClearWish>();

  if (
    waiting !== undefined &&
    (isHeld || failed || !isOffered(view, waiting))
  ) {
    setWaiting(undefined);
  }

  const save = (wish: ClearWish) => {
    change({
      same: `${requestsFor(view.revision, wish.column)}${wish.action}`,
      isForColumn: true,
      carryOut: async (operationId) => {
        setWaiting((before) => (before === wish ? undefined : before));

        const saved = await clearColumn(
          {
            importId: view.id,
            operationId: operationId(0),
            expectedRevision: view.revision,
          },
          { ...wish, planRevision },
        );

        announce("");
        announce(
          wish.action === "confirm" ? CLEAR_WORDS.saved : MODE_WORDS.saved,
        );

        return saved;
      },
    });
  };

  const saveWaiting = useEffectEvent(() => {
    if (waiting !== undefined) {
      save(waiting);
    }
  });

  useEffect(() => {
    if (!waits && waiting !== undefined) {
      saveWaiting();
    }
  }, [waiting, waits]);

  return {
    wait: (column: number) =>
      isHeld ||
      waiting?.column === column ||
      sending?.startsWith(requestsFor(view.revision, column)) === true,
    press: (wish: ClearWish) => {
      if (waits) {
        setWaiting(wish);
      } else {
        save(wish);
      }
    },
  };
}

export type ColumnClears = ReturnType<typeof useColumnClear>;
