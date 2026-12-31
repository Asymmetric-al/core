"use client";

import { crmTaskFiltersSchema } from "@asym/database/types";
import type {
  CrmTaskFilter,
  CrmTaskFilters,
  CrmTaskPredicate,
  CrmTaskStatus,
  CrmTaskUrgency,
} from "@asym/database/types";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { Label } from "@asym/ui/components/shadcn/label";
import { ListFilter, X } from "lucide-react";
import { useId, useState } from "react";
import { taskStatusLabel, taskUrgencyLabel } from "./task-columns";

const names = {
  urgency: "Urgency",
  status: "Status",
} as const;

const URGENCY_CHOICES: { value: CrmTaskUrgency; label: string }[] = [
  { value: "critical", label: taskUrgencyLabel("critical") },
  { value: "high", label: taskUrgencyLabel("high") },
  { value: "normal", label: taskUrgencyLabel("normal") },
];

const STATUS_CHOICES: { value: CrmTaskStatus; label: string }[] = [
  { value: "open", label: taskStatusLabel("open") },
  { value: "in_progress", label: taskStatusLabel("in_progress") },
];

function describe(filter: CrmTaskFilter): string {
  if ("or" in filter) {
    return `(${filter.or.map(describe).join(" or ")})`;
  }

  if ("and" in filter) {
    return `(${filter.and.map(describe).join(" and ")})`;
  }

  const choices =
    filter.field === "urgency"
      ? filter.value.map(taskUrgencyLabel)
      : filter.value.map(taskStatusLabel);

  return `${names[filter.field]}${filter.op === "notIn" ? " excludes" : ":"} ${choices.join(", ")}`;
}

export function TaskFiltersBar({
  filters,
  onChange,
  onClear,
  canClear,
}: {
  filters: CrmTaskFilters;
  onChange: (filters: CrmTaskFilters) => void;
  onClear: () => void;
  canClear: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(false);
  const id = useId();
  const entries = "and" in filters ? filters.and : [filters];

  function update(and: unknown[]) {
    const next = crmTaskFiltersSchema.safeParse({ and });
    setLimit(!next.success);

    if (next.success) {
      onChange(next.data);
    }
  }

  const remove = (target: CrmTaskFilter) =>
    entries.filter((item) => item !== target);

  function toggleChoice(field: CrmTaskPredicate["field"], choice: string) {
    const active = entries.find(
      (item): item is CrmTaskPredicate =>
        "field" in item && item.field === field && item.op === "in",
    );

    const current: string[] = active ? [...active.value] : [];

    const value = current.includes(choice)
      ? current.filter((item) => item !== choice)
      : [...current, choice];

    const rest = active ? remove(active) : entries;
    update(value.length ? [...rest, { field, op: "in", value }] : rest);
  }

  function isSelected(field: CrmTaskPredicate["field"], choice: string) {
    const active = entries.find(
      (item): item is CrmTaskPredicate =>
        "field" in item && item.field === field && item.op === "in",
    );

    return active
      ? (active.value as readonly string[]).includes(choice)
      : false;
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <ListFilter aria-hidden="true" />
        Filters
      </Button>
      {canClear ? (
        <Button variant="ghost" size="sm" onClick={onClear}>
          Clear filters
        </Button>
      ) : null}
      {entries.length ? (
        <div className="order-last flex w-full min-w-0 flex-wrap gap-2">
          {entries.map((entry, index) => {
            const summary = describe(entry);

            return (
              <Button
                key={`${summary}-${index}`}
                size="sm"
                variant="secondary"
                className="max-w-full"
                aria-label={`Remove ${summary}`}
                onClick={() => update(remove(entry))}
              >
                <span className="truncate">{summary}</span>
                <X aria-hidden="true" />
              </Button>
            );
          })}
        </div>
      ) : null}
      <div id={id} hidden={!open} className="order-last w-full border-t pt-3">
        {open ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <fieldset className="min-w-0">
              <legend className="mb-1 text-sm font-medium">Urgency</legend>
              <div className="flex flex-col p-1">
                {URGENCY_CHOICES.map(({ value, label }) => (
                  <Label key={value}>
                    <Checkbox
                      checked={isSelected("urgency", value)}
                      onCheckedChange={() => toggleChoice("urgency", value)}
                    />
                    <span className="flex min-h-9 items-center">{label}</span>
                  </Label>
                ))}
              </div>
            </fieldset>
            <fieldset className="min-w-0">
              <legend className="mb-1 text-sm font-medium">Status</legend>
              <div className="flex flex-col p-1">
                {STATUS_CHOICES.map(({ value, label }) => (
                  <Label key={value}>
                    <Checkbox
                      checked={isSelected("status", value)}
                      onCheckedChange={() => toggleChoice("status", value)}
                    />
                    <span className="flex min-h-9 items-center">{label}</span>
                  </Label>
                ))}
              </div>
            </fieldset>
            {limit ? (
              <p
                role="alert"
                className="col-span-full text-sm text-destructive"
              >
                Remove a filter before adding another.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}
