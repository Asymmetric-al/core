import type {
  DecidedAnswer,
  ImportAnswer,
  RowsAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import {
  reasonDecided,
  rowDecided,
  holderChosen,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useQueryClient } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";

import {
  readRows,
  decideRows,
  importScope,
  refusalOf,
  rowsKey,
} from "./import-api";
import type { Offered, ReviewRow, RowGroup } from "./import-api";
import { useImportChange } from "./use-import-change";

import { runDetached } from "@/lib/detached";

interface Place {
  readonly group: RowGroup;
  readonly row?: number;
  readonly control?: Element;
}

interface Move {
  readonly turn: number;
  readonly from?: Place;
}

interface Contested {
  readonly row: ReviewRow;
  readonly yours: boolean;
  readonly shared?: boolean;
  readonly search: string;
}

interface Last {
  readonly group: RowGroup;
  readonly row?: number;
  readonly said?: string;
}

export interface Question {
  readonly reason: string;
  readonly choice: Offered["choice"];
  readonly planRevision: number;
  readonly seenRevision: number;
}

const FIRST_MOVE: Move = { turn: 0 };

const NONE: ReadonlyMap<number, Contested> = new Map();

export function useDecisions({
  view,
  hold,
  refresh,
  countAgain,
  onDecide,
  onRowAccess,
}: {
  view: ImportAnswer;
  hold: () => void;
  refresh: () => Promise<void>;
  countAgain: () => Promise<void>;
  onDecide: () => void;
  onRowAccess: (current: boolean) => void;
}) {
  const client = useQueryClient();
  const announce = useStatusAnnouncer();
  const [move, setMove] = useState(FIRST_MOVE);
  const [last, setLast] = useState<Last>();
  const shown = useRef<RowGroup>(null);

  const show = useCallback((group: RowGroup) => {
    shown.current = group;

    return () => {
      shown.current = null;
    };
  }, []);

  const planRevision = view.plan?.revision ?? 0;
  const shownNow = `${planRevision}/${view.hidden}`;

  const [collisions, setCollisions] = useState({ at: shownNow, rows: NONE });
  const contested = collisions.at === shownNow ? collisions.rows : NONE;

  const settle = (row: number) => {
    setCollisions(({ at, rows }) => {
      const left = new Map(rows);
      left.delete(row);

      return { at, rows: left };
    });
  };

  const change = useImportChange<DecidedAnswer>({
    onOutOfDate: countAgain,
    importId: view.id,
    onRowAccess,
    onFailed: () => {
      runDetached(countAgain());
    },
    isShown: () => shown.current === last?.group,
    isPartly: ({ others, notPossible }) => others + notPossible > 0,
    onLost: () => {
      setLast(undefined);

      if (last?.row !== undefined) {
        settle(last.row);
      }
    },
  });

  const say = (words: string) => {
    announce("");
    announce(words);
  };

  const goOn = (from: Place) => {
    setMove(({ turn }) => ({ turn: turn + 1, from }));
  };

  const takeOut = async (isTaken: (row: ReviewRow) => boolean) => {
    await client.cancelQueries({ queryKey: importScope(view.id) });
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

  const decideRow = (
    row: ReviewRow,
    { choice, label }: Offered,
    search: string,
    recordId?: string,
  ) => {
    if (change.isPending) {
      return;
    }

    const seenDecision = row.decision?.id ?? null;
    onDecide();
    hold();
    setLast({ group: row.group, row: row.row });
    change.mutate({
      same: `row/${planRevision}/${row.row}/${choice}/${seenDecision}/${recordId ?? ""}`,
      carryOut: async (operationId) => {
        try {
          const saved = await decideRows(view.id, {
            operationId: operationId(0),
            planRevision,
            choice,
            row: row.row,
            seenDecision,
            recordId,
          });

          await takeOut((each) => each.row === row.row);
          settle(row.row);
          goOn({ group: row.group, row: row.row });
          say(rowDecided(row.row, label));
          runDetached(countAgain());

          return saved;
        } catch (error) {
          const present =
            error instanceof Error ? refusalOf(error)?.present : undefined;

          if (present !== undefined && "choice" in present) {
            const { yours, ...decision } = present;

            setCollisions(({ at, rows }) => ({
              at: shownNow,
              rows: new Map(at === shownNow ? rows : NONE).set(row.row, {
                row: { ...row, decision },
                yours,
                search,
              }),
            }));
          }

          throw error;
        }
      },
    });
  };

  const decideHolder = (row: ReviewRow, search: string) => {
    const { sharedAddress: address } = row;

    if (!address?.action || change.isPending) {
      return;
    }

    onDecide();
    hold();
    setLast({ group: row.group, row: row.row });
    change.mutate({
      same: `holder/${planRevision}/${row.row}/${address.seen}`,
      carryOut: async (operationId) => {
        try {
          const saved = await decideRows(view.id, {
            operationId: operationId(0),
            row: row.row,
            planRevision,
            keepsAddress: true,
            seenAddress: address.seen,
          });

          settle(row.row);
          await countAgain();
          goOn({ group: row.group, row: row.row });
          say(holderChosen(row.row));

          return saved;
        } catch (error) {
          if (
            error instanceof Error &&
            refusalOf(error)?.code === "changed_elsewhere"
          ) {
            const group = address.ownGroup;

            const page = await readRows(
              view.id,
              { planRevision, group, search: `#${row.row}` },
              0,
              new AbortController().signal,
            );

            const fresh = page.rows.find((item) => item.row === row.row);

            if (
              fresh?.sharedAddress &&
              !page.hidden &&
              !page.cellsWithheld &&
              fresh.cells !== null
            ) {
              setCollisions(({ at, rows }) => ({
                at: shownNow,
                rows: new Map(at === shownNow ? rows : NONE).set(row.row, {
                  row: { ...fresh, group: row.group },
                  search,
                  yours: fresh.sharedAddress?.yours === true,
                  shared: true,
                }),
              }));
            }
          }

          throw error;
        }
      },
    });
  };

  const keepTheirs = async ({ row, group }: ReviewRow) => {
    change.reset();
    await takeOut((each) => each.row === row);
    settle(row);
    goOn({ group, row });
    await refresh();
  };

  const countThenGoOn = async (control: Element) => {
    await countAgain();
    goOn({ group: "needs_decision", control });
  };

  const decideReason = (question: Question, control: Element) => {
    if (change.isPending) {
      return;
    }

    const { reason, choice, seenRevision } = question;
    onDecide();
    hold();
    setLast({ group: "needs_decision" });
    change.mutate({
      same: `reason/${question.planRevision}/${reason}/${choice}/${seenRevision}`,
      carryOut: async (operationId) => {
        const saved = await decideRows(view.id, {
          ...question,
          operationId: operationId(0),
        });

        await takeOut(
          (each) =>
            each.group === "needs_decision" &&
            each.reason?.code === reason &&
            each.choices?.some((offered) => offered.choice === choice) === true,
        );

        const said = reasonDecided(saved);
        setLast({ group: "needs_decision", said });
        say(said);
        runDetached(countThenGoOn(control));

        return saved;
      },
    });
  };

  return {
    show,
    contested,
    move,
    last,
    planRevision,
    busy: change.isPending,
    error: refusalOf(change.error)?.present === undefined ? change.error : null,
    decideRow,
    decideHolder,
    decideReason,
    keepTheirs: (row: ReviewRow) => {
      runDetached(keepTheirs(row));
    },
    leave: () => {
      if (!change.isPending) {
        setLast(undefined);
        change.reset();
      }
    },
  };
}

export type Decisions = ReturnType<typeof useDecisions>;
