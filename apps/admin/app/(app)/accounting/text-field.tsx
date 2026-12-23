"use client";

import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import type { ComponentProps } from "react";

export function TextField({
  id,
  label,
  value,
  onChange,
  problem,
  description,
  multiline = false,
  className,
  autoFocus = false,
  ...input
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  problem: string | undefined;
  description?: string;
  multiline?: boolean;
  className?: string;
  autoFocus?: boolean;
} & Pick<ComponentProps<typeof Input>, "inputMode" | "type">) {
  const describedBy = [
    description ? `${id}-description` : null,
    problem ? `${id}-problem` : null,
  ]
    .filter((part) => part !== null)
    .join(" ");

  const shared = {
    id,
    value,
    autoFocus,
    "aria-invalid": problem !== undefined,
    "aria-describedby": describedBy || undefined,
  };

  return (
    <Field data-invalid={problem !== undefined} className={className}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {multiline ? (
        <Textarea
          {...shared}
          rows={3}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          {...shared}
          {...input}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {description ? (
        <FieldDescription id={`${id}-description`}>
          {description}
        </FieldDescription>
      ) : null}
      {problem ? <FieldError id={`${id}-problem`}>{problem}</FieldError> : null}
    </Field>
  );
}
