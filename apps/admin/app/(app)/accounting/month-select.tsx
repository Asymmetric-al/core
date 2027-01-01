"use client";

import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useId } from "react";

export function MonthSelect({
  label = "Month",
  items,
  chosen,
  disabled,
  onChoose,
}: {
  label?: string;
  items: readonly { value: string; label: string }[];
  chosen: string;
  disabled: boolean;
  onChoose: (periodStart: string) => void;
}) {
  const id = useId();

  return (
    <div className="sm:max-w-sm">
      <Field>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Select
          value={chosen}
          items={items}
          disabled={disabled}
          onValueChange={(next) => {
            if (next) {
              onChoose(next);
            }
          }}
        >
          <SelectTrigger id={id} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </div>
  );
}
