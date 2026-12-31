"use client";

import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useField, WatchCondition } from "@payloadcms/ui";
import type { TextFieldClientProps } from "payload";
import type { ComponentProps } from "react";

export function ArticleDateInput({
  id,
  error,
  ...props
}: ComponentProps<typeof Input> & { id: string; error?: string }) {
  return (
    <Field data-invalid={Boolean(error)}>
      <FieldLabel htmlFor={id}>Article date</FieldLabel>
      <Input
        {...props}
        id={id}
        type="date"
        min="0001-01-01"
        max="9999-12-31"
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-note ${id}-error` : `${id}-note`}
      />
      <FieldDescription id={`${id}-note`}>
        You can leave this blank until you publish.
      </FieldDescription>
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </Field>
  );
}

export function ArticleDateField({
  path: fieldPath,
  readOnly,
}: Pick<TextFieldClientProps, "path" | "readOnly">) {
  const { disabled, errorMessage, path, setValue, showError, value } = useField<
    string | null
  >({ potentiallyStalePath: fieldPath });

  return (
    <WatchCondition path={path}>
      <ArticleDateInput
        id={`field-${path}`}
        name={path}
        value={value ?? ""}
        disabled={readOnly || disabled}
        error={showError ? errorMessage : undefined}
        onChange={(event) => setValue(event.target.value || null)}
      />
    </WatchCondition>
  );
}
