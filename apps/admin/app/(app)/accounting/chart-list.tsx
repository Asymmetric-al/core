"use client";

import { useId } from "react";
import type { ReactNode } from "react";

import { byClass } from "./chart-words";

import type { AccountKind } from "@asym/api/admin/accounting/chart-answer";
import type { ChartEntry } from "@asym/api/admin/accounting/native-choices";

export function ChartList<Entry extends ChartEntry>({
  kinds,
  entries,
  keyOf,
  children,
}: {
  kinds: readonly AccountKind[];
  entries: readonly Entry[];
  keyOf: (entry: Entry) => string;
  children?: (entry: Entry) => ReactNode;
}) {
  const id = useId();

  return (
    <div className="flex flex-col gap-4">
      {byClass(kinds, entries).map(({ accountClass, title, entries: rows }) => (
        <div key={accountClass} className="flex flex-col gap-1">
          <h4
            id={`${id}-${accountClass}`}
            className="text-sm font-medium text-muted-foreground"
          >
            {title}
          </h4>
          <ul
            aria-labelledby={`${id}-${accountClass}`}
            className="flex flex-col divide-y divide-border text-sm"
          >
            {rows.map(({ kind, entry }) => (
              <li
                key={keyOf(entry)}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2"
              >
                <span className="w-20 shrink-0 tabular-nums wrap-anywhere">
                  {entry.number}
                </span>
                <span className="flex min-w-0 flex-1 basis-40 flex-col">
                  <span className="wrap-anywhere">{entry.name}</span>
                  {entry.name === kind.starterName ? null : (
                    <span className="text-muted-foreground">
                      For: {kind.starterName}
                    </span>
                  )}
                </span>
                {children?.(entry)}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
