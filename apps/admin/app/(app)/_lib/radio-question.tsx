"use client";

import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import type { ReactNode } from "react";

export function RadioQuestion({
  id,
  question,
  description,
  options,
  value,
  onChange,
  problem,
}: {
  id: string;
  question: string;
  description?: string;
  options: readonly { value: string; title: ReactNode }[];
  value: string | undefined;
  onChange: (value: string) => void;
  problem: string | undefined;
}) {
  const describedBy = [
    description ? `${id}-description` : null,
    problem ? `${id}-problem` : null,
  ]
    .filter((part) => part !== null)
    .join(" ");

  return (
    <FieldSet data-invalid={problem !== undefined}>
      <FieldLegend id={`${id}-legend`} variant="label">
        {question}
      </FieldLegend>
      {description ? (
        <FieldDescription id={`${id}-description`}>
          {description}
        </FieldDescription>
      ) : null}
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        aria-describedby={describedBy || undefined}
        aria-invalid={problem !== undefined}
        value={value ?? null}
        onValueChange={(given) => {
          const option = options.find(({ value: known }) => known === given);

          if (option) {
            onChange(option.value);
          }
        }}
      >
        {options.map((option, index) => {
          const optionId = index === 0 ? id : `${id}-${option.value}`;

          return (
            <Field key={option.value} orientation="horizontal">
              <RadioGroupItem id={optionId} value={option.value} />
              <FieldLabel htmlFor={optionId}>{option.title}</FieldLabel>
            </Field>
          );
        })}
      </RadioGroup>
      {problem ? (
        <FieldError id={`${id}-problem`} role={undefined}>
          {problem}
        </FieldError>
      ) : null}
    </FieldSet>
  );
}
