import type {
  ChangedReversalAnswer,
  PreparedReversalAnswer,
  ReversalAnswer,
} from "@asym/api/admin/imports-migration/reversal-answers";
import { COLUMN_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { REVERSAL_WORDS } from "@asym/api/admin/imports-migration/reversal-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import type { ComponentProps, Ref } from "react";

import {
  confirmReversal,
  prepareReversal,
  resumeReversal,
  stopReversal,
} from "./import-api";
import { keepPress, useFailedPress } from "./own-changes";
import { Notice, Problem } from "./parts";
import { isSignedOut, isWithdrawn } from "./polling";
import { standsAs } from "./reversal-standing";
import { changeProblem, useImportChange } from "./use-import-change";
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

export function useReversalPress(
  importId: string,
  { found, shown, left, onAccepted }: FollowedReversal,
  afterRefusal: () => Promise<void>,
) {
  const client = useQueryClient();
  const at = shown && standsAs(shown);
  const [pressedAt, setPressedAt] = useState<string>();
  const failed = useFailedPress(importId);
  const isRefused = isWithdrawn(found.error) && !isSignedOut(found.error);
  const hasMovedOn = at !== undefined && at !== failed?.at;
  const isOver = failed !== undefined && (isRefused || hasMovedOn);

  useEffect(() => {
    if (isOver) {
      keepPress(client, importId, undefined);
    }
  }, [client, importId, isOver]);

  const { mutate, isPending } = useImportChange<undefined>({
    importId,
    onSaved: async () => {
      await found.refetch();
      await client.invalidateQueries({
        queryKey: ["data-tools", "imports-list"],
      });
    },
    onOutOfDate: afterRefusal,
  });

  return {
    error: isPending || failed?.at !== at ? null : (failed?.error ?? null),
    isBusy:
      at !== undefined && (at === left || (isPending && at === pressedAt)),
    send: (press: Press, from: string) => {
      setPressedAt(from);
      keepPress(client, importId, undefined);
      mutate({
        refreshOnRefusal: true,
        same: press.same,
        keep: (error) => {
          keepPress(client, importId, { at: from, error });

          return true;
        },
        carryOut: async (operationId) => {
          await press.send(operationId(0));
          onAccepted(from);
        },
      });
    },
  };
}

function PressProblem({
  ref,
  error,
  isSaidAbove,
}: {
  ref: Ref<HTMLDivElement>;
  error: Error | null;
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

  return isSaidAbove && !isUnknownOutcome(error) ? null : (
    <Problem ref={ref} error={error} otherwise={changeProblem(error)} />
  );
}

export function ReversalPress({
  importId,
  shown,
  pressing: { error, isBusy, send },
  message,
}: {
  importId: string;
  shown: ReversalAnswer;
  pressing: ReturnType<typeof useReversalPress>;
  message: Ref<HTMLDivElement>;
}) {
  const note = useId();
  const press = pressOf(importId, shown);
  const at = standsAs(shown);

  return (
    <>
      <div className="max-w-2xl empty:hidden">
        <PressProblem
          ref={message}
          error={error}
          isSaidAbove={shown.state === "closed" && press === undefined}
        />
      </div>
      {press === undefined ? null : (
        <div className="flex flex-col items-start gap-2">
          <p id={note} className="max-w-2xl text-sm text-muted-foreground">
            {press.note}
          </p>
          <Button
            key={at}
            type="button"
            variant={press.variant}
            size="multiline"
            disabled={isBusy}
            focusableWhenDisabled
            aria-describedby={note}
            onClick={() => {
              send(press, at);
            }}
          >
            {isBusy ? press.busy : press.label}
          </Button>
        </div>
      )}
    </>
  );
}
