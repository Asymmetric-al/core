"use client";

import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";

import { OPENING_FILE_ACCEPT } from "./opening-api";

export function FileField({
  id,
  label = "File",
  description = "A PDF, a photo or a CSV file, 15 MB at most.",
  problem,
  autoFocus = false,
  onChoose,
}: {
  id: string;
  label?: string;
  description?: string;
  problem: string | undefined;
  autoFocus?: boolean;
  onChoose: (file: File | null) => void;
}) {
  return (
    <Field data-invalid={problem !== undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type="file"
        accept={OPENING_FILE_ACCEPT}
        autoFocus={autoFocus}
        aria-invalid={problem !== undefined}
        aria-describedby={[
          `${id}-description`,
          ...(problem ? [`${id}-problem`] : []),
        ].join(" ")}
        onClick={(event) => {
          event.currentTarget.value = "";
        }}
        onChange={(event) => onChoose(event.target.files?.[0] ?? null)}
      />
      <FieldDescription id={`${id}-description`}>
        {description}
      </FieldDescription>
      {problem ? (
        <FieldError id={`${id}-problem`} role={undefined}>
          {problem}
        </FieldError>
      ) : null}
    </Field>
  );
}
