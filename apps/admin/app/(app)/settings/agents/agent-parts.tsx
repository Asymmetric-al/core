"use client";

import type { Agent } from "@asym/api/admin/agents/answers";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { RefusedWriteError } from "@/features/mission-control/route-answer";

import { rightWords, whyNotUsable } from "./agent-text";

export function Problem({
  title,
  message,
  action,
  onAction,
}: {
  title: string;
  message: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <Alert variant="destructive" role="alert">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{message}</p>
        {action && onAction ? (
          <div className="pt-2">
            <Button type="button" variant="outline" onClick={onAction}>
              {action}
            </Button>
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

const passwordFirst = z.object({ code: z.literal("FRESH_PROOF_REQUIRED") });

export function NotDone({
  title,
  error,
  again,
}: {
  title: string;
  error: Error;
  again: string;
}) {
  if (
    error instanceof RefusedWriteError &&
    passwordFirst.safeParse(error.payload).success
  ) {
    return (
      <Alert role="alert">
        <AlertTitle>Core needs your password first</AlertTitle>
        <AlertDescription>
          When you have confirmed it, choose “{again}” again.
        </AlertDescription>
      </Alert>
    );
  }

  return <Problem title={title} message={error.message} />;
}

export function RightsOf({ agent }: { agent: Agent }) {
  if (agent.rights.length === 0) {
    return <p>No rights. It can’t do anything.</p>;
  }

  return (
    <ul className="flex flex-col gap-1">
      {agent.rights.map((right) => {
        const problem = whyNotUsable(agent, right);

        return (
          <li key={right.capability}>
            {rightWords(right.capability).label}
            {problem === null ? null : (
              <span className="font-medium text-foreground">
                {" "}
                (not usable now: {problem})
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export interface Ending {
  readonly title: string;
  readonly description: ReactNode;
  readonly action: string;
  readonly pending: string;
  readonly run: () => Promise<string>;
}

export function ConfirmEnding({
  ending,
  onClose,
  onSettled,
  finalFocus,
}: {
  ending: Ending | null;
  onClose: () => void;
  onSettled: () => Promise<void>;
  finalFocus: () => HTMLElement | boolean;
}) {
  const end = useMutation({
    mutationFn: async ({ run }: Ending) => await run(),
    onSettled: async (done, error) => {
      await onSettled();

      if (!error) {
        toast.success(done);
        onClose();
      }
    },
  });

  return (
    <AlertDialog
      open={ending !== null}
      onOpenChange={(open) => {
        if (!open && !end.isPending) {
          end.reset();
          onClose();
        }
      }}
    >
      {ending ? (
        <AlertDialogContent finalFocus={finalFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>{ending.title}</AlertDialogTitle>
            <AlertDialogDescription render={<div />}>
              {ending.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {end.isError ? (
            <Problem title="This didn’t work" message={end.error.message} />
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={end.isPending}>
              Cancel
            </AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={end.isPending}
              onClick={() => end.mutate(ending)}
            >
              {end.isPending ? ending.pending : ending.action}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      ) : null}
    </AlertDialog>
  );
}
