"use client";

import {
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import { useRef, useState } from "react";
import type { ReactNode, RefObject, SubmitEvent } from "react";

import { ProblemSummary } from "../problem-summary";

import type { Problem } from "../problem-summary";

export function useChecked(problems: readonly Problem<string>[]) {
  const [checked, setChecked] = useState(false);
  const summary = useRef<HTMLDivElement>(null);
  const fields = useRef(new Map<string, HTMLElement>());
  const shown = checked ? problems : [];

  return {
    shown,
    summary,
    problemOf: (name: string) =>
      shown.find(({ field }) => field === name)?.text,
    fieldRef: (name: string) => (element: HTMLElement | null) => {
      if (element) {
        fields.current.set(name, element);
      } else {
        fields.current.delete(name);
      }
    },
    focusField: (name: string) => fields.current.get(name)?.focus(),
    check: () => {
      if (problems.length === 0) {
        return true;
      }

      setChecked(true);
      requestAnimationFrame(() => summary.current?.focus());

      return false;
    },
  };
}

export function RecordForm({
  title,
  description,
  problems,
  summary,
  onChoose,
  failure,
  isPending,
  submitLabel,
  onSubmit,
  children,
}: {
  title: string;
  description: string;
  problems?: readonly Problem<string>[];
  summary?: RefObject<HTMLDivElement | null>;
  onChoose?: (field: string) => void;
  failure: Error | null;
  isPending: boolean;
  submitLabel: string;
  onSubmit: () => void;
  children?: ReactNode;
}) {
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!isPending) {
      onSubmit();
    }
  };

  return (
    <form noValidate onSubmit={submit} className="grid gap-4">
      <AlertDialogHeader>
        <AlertDialogTitle>
          <span className="wrap-anywhere">{title}</span>
        </AlertDialogTitle>
        <AlertDialogDescription>
          <span className="wrap-anywhere">{description}</span>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <ProblemSummary
        {...(summary ? { ref: summary } : null)}
        {...(problems ? { problems } : null)}
        failure={failure}
        {...(onChoose ? { onChoose } : null)}
      />
      {children}
      <AlertDialogFooter>
        <AlertDialogCancel type="button" disabled={isPending}>
          Cancel
        </AlertDialogCancel>
        <Button
          type="submit"
          aria-disabled={isPending}
          data-disabled={isPending ? "" : undefined}
        >
          {isPending ? "Saving…" : submitLabel}
        </Button>
      </AlertDialogFooter>
    </form>
  );
}
