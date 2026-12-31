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
  problemAt,
  description,
  multiline = false,
  autoFocus = false,
  required = false,
  ...input
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  problem: string | undefined;
  problemAt?: string | undefined;
  description?: string;
  multiline?: boolean;
  autoFocus?: boolean;
  required?: boolean;
} & Pick<ComponentProps<typeof Input>, "inputMode" | "type">) {
  const describedBy = [
    description ? `${id}-description` : null,
    problem ? `${id}-problem` : null,
    problemAt ? `${problemAt}-problem` : null,
  ]
    .filter((part) => part !== null)
    .join(" ");

  const wrong = problem !== undefined || problemAt !== undefined;

  const shared = {
    id,
    value,
    autoFocus,
    required,
    "aria-invalid": wrong,
    "aria-describedby": describedBy || undefined,
  };

  return (
    <Field data-invalid={wrong}>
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
      {problem ? (
        <FieldError id={`${id}-problem`} role={undefined}>
          {problem}
        </FieldError>
      ) : null}
    </Field>
  );
}
