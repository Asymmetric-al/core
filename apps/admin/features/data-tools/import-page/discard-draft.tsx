import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { DISCARD_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { LIST_WORDS } from "@asym/api/admin/imports-migration/import-list-words";
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import type { RefObject } from "react";

import { DiscardDate } from "../components/discard-date";
import { discardImport } from "./import-api";
import { ImportHistory } from "./import-history";
import { StatusBadge } from "./status-badge";
import type { StepProps } from "./step-props";

export function DiscardDraft({ view, busy, change }: StepProps) {
  const { id: importId, revision: expectedRevision } = view;

  return (
    <div className="border-t pt-4">
      <AlertDialog>
        <AlertDialogTrigger
          disabled={busy}
          render={
            <Button variant="outline" size="multiline">
              {DISCARD_WORDS.discard}
            </Button>
          }
        />
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{DISCARD_WORDS.ask}</AlertDialogTitle>
            <AlertDialogDescription>
              {DISCARD_WORDS.consequences}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="multiline">
              {DISCARD_WORDS.keep}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              size="multiline"
              disabled={busy}
              onClick={() => {
                change({
                  same: `discard/${expectedRevision}`,
                  carryOut: async (operationId) =>
                    await discardImport({
                      importId,
                      expectedRevision,
                      operationId: operationId(0),
                    }),
                });
              }}
            >
              {DISCARD_WORDS.discard}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function DiscardedDraft({
  view,
  heading,
}: {
  view: ImportAnswer;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const { discard } = view;

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold">
            {DISCARD_WORDS.closed}
          </h2>
          <StatusBadge status={view.status} />
        </div>
        <DiscardDate notice={discard} />
        <p className="text-sm">
          {discard?.state === "expired"
            ? DISCARD_WORDS.expired
            : DISCARD_WORDS.manual}
        </p>
        <dl className="grid grid-cols-3 gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{LIST_WORDS.kind}</dt>
          <dd className="col-span-2">{view.kind}</dd>
          <dt className="text-muted-foreground">{LIST_WORDS.startedBy}</dt>
          <dd className="col-span-2 wrap-anywhere">
            <bdi>{view.startedBy}</bdi>
          </dd>
          <dt className="text-muted-foreground">{LIST_WORDS.rows}</dt>
          <dd className="col-span-2">
            {discard?.rows?.toLocaleString("en-US") ?? LIST_WORDS.neverCounted}
          </dd>
        </dl>
      </div>
      <ImportHistory entries={view.history} />
    </div>
  );
}
