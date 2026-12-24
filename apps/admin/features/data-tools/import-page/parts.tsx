import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { FieldLabel } from "@asym/ui/components/shadcn/field";
import { RadioGroupItem } from "@asym/ui/components/shadcn/radio-group";
import { cn } from "@asym/ui/lib/utils";
import type { ReactNode } from "react";

import { refusalOf } from "./import-api";

export function Problem({
  error,
  otherwise,
  children,
}: {
  error: Error | null;
  otherwise: string;
  children?: ReactNode;
}) {
  if (error === null) {
    return null;
  }

  const refused = refusalOf(error);

  return (
    <Alert variant="warning">
      <AlertTitle className="line-clamp-none">
        {refused?.error ?? otherwise}
      </AlertTitle>
      <AlertDescription>
        {refused === undefined ? null : <p>{refused.nextStep}</p>}
        {children}
      </AlertDescription>
    </Alert>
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
        <FieldLabel htmlFor={id} className="wrap-anywhere">
          {children}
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
  busyText,
  children,
}: {
  busy: boolean;
  busyText?: string;
  children: string;
}) {
  return (
    <Button
      type="submit"
      className="self-start"
      aria-disabled={busy ? true : undefined}
    >
      {busy ? (busyText ?? children) : children}
    </Button>
  );
}
