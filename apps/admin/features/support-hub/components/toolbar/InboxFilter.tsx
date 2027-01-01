"use client";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import * as React from "react";

import type { InboxChoice } from "../../lib/inbox-choices";

interface InboxFilterProps {
  inboxes: InboxChoice[] | undefined;
  value: string;
  onValueChange: (next: string) => void;
}

const ALL_VALUE = "__all__";

const toOption = ({ id, name }: InboxChoice) => (
  <SelectItem key={id} value={id}>
    {name}
  </SelectItem>
);

export function InboxFilter({
  inboxes,
  value,
  onValueChange,
}: InboxFilterProps) {
  const known = inboxes ?? [];
  const isUseful = known.length > 1 || value !== "";
  const [isShown, setIsShown] = React.useState(false);

  if (isUseful && !isShown) {
    setIsShown(true);
  }

  if (!isUseful && !isShown) {
    return null;
  }

  const covered = known.filter(({ isCovered }) => isCovered);
  const others = known.filter(({ isCovered }) => !isCovered);

  const items = [
    { value: ALL_VALUE, label: "All inboxes" },
    ...known.map(({ id, name }) => ({ value: id, label: name })),
  ];

  if (value && known.every(({ id }) => id !== value)) {
    items.push({
      value,
      label: inboxes ? "Inbox unavailable" : "Loading inbox…",
    });
  }

  return (
    <div className="min-w-0 grow basis-40 sm:w-45 sm:flex-none">
      <Select<string>
        wrapLabels
        items={items}
        value={value || ALL_VALUE}
        onValueChange={(next) => {
          if (next !== null) {
            onValueChange(next === ALL_VALUE ? "" : next);
          }
        }}
      >
        <SelectTrigger aria-label="Inbox filter" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start">
          <SelectItem value={ALL_VALUE}>All inboxes</SelectItem>
          {covered.length > 0 ? (
            <SelectGroup>
              <SelectLabel>You cover</SelectLabel>
              {covered.map(toOption)}
            </SelectGroup>
          ) : null}
          {covered.length > 0 && others.length > 0 ? (
            <SelectGroup>
              <SelectLabel>Other inboxes</SelectLabel>
              {others.map(toOption)}
            </SelectGroup>
          ) : null}
          {covered.length === 0 ? others.map(toOption) : null}
        </SelectContent>
      </Select>
    </div>
  );
}
