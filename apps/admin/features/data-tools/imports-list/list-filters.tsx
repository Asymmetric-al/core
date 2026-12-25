import type { ListAnswer } from "@asym/api/admin/imports-migration/import-list-answer";
import { LIST_WORDS } from "@asym/api/admin/imports-migration/import-list-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Select,
  SelectContent,
  SelectControlLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Toggle } from "@asym/ui/components/shadcn/toggle";
import { TriangleAlertIcon } from "lucide-react";
import { useId, useState } from "react";

import type { Filters } from "./list-address";

const EVERY = "every";
const FIRST_DAY = "1900-01-01";
const LAST_DAY = "9999-12-31";

type Options = ListAnswer["filters"]["kinds"];

function ChoiceFilter({
  label,
  every,
  options,
  value,
  onChange,
}: {
  label: string;
  every: string;
  options: Options;
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const items = [{ value: EVERY, label: every }, ...options];

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Select
        wrapLabels
        items={items}
        value={options.some((option) => option.value === value) ? value : EVERY}
        onValueChange={(chosen) => {
          onChange(chosen === EVERY ? null : chosen);
        }}
      >
        <SelectControlLabel>{label}</SelectControlLabel>
        <SelectTrigger className="w-full">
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
    </div>
  );
}

function DayFilter({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState({ over: value, text: value ?? "" });

  return (
    <Field className="min-w-0 gap-2">
      <FieldLabel htmlFor={id} className="leading-none">
        {label}
      </FieldLabel>
      <Input
        id={id}
        type="date"
        max={LAST_DAY}
        className="h-auto py-2"
        value={typed.over === value ? typed.text : (value ?? "")}
        onChange={({ target }) => {
          const day = target.value;
          setTyped({ over: value, text: day });

          if (
            day === "" ||
            (day.length === FIRST_DAY.length && day >= FIRST_DAY)
          ) {
            onChange(day === "" ? null : day);
          }
        }}
      />
    </Field>
  );
}

export function ListFilters({
  options,
  filters,
  isFiltered,
  onChange,
  onClear,
}: {
  options: ListAnswer["filters"];
  filters: Filters;
  isFiltered: boolean;
  onChange: (changed: Partial<Filters>) => void;
  onClear: () => void;
}) {
  return (
    <div
      role="group"
      aria-label={LIST_WORDS.filters}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Toggle
          variant="outline"
          pressed={filters.attention === "yes"}
          onPressedChange={(pressed) => {
            onChange({ attention: pressed ? "yes" : null });
          }}
        >
          <TriangleAlertIcon aria-hidden="true" />
          {LIST_WORDS.needsAttention}
        </Toggle>
        {isFiltered ? (
          <Button type="button" variant="ghost" onClick={onClear}>
            {LIST_WORDS.clear}
          </Button>
        ) : null}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-4">
        <ChoiceFilter
          label={LIST_WORDS.kind}
          every={LIST_WORDS.everyKind}
          options={options.kinds}
          value={filters.kind}
          onChange={(kind) => {
            onChange({ kind });
          }}
        />
        <ChoiceFilter
          label={LIST_WORDS.status}
          every={LIST_WORDS.everyStatus}
          options={options.statuses}
          value={filters.status}
          onChange={(status) => {
            onChange({ status });
          }}
        />
        <ChoiceFilter
          label={LIST_WORDS.startedBy}
          every={LIST_WORDS.everyPerson}
          options={options.people}
          value={filters.person}
          onChange={(person) => {
            onChange({ person });
          }}
        />
        <DayFilter
          label={LIST_WORDS.from}
          value={filters.from}
          onChange={(from) => {
            onChange({ from });
          }}
        />
        <DayFilter
          label={LIST_WORDS.to}
          value={filters.to}
          onChange={(to) => {
            onChange({ to });
          }}
        />
      </div>
    </div>
  );
}
