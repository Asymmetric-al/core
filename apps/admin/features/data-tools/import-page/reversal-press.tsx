import type {
  ChangedReversalAnswer,
  PreparedReversalAnswer,
  ReversalAnswer,
} from "@asym/api/admin/imports-migration/reversal-answers";
import {
  COLUMN_WORDS,
  PAGE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { REVERSAL_WORDS } from "@asym/api/admin/imports-migration/reversal-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId } from "react";
import type { ComponentProps, Ref } from "react";

import {
  confirmReversal,
  prepareReversal,
  refusalOf,
  resumeReversal,
  stopReversal,
} from "./import-api";
import { changePress, startPress } from "./own-changes";
import type { OwnPress } from "./own-changes";
import { Notice, Problem } from "./parts";
import { isSignedOut, isWithdrawn } from "./polling";
import { isAtWork, runOf, standsAs } from "./reversal-standing";
import { changeProblem, useImportChange } from "./use-import-change";
import { readReversalAgain } from "./use-reversal";
import type { FollowedReversal } from "./use-reversal";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

type PressAnswer = ChangedReversalAnswer | PreparedReversalAnswer;

interface Press {
  readonly same: string;
  readonly label: string;
  readonly busy: string;
  readonly note: string | undefined;
  readonly variant: ComponentProps<typeof Button>["variant"];
  readonly send: (operationId: string) => Promise<PressAnswer>;
}

function pressOf(
  importId: string,
  {
    offers,
    confirm,
    reversalId,
    version,
    stopVersion,
    revision,
  }: ReversalAnswer,
): Press | undefined {
  const same = `reversal/${revision}/${reversalId}/${version}`;

  if (offers.prepare) {
    return {
      same: `${same}/prepare`,
      label: REVERSAL_WORDS.prepare,
      busy: REVERSAL_WORDS.preparing,
      note: REVERSAL_WORDS.about,
      variant: "outline",
      send: async (operationId) =>
        await prepareReversal({
          importId,
          operationId,
          expectedRevision: revision,
        }),
    };
  }

  if (reversalId === null || version === null) {
    return undefined;
  }

  const edit = { importId, reversalId, expectedImportRevision: revision };

  if (offers.confirm && confirm !== null) {
    return {
      same: `${same}/confirm`,
      label: confirm.label,
      busy: REVERSAL_WORDS.starting,
      note: `${REVERSAL_WORDS.closesImport} ${REVERSAL_WORDS.checksAgain}`,
      variant: "default",
      send: async (operationId) =>
        await confirmReversal(
          { ...edit, operationId, expectedVersion: version },
          confirm.counts,
        ),
    };
  }

  if (offers.stop && stopVersion !== null) {
    return {
      same: `reversal/${reversalId}/${stopVersion}/stop`,
      label: REVERSAL_WORDS.stop,
      busy: REVERSAL_WORDS.stopping,
      note: REVERSAL_WORDS.staysReversed,
      variant: "outline",
      send: async (operationId) =>
        await stopReversal({
          ...edit,
          operationId,
          expectedVersion: stopVersion,
        }),
    };
  }

  return offers.resume
    ? {
        same: `${same}/resume`,
        label: REVERSAL_WORDS.resume,
        busy: REVERSAL_WORDS.resuming,
        note: REVERSAL_WORDS.checksAgain,
        variant: "outline",
        send: async (operationId) =>
          await resumeReversal({
            ...edit,
            operationId,
            expectedVersion: version,
          }),
      }
    : undefined;
}

const OBSTACLES: ReadonlySet<string | undefined> = new Set([
  "access_refused",
  "import_reversal_off",
  "reversal_still_writing",
]);

const belongsTo = (
  { at, run, toldAt }: OwnPress,
  shown: ReversalAnswer,
): boolean => {
  const isSameRun = run !== null && run === runOf(shown);

  return (
    (toldAt ?? at) === standsAs(shown) || (toldAt === undefined && isSameRun)
  );
};

export function useReversalPress(
  importId: string,
  { found, shown, last }: FollowedReversal,
  afterRefusal: () => Promise<void>,
) {
  const client = useQueryClient();
  const press = shown && pressOf(importId, shown);
  const at = shown && standsAs(shown);
  const id = last?.id;
  const failure = last?.outcome instanceof Error ? last.outcome : null;
  const isHere = last && shown ? belongsTo(last, shown) : false;
  const hasButton = press !== undefined;
  const isBack = last?.hasLostButton === true && hasButton;
  const isGone = shown !== undefined && !hasButton;
  const isPastAndGone = last?.isPast === true && isGone;
  const isSettled = isPastAndGone || (isBack && !isUnknownOutcome(failure));
  const isTold = isHere && !isSettled && failure !== null;
  const told = isTold ? failure : null;
  const isReadAgain = last?.isPast === true || found.error === null;

  const isPast =
    hasButton && isReadAgain && OBSTACLES.has(refusalOf(told)?.code);

  const isOver =
    isSettled ||
    (shown !== undefined && !isHere) ||
    (isWithdrawn(found.error) && !isSignedOut(found.error));

  useEffect(() => {
    if (id === undefined) {
      return;
    }

    if (isOver) {
      changePress(client, importId, id, undefined);
    } else if (isTold) {
      changePress(client, importId, id, {
        toldAt: at,
        ...(!hasButton && { hasLostButton: true }),
        ...(isPast && { isPast }),
      });
    }
  }, [at, client, hasButton, id, importId, isOver, isPast, isTold]);

  const { mutate } = useImportChange<undefined>({
    importId,
    onSaved: async () => {
      await readReversalAgain(client, importId);
      await client.invalidateQueries({
        queryKey: ["data-tools", "imports-list"],
      });
    },
    onOutOfDate: afterRefusal,
  });

  return {
    press,
    error: told,
    isPast,
    isBusy: last !== undefined && last.at === at && failure === null,
    send: ({ same, send }: Press, from: ReversalAnswer) => {
      const sent = startPress(client, importId, {
        at: standsAs(from),
        run: runOf(from),
      });

      mutate({
        refreshOnRefusal: true,
        losesNothing: true,
        same,
        carryOut: async (operationId) => {
          await send(operationId(0));
          changePress(client, importId, sent, { outcome: "accepted" });
        },
        onEnded: (error) => {
          if (error !== null) {
            changePress(client, importId, sent, { outcome: error });
          }
        },
      });
    },
  };
}

function PressProblem({
  ref,
  error,
  isPast,
  isSaidAbove,
}: {
  ref: Ref<HTMLDivElement>;
  error: Error | null;
  isPast: boolean;
  isSaidAbove: boolean;
}) {
  if (isSignedOut(error)) {
    return (
      <Notice
        ref={ref}
        title={COLUMN_WORDS.signedOutBefore}
        nextStep={undefined}
      />
    );
  }

  if (isPast) {
    return (
      <Notice
        ref={ref}
        title={PAGE_WORDS.notDone}
        nextStep={REVERSAL_WORDS.pressAgain}
      />
    );
  }

  return isSaidAbove && !isUnknownOutcome(error) ? null : (
    <Problem ref={ref} error={error} otherwise={changeProblem(error)} />
  );
}

const saysWhy = (shown: ReversalAnswer) =>
  shown.problem !== null || (shown.waiting !== null && !isAtWork(shown));

export function ReversalPress({
  shown,
  pressing: { press, error, isPast, isBusy, send },
  message,
}: {
  shown: ReversalAnswer;
  pressing: ReturnType<typeof useReversalPress>;
  message: Ref<HTMLDivElement>;
}) {
  const note = useId();

  return (
    <>
      <div className="max-w-2xl empty:hidden">
        <PressProblem
          ref={message}
          error={error}
          isPast={isPast}
          isSaidAbove={press === undefined && saysWhy(shown)}
        />
      </div>
      {press === undefined ? null : (
        <div className="flex flex-col items-start gap-2">
          <p id={note} className="max-w-2xl text-sm text-muted-foreground">
            {press.note}
          </p>
          <Button
            key={standsAs(shown)}
            type="button"
            variant={press.variant}
            size="multiline"
            disabled={isBusy}
            focusableWhenDisabled
            aria-describedby={note}
            onClick={() => {
              send(press, shown);
            }}
          >
            {isBusy ? press.busy : press.label}
          </Button>
        </div>
      )}
    </>
  );
}
