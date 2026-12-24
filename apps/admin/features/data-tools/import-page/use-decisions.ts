import type {
  DecidedAnswer,
  ImportAnswer,
  RowsAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import {
  reasonDecided,
  rowDecided,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useQueryClient } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { useState } from "react";

import { decideRows, importKey, refusalOf, rowsKey } from "./import-api";
import type { Offered, ReviewRow } from "./import-api";
import { useImportChange } from "./use-import-change";

import { runDetached } from "@/lib/detached";

interface Move {
  readonly turn: number;
  readonly from: number;
}

const FIRST_MOVE: Move = { turn: 0, from: 0 };

export function useDecisions({
  view,
  planRevision,
  refresh,
}: {
  view: ImportAnswer;
  planRevision: number;
  refresh: () => Promise<void>;
}) {
  const client = useQueryClient();
  const announce = useStatusAnnouncer();
  const [savedRevision, setSavedRevision] = useState(0);
  const [move, setMove] = useState(FIRST_MOVE);
  const [said, setSaid] = useState<string>();

  const [contested, setContested] = useState<ReadonlyMap<number, ReviewRow>>(
    new Map(),
  );

  const change = useImportChange<DecidedAnswer>({
    onSaved: ({ revision }) => {
      setSavedRevision(revision);
    },
    onOutOfDate: async () => {
      runDetached(refresh());
      await Promise.resolve();
    },
  });

  const goOn = (from: number) => {
    setMove(({ turn }) => ({ turn: turn + 1, from }));
  };

  const takeOut = async (isTaken: (row: ReviewRow) => boolean) => {
    await client.cancelQueries({
      queryKey: importKey(view.id, view.hidden),
    });
    client.setQueriesData<InfiniteData<RowsAnswer>>(
      { queryKey: rowsKey(view.id, view.hidden) },
      (known) =>
        known && {
          ...known,
          pages: known.pages.map((page) => ({
            ...page,
            rows: page.rows.filter((row) => !isTaken(row)),
          })),
        },
    );
  };

  const settle = (row: number) => {
    setContested((known) => {
      const left = new Map(known);
      left.delete(row);

      return left;
    });
  };

  const decideRow = (row: ReviewRow, { choice, label }: Offered) => {
    if (change.isPending) {
      return;
    }

    const seenDecision = row.decision?.id ?? null;
    setSaid(undefined);
    change.mutate({
      same: `row/${planRevision}/${row.row}/${choice}/${seenDecision}`,
      carryOut: async (operationId) => {
        try {
          const saved = await decideRows(view.id, {
            operationId: operationId(0),
            planRevision,
            choice,
            row: row.row,
            seenDecision,
          });

          await takeOut((each) => each.row === row.row);
          settle(row.row);
          goOn(row.row);
          announce(rowDecided(row.row, label));
          runDetached(refresh());

          return saved;
        } catch (error) {
          const present =
            error instanceof Error ? refusalOf(error)?.present : undefined;

          if (present !== undefined) {
            setContested((known) =>
              new Map(known).set(row.row, { ...row, decision: present }),
            );
          }

          throw error;
        }
      },
    });
  };

  const keepTheirs = async ({ row }: ReviewRow) => {
    change.reset();
    await takeOut((each) => each.row === row);
    settle(row);
    goOn(row);
    await refresh();
  };

  const refreshThenGoOn = async () => {
    await refresh();
    goOn(0);
  };

  const decideReason = (reason: string, { choice }: Offered) => {
    if (change.isPending) {
      return;
    }

    setSaid(undefined);
    change.mutate({
      same: `reason/${planRevision}/${reason}/${choice}/${view.revision}`,
      carryOut: async (operationId) => {
        const saved = await decideRows(view.id, {
          operationId: operationId(0),
          planRevision,
          choice,
          reason,
          seenRevision: view.revision,
        });

        await takeOut(
          (each) =>
            each.group === "needs_decision" &&
            each.reason?.code === reason &&
            each.choices?.some((offered) => offered.choice === choice) === true,
        );

        const words = reasonDecided(saved);
        setSaid(words);
        announce(words);
        runDetached(refreshThenGoOn());

        return saved;
      },
    });
  };

  return {
    contested,
    move,
    said,
    busy: change.isPending,
    counted: view.revision >= savedRevision,
    error: refusalOf(change.error)?.present === undefined ? change.error : null,
    decideRow,
    decideReason,
    keepTheirs: (row: ReviewRow) => {
      runDetached(keepTheirs(row));
    },
  };
}

export type Decisions = ReturnType<typeof useDecisions>;
