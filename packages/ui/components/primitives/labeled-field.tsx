"use client";

import { Field } from "@base-ui/react/field";
import * as React from "react";

import { isEmptyNode } from "../../lib/react-node";
import { cn } from "../../lib/utils";
import { FieldError, FieldLabel } from "../shadcn/field";

/** Accessible relationships for one controlled input without another form state owner. */
export function LabeledField({
  label,
  children,
  error,
  description,
  className,
}: {
  label: React.ReactNode;
  children: React.ReactElement;
  error?: string;
  description?: React.ReactNode;
  className?: string;
}) {
  const id = React.useId();
  const controlId = `${id}-control`;
  const errorId = `${id}-error`;
  const descriptionId = `${id}-description`;
  let describedBy: string | undefined;
  let message: React.ReactNode = null;

  if (error) {
    describedBy = errorId;
    message = (
      <Field.Error id={errorId} match render={<FieldError />}>
        {error}
      </Field.Error>
    );
  } else if (!isEmptyNode(description)) {
    describedBy = descriptionId;
    // A block, not a paragraph: descriptions may hold their own
    // paragraphs or a counter row.
    message = (
      <Field.Description
        id={descriptionId}
        render={
          <div
            data-slot="field-description"
            className="text-sm leading-normal text-muted-foreground"
          />
        }
      >
        {description}
      </Field.Description>
    );
  }

  return (
    <Field.Root
      invalid={Boolean(error)}
      className={cn("flex flex-col gap-1.5", className)}
    >
      <Field.Label htmlFor={controlId} render={<FieldLabel />}>
        {label}
      </Field.Label>
      <Field.Control
        id={controlId}
        render={children}
        aria-invalid={Boolean(error)}
        aria-errormessage={error ? errorId : undefined}
        aria-describedby={describedBy}
      />
      <div className="min-h-4">{message}</div>
    </Field.Root>
  );
}
