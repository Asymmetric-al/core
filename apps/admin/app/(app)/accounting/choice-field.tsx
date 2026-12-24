"use client";

import {
  Field,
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
}

export function ChoiceField({
  id,
  label,
  placeholder,
  choices,
  value,
  onChange,
  problem,
  autoFocus = false,
}: {
  id: string;
  label: string;
  placeholder?: string;
  choices: readonly Choice[];
  value: string;
  onChange: (value: string) => void;
  problem?: string;
  autoFocus?: boolean;
}) {
  return (
    <div className="min-w-0">
      <Field data-invalid={problem !== undefined}>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Select
          wrapLabels
          value={value || null}
          items={choices}
          onValueChange={(next) => onChange(next ?? "")}
        >
          <SelectTrigger
            id={id}
            autoFocus={autoFocus}
            className="w-full"
            aria-invalid={problem !== undefined}
            aria-describedby={problem ? `${id}-problem` : undefined}
          >
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
          <SelectContent>
            {choices.map((choice) => (
              <SelectItem key={choice.value} value={choice.value}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {problem ? (
          <FieldError id={`${id}-problem`} role={undefined}>
            {problem}
          </FieldError>
        ) : null}
      </Field>
    </div>
  );
}
