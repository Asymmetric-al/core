import {
  CORRECTION_WORDS,
  PAGE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { FieldLabel } from "@asym/ui/components/shadcn/field";
import { RadioGroupItem } from "@asym/ui/components/shadcn/radio-group";
import { cn } from "@asym/ui/lib/utils";
import type { ReactNode, Ref } from "react";

import { isOutOfDate, refusalOf } from "./import-api";

import { runDetached } from "@/lib/detached";

export function Notice({
  ref,
  id,
  title,
  nextStep,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  id?: string;
  title: string;
  nextStep: string | undefined;
  children?: ReactNode;
}) {
  return (
    <Alert
      ref={ref}
      id={id}
      tabIndex={ref === undefined ? undefined : -1}
      variant="warning"
    >
      <AlertDescription>
        <p className="font-medium text-foreground">{title}</p>
        {nextStep === undefined ? null : <p>{nextStep}</p>}
        {children}
      </AlertDescription>
    </Alert>
  );
}

export function Problem({
  ref,
  error,
  otherwise,
  nextStep,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  error: Error | null;
  otherwise: string;
  nextStep?: string;
  children?: ReactNode;
}) {
  if (error === null) {
    return null;
  }

  const refused = refusalOf(error);

  return (
    <Notice
      ref={ref}
      title={refused?.error ?? otherwise}
      nextStep={nextStep ?? refused?.nextStep}
    >
      {children}
    </Notice>
  );
}

export const latestShown = (
  error: Error | null,
  isRefreshed: boolean,
): string | undefined =>
  isRefreshed && isOutOfDate(error) ? PAGE_WORDS.showsLatest : undefined;

export function TryAgain({
  query,
}: {
  query: { refetch: () => Promise<object> | Promise<void> };
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="mt-2"
      onClick={() => {
        runDetached(query.refetch());
      }}
    >
      {PAGE_WORDS.tryAgain}
    </Button>
  );
}

export function Choice({
  id,
  value,
  hint,
  shortHint = false,
  children,
}: {
  id: string;
  value: string;
  hint?: string;
  shortHint?: boolean;
  children: string;
}) {
  return (
    <div className="flex min-w-0 items-start gap-3">
      <RadioGroupItem
        id={id}
        value={value}
        className="mt-0.5"
        aria-describedby={hint === undefined ? undefined : `${id}-hint`}
      />
      <div className="flex min-w-0 flex-col gap-1">
        <FieldLabel htmlFor={id}>
          <span className="wrap-anywhere">{children}</span>
        </FieldLabel>
        {hint === undefined ? null : (
          <p
            id={`${id}-hint`}
            className={cn(
              "text-sm text-muted-foreground wrap-anywhere",
              shortHint && "line-clamp-2",
            )}
          >
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}

export function SubmitButton({
  busy,
  waits = false,
  busyText,
  describedBy,
  variant,
  children,
}: {
  busy: boolean;
  waits?: boolean;
  busyText?: string;
  describedBy?: string;
  variant?: "warning";
  children: string;
}) {
  return (
    <Button
      type="submit"
      variant={variant}
      size="multiline"
      className="self-start"
      aria-disabled={busy || waits ? true : undefined}
      aria-describedby={describedBy}
    >
      {busy ? (busyText ?? children) : children}
    </Button>
  );
}

export function ResetEdits({
  checked,
  noteId,
  onChange,
}: {
  checked: boolean;
  noteId?: string | undefined;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      {noteId === undefined ? null : (
        <p id={noteId} className="text-sm font-medium">
          {CORRECTION_WORDS.tickToSave}
        </p>
      )}
      <FieldLabel>
        <Checkbox
          checked={checked}
          aria-describedby={noteId}
          onCheckedChange={onChange}
        />
        {CORRECTION_WORDS.startFromFile}
      </FieldLabel>
    </div>
  );
}
