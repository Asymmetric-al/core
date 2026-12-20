"use client";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";

import { useSupportAgents } from "../../hooks/use-support-agents";

interface AssigneeFilterProps {
  value: string;
  onValueChange: (next: string) => void;
}

const ANY_VALUE = "__any__";

/**
 * Assignee filter dropdown. Sentinel "any" maps back to an empty URL value so
 * the URL does not carry a default; "me" and "unassigned" are the named
 * sentinels documented in the route-state contract.
 */
export function AssigneeFilter({ value, onValueChange }: AssigneeFilterProps) {
  const { data: agents } = useSupportAgents();
  const selectValue = value.length === 0 ? ANY_VALUE : value;

  const handleChange = (next: string | null) => {
    if (next === null) {
      return;
    }

    if (next === ANY_VALUE) {
      onValueChange("");

      return;
    }

    onValueChange(next);
  };

  return (
    <div className="w-full sm:w-45">
      <SearchableSelect
        renderOption={(option) => {
          const agent = agents.find((entry) => entry.id === option.value);

          return agent ? (
            <span className="flex min-w-0 items-center gap-2 whitespace-normal wrap-anywhere">
              <Avatar className="size-5">
                <AvatarImage src={agent.avatarUrl ?? undefined} alt="" />
                <AvatarFallback>{agent.name.charAt(0)}</AvatarFallback>
              </Avatar>
              <span>{agent.name}</span>
            </span>
          ) : (
            option.label
          );
        }}
        items={[
          { value: ANY_VALUE, label: "Any assignee" },
          { value: "me", label: "Assigned to me" },
          { value: "unassigned", label: "Unassigned" },
          ...agents.map((agent) => ({ value: agent.id, label: agent.name })),
        ]}
        value={selectValue}
        onValueChange={handleChange}
        aria-label="Assignee filter"
        contentWidth="wide"
        className="w-full"
        placeholder="Any assignee"
      />
    </div>
  );
}
