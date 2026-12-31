"use client";

import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";

export interface Choice {
  value: string;
  label: string;
  note?: string;
}

export function ChoiceField({
  id,
  label,
  placeholder,
  choices,
  value,
  onChange,
  problem,
  description,
  autoFocus = false,
  required = false,
}: {
  id: string;
  label: string;
  placeholder?: string;
  choices: readonly Choice[];
  value: string;
  onChange: (value: string) => void;
  problem?: string;
  description?: string;
  autoFocus?: boolean;
  required?: boolean;
}) {
  const describedBy = [
    description ? `${id}-description` : null,
    problem ? `${id}-problem` : null,
  ]
    .filter((part) => part !== null)
    .join(" ");

  return (
    <div className="min-w-0">
      <Field data-invalid={problem !== undefined}>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Select
          wrapLabels
          required={required}
          value={value || null}
          items={choices}
          onValueChange={(next) => onChange(next ?? "")}
        >
          <SelectTrigger
            id={id}
            autoFocus={autoFocus}
            className="w-full"
            aria-invalid={problem !== undefined}
            aria-describedby={describedBy || undefined}
          >
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
          <SelectContent>
            {choices.map((choice) => (
              <SelectItem key={choice.value} value={choice.value}>
                {choice.note
                  ? `${choice.label} (${choice.note})`
                  : choice.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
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
    </div>
  );
}
