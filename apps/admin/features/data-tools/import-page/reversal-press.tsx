import type {
  ChangedReversalAnswer,
  PreparedReversalAnswer,
  ReversalAnswer,
} from "@asym/api/admin/imports-migration/reversal-answers";
import { REVERSAL_WORDS } from "@asym/api/admin/imports-migration/reversal-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { ComponentProps, Ref } from "react";

import {
  confirmReversal,
  prepareReversal,
  resumeReversal,
  stopReversal,
} from "./import-api";
import { Problem } from "./parts";
import { preparationOf } from "./reversal-standing";
import { changeProblem, useImportChange } from "./use-import-change";
import type { FollowedReversal } from "./use-reversal";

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

const standsAs = (shown: ReversalAnswer): string =>
  `${shown.state}/${preparationOf(shown) ?? ""}`;

export function useReversalPress(
  importId: string,
  { found, shown, isBehind, onAccepted }: FollowedReversal,
  afterRefusal: () => Promise<void>,
) {
  const client = useQueryClient();
  const at = shown && standsAs(shown);
  const [pressedAt, setPressedAt] = useState<string>();

  if (pressedAt !== undefined && pressedAt !== at) {
    setPressedAt(undefined);
  }

  const { mutate, isPending, error } = useImportChange<undefined>({
    importId,
    onSaved: async () => {
      onAccepted();
      await found.refetch();
      await client.invalidateQueries({
        queryKey: ["data-tools", "imports-list"],
      });
    },
    onOutOfDate: afterRefusal,
  });

  return {
    error: pressedAt === undefined ? null : error,
    isBusy: isPending || isBehind,
    send: (press: Press) => {
      setPressedAt(at);
      mutate({
        refreshOnRefusal: true,
        same: press.same,
        carryOut: async (operationId) => {
          await press.send(operationId(0));
        },
      });
    },
  };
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
  const saysWhy = shown.state === "closed" && press === undefined;

  return (
    <>
      {saysWhy ? null : (
        <div className="max-w-2xl empty:hidden">
          <Problem
            ref={message}
            error={error}
            otherwise={changeProblem(error)}
          />
        </div>
      )}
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
              send(press);
            }}
          >
            {isBusy ? press.busy : press.label}
          </Button>
        </div>
      )}
    </>
  );
}
