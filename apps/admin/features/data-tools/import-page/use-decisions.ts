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
import { useCallback, useEffectEvent, useLayoutEffect, useState } from "react";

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
  readonly error: unknown;
}

interface Last {
  readonly group: RowGroup;
  readonly row?: number;
  readonly reason?: string;
  readonly shared?: boolean;
  readonly said?: string;
}

interface Shown {
  readonly group: RowGroup;
  readonly reasons: string | undefined;
  readonly rows: string | undefined;
}

export interface Question {
  readonly reason: string;
  readonly choice: Offered["choice"];
  readonly planRevision: number;
  readonly seenRevision: number;
}

const FIRST_MOVE: Move = { turn: 0 };

const NONE: ReadonlyMap<number, Contested> = new Map();

const isAmong = (
  listed: string | undefined,
  one: number | string | undefined,
): boolean =>
  one === undefined ||
  listed === undefined ||
  listed.split(",").includes(`${one}`);

function useContested(shownNow: string) {
  const [held, setHeld] = useState({ at: shownNow, rows: NONE });
  const isCurrent = held.at === shownNow;

  return {
    isCurrent,
    all: [...held.rows.values()],
    shown: isCurrent ? held.rows : NONE,
    add: (found: Contested) => {
      setHeld(({ at, rows }) => ({
        at: shownNow,
        rows: new Map(at === shownNow ? rows : NONE).set(found.row.row, found),
      }));
    },
    settle: (...settled: readonly number[]) => {
      setHeld(({ at, rows }) => ({
        at,
        rows: new Map([...rows].filter(([row]) => !settled.includes(row))),
      }));
    },
    clear: () => {
      setHeld({ at: shownNow, rows: NONE });
    },
  };
}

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
  const [shown, setShown] = useState<Shown>();

  const show = useCallback((next: Shown) => {
    setShown(next);

    return () => {
      setShown(undefined);
    };
  }, []);

  const isInSight = ({
    group,
    reason,
    row,
  }: Pick<Last, "group" | "reason" | "row">): boolean =>
    shown?.group === group &&
    isAmong(shown.reasons, reason) &&
    isAmong(shown.rows, row);

  const planRevision = view.plan?.revision ?? 0;
  const contested = useContested(`${planRevision}/${view.hidden}`);
  const { settle } = contested;

  const forgetSaid = () => {
    setLast((known) => (known?.said === undefined ? known : undefined));
  };

  const change = useImportChange<DecidedAnswer>({
    onOutOfDate: countAgain,
    importId: view.id,
    onRowAccess,
    onFailed: () => {
      runDetached(countAgain());
    },
    movesUp: true,
    hasUnsaved: () => standing.length > 0,
    isShown: () => last !== undefined && isInSight({ group: last.group }),
    isPartly: ({ others, notPossible }) => others + notPossible > 0,
    onLetGo: () => {
      forgetSaid();
      contested.clear();
    },
  });

  const standing: readonly Contested[] = contested.all.filter(
    ({ row }) => !(change.isPending && last?.row === row.row),
  );

  const isContested =
    last?.row !== undefined &&
    contested.shown.get(last.row)?.error === change.error;

  const problem = isContested ? null : change.error;

  const gone = standing.flatMap(({ row: { group, row } }) =>
    contested.isCurrent && isInSight({ group, row }) ? [] : [row],
  );

  const isLastGone =
    change.error !== null &&
    last !== undefined &&
    (!isInSight(last) || gone.some((row) => row === last.row));

  const onGone = useEffectEvent(() => {
    change.lose();
    settle(...gone);

    if (isLastGone) {
      change.reset();
    }
  });

  const goneRows = gone.join(",");

  useLayoutEffect(() => {
    if (isLastGone || goneRows !== "") {
      onGone();
    }
  }, [goneRows, isLastGone]);

  const begin = (next: Last) => {
    const isSame =
      last?.row === next.row &&
      last?.reason === next.reason &&
      last?.shared === next.shared;

    const other = standing.find(
      ({ row, shared }) => row.row === next.row && shared !== next.shared,
    );

    if (other !== undefined || (problem !== null && !isSame)) {
      change.lose();
    }

    if (other !== undefined) {
      settle(other.row.row);
    }

    onDecide();
    hold();
    setLast(next);
  };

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
    begin({ group: row.group, row: row.row });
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

            contested.add({ row: { ...row, decision }, yours, search, error });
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

    begin({ group: row.group, row: row.row, shared: true });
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
              contested.add({
                row: { ...fresh, group: row.group },
                search,
                yours: fresh.sharedAddress.yours,
                shared: true,
                error,
              });
            }
          }

          throw error;
        }
      },
    });
  };

  const keepTheirs = async ({ row, group }: ReviewRow) => {
    if (last?.row === row) {
      change.reset();
    }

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
    begin({ group: "needs_decision", reason });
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
    contested: contested.shown,
    move,
    last,
    planRevision,
    busy: change.isPending,
    error: problem,
    decideRow,
    decideHolder,
    decideReason,
    keepTheirs: (row: ReviewRow) => {
      runDetached(keepTheirs(row));
    },
    leave: forgetSaid,
  };
}

export type Decisions = ReturnType<typeof useDecisions>;
