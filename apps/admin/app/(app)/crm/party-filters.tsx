"use client";

import { partyFiltersSchema } from "@asym/database/types";
import type {
  PartyFilter,
  PartyFilters,
  PartyPredicate,
  PartyFacets,
  PartyScope,
} from "@asym/database/types";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import { ListFilter, X } from "lucide-react";
import { useId, useState } from "react";
import { organizationType, partyKind } from "./columns";
import { isString } from "../_lib/route-guards";
import { formatCrmDate, toCrmLabel } from "./crm-display";

const names = {
  orgType: "Organization type",
  kind: "Kind",
  lifecycleStatus: "Status",
  tags: "Tags",
  portal: "Portal access",
  worker: "Worker",
  createdAt: "Created",
  lastTouchAt: "Updated",
};

function utcDay(value: string) {
  return new Date(value).toISOString().slice(0, 10);
}

function DateFilter({
  id,
  label,
  value,
  onChange,
  onInvalid,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (date: string) => void;
  onInvalid: () => void;
}) {
  const [invalid, setInvalid] = useState(false);
  const [draft, setDraft] = useState(value);
  const [previous, setPrevious] = useState(value);

  if (previous !== value) {
    setPrevious(value);
    setDraft(value);
    setInvalid(false);
  }

  return (
    <>
      <Input
        id={id}
        type="date"
        min="1900-01-01"
        max="2100-12-31"
        aria-label={label}
        value={draft}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(event) => {
          const { validity, value: date } = event.currentTarget;
          setDraft(date);
          setInvalid(!validity.valid);

          if (validity.valid) {
            onChange(date);
          } else {
            onInvalid();
          }
        }}
      />
      {invalid ? (
        <p role="alert" id={`${id}-error`} className="text-sm text-destructive">
          Enter a date from 1900 through 2100.
        </p>
      ) : null}
    </>
  );
}

function describe(filter: PartyFilter): string {
  if ("or" in filter) {
    return `(${filter.or.map(describe).join(" or ")})`;
  }

  if ("and" in filter) {
    return `(${filter.and.map(describe).join(" and ")})`;
  }

  const { field, op } = filter;
  const title = names[field];

  let choices: string[];

  switch (filter.field) {
    case "worker":
    case "portal": {
      return `${title}: ${filter.value ? "Yes" : "No"}`;
    }

    case "createdAt":
    case "lastTouchAt": {
      return `${title} ${op} ${formatCrmDate(utcDay(filter.value))}`;
    }

    case "kind": {
      choices = filter.value.map(partyKind);
      break;
    }

    case "orgType": {
      choices = filter.value.map(organizationType);
      break;
    }

    case "tags": {
      choices = filter.value;
      break;
    }

    case "lifecycleStatus": {
      choices = filter.value.map((value) => toCrmLabel(value));
      break;
    }

    default: {
      return title;
    }
  }

  return `${title}${op === "notIn" || op === "none" ? " excludes" : ":"} ${choices.join(", ")}`;
}

type ChoiceField = "kind" | "orgType" | "tags" | "lifecycleStatus";

function choicesFor(scope: PartyScope, facets: PartyFacets) {
  const groups: {
    field: ChoiceField;
    choices: { label: string; value: string | null }[];
  }[] = [
    {
      field: "lifecycleStatus",
      choices: facets.lifecycleStatuses.map((value) => ({
        value,
        label: toCrmLabel(value),
      })),
    },
  ];

  if (scope === "all") {
    groups.push({
      field: "kind",
      choices: facets.kinds.map((value) => ({
        value,
        label: partyKind(value),
      })),
    });
  }

  if (scope === "all" || scope === "organizations") {
    groups.push({
      field: "orgType",
      choices: facets.orgTypes.map((value) => ({
        value,
        label: organizationType(value),
      })),
    });
  }

  groups.push({
    field: "tags",
    choices: facets.tags.map((value) => ({ value, label: value })),
  });

  return groups;
}

export function PartyFiltersBar({
  scope,
  filters,
  facets,
  onChange,
  onClear,
  canClear,
}: {
  scope: PartyScope;
  filters: PartyFilters;
  facets: PartyFacets | undefined;
  onChange: (filters: PartyFilters) => void;
  onClear: () => void;
  canClear: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(false);
  const id = useId();
  const entries = "and" in filters ? filters.and : [filters];

  const flags: ("portal" | "worker")[] =
    scope === "all" || scope === "people" ? ["portal", "worker"] : ["portal"];

  function update(and: unknown[]) {
    const next = partyFiltersSchema.safeParse({ and });
    setLimit(!next.success);

    if (next.success) {
      onChange(next.data);
    }
  }

  const remove = (target: PartyFilter) =>
    entries.filter((item) => item !== target);

  const find = (field: PartyPredicate["field"], op: PartyPredicate["op"]) =>
    entries.find(
      (item): item is PartyPredicate =>
        "field" in item && item.field === field && item.op === op,
    );

  function choiceGroup({
    field,
    choices,
  }: ReturnType<typeof choicesFor>[number]) {
    const op = field === "tags" ? "any" : "in";
    const active = find(field, op);

    const current: (string | null)[] =
      active && Array.isArray(active.value) ? active.value : [];

    function toggle(choice: string | null) {
      const value = current.includes(choice)
        ? current.filter((v) => v !== choice)
        : [...current, choice];

      const rest = active ? remove(active) : entries;
      update(value.length ? [...rest, { field, op, value }] : rest);
    }

    return choices.length ? (
      <fieldset key={field} className="min-w-0">
        <legend className="mb-1 text-sm font-medium">{names[field]}</legend>
        <div className="flex max-h-44 flex-col overflow-y-auto p-1">
          {choices.map(({ value, label }) => (
            <Label key={value ?? "unknown"}>
              <Checkbox
                checked={current.includes(value)}
                onCheckedChange={() => toggle(value)}
              />
              <span className="flex min-h-9 items-center break-all">
                {label}
              </span>
            </Label>
          ))}
        </div>
      </fieldset>
    ) : null;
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
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
            {facets ? choicesFor(scope, facets).map(choiceGroup) : null}
            {flags.map((field) => {
              const active = find(field, "is");

              return (
                <fieldset key={field}>
                  <legend className="mb-1 text-sm font-medium">
                    {names[field]}
                  </legend>
                  <div className="flex flex-wrap gap-2">
                    {[true, false].map((value) => {
                      const selected = active?.value === value;
                      const rest = active ? remove(active) : entries;

                      return (
                        <Button
                          key={String(value)}
                          size="sm"
                          variant={selected ? "default" : "outline"}
                          aria-pressed={selected}
                          onClick={() =>
                            update(
                              selected
                                ? rest
                                : [...rest, { field, op: "is", value }],
                            )
                          }
                        >
                          {value ? "Yes" : "No"}
                        </Button>
                      );
                    })}
                  </div>
                </fieldset>
              );
            })}
            {(["createdAt", "lastTouchAt"] as const).map((field) => (
              <fieldset key={field} className="flex min-w-0 flex-col gap-2">
                <legend className="mb-1 text-sm font-medium">
                  {names[field]} (UTC)
                </legend>
                {(["after", "before"] as const).map((op) => {
                  const current = find(field, op);

                  const value = isString(current?.value)
                    ? utcDay(current.value)
                    : "";

                  return (
                    <div key={op} className="flex min-w-0 flex-wrap gap-2">
                      <Label htmlFor={`${id}-${field}-${op}`}>
                        {toCrmLabel(op)}
                      </Label>
                      <DateFilter
                        id={`${id}-${field}-${op}`}
                        label={`${names[field]} ${op}`}
                        value={value}
                        onInvalid={() => setLimit(false)}
                        onChange={(date) => {
                          const rest = current ? remove(current) : entries;
                          update(
                            date
                              ? [
                                  ...rest,
                                  { field, op, value: `${date}T00:00:00.000Z` },
                                ]
                              : rest,
                          );
                        }}
                      />
                    </div>
                  );
                })}
              </fieldset>
            ))}
            {limit ? (
              <p role="alert">Remove a filter before adding another.</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}
