import type {
  ChangedReversalAnswer,
  PreparedReversalAnswer,
  ReversalAnswer,
} from "@asym/api/admin/imports-migration/reversal-answers";
import { REVERSAL_WORDS } from "@asym/api/admin/imports-migration/reversal-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useQueryClient } from "@tanstack/react-query";
import { useId } from "react";
import type { ComponentProps, Ref } from "react";

import {
  confirmReversal,
  prepareReversal,
  resumeReversal,
  stopReversal,
} from "./import-api";
import { Problem } from "./parts";
import { changeProblem, useImportChange } from "./use-import-change";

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

export function ReversalPress({
  importId,
  shown,
  reread,
  afterRefusal,
  message,
}: {
  importId: string;
  shown: ReversalAnswer;
  reread: () => Promise<object>;
  afterRefusal: () => Promise<void>;
  message: Ref<HTMLDivElement>;
}) {
  const client = useQueryClient();
  const note = useId();

  const { mutate, isPending, error } = useImportChange<undefined>({
    importId,
    onSaved: async () => {
      await reread();
      await client.invalidateQueries({
        queryKey: ["data-tools", "imports-list"],
      });
    },
    onOutOfDate: afterRefusal,
  });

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
            type="button"
            variant={press.variant}
            size="multiline"
            disabled={isPending}
            focusableWhenDisabled
            aria-describedby={note}
            onClick={() => {
              mutate({
                refreshOnRefusal: true,
                same: press.same,
                carryOut: async (operationId) => {
                  await press.send(operationId(0));
                },
              });
            }}
          >
            {isPending ? press.busy : press.label}
          </Button>
        </div>
      )}
    </>
  );
}
