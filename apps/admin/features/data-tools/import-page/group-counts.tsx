import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { REVIEW_WORDS } from "@asym/api/admin/imports-migration/import-words";

import { GroupLink } from "./group-link";
import type { RowGroup } from "./import-api";

const whole = (count: number) => count.toLocaleString("en-US");

export function GroupCounts({
  groups,
  rows,
  current,
  onOpen,
}: {
  groups: ImportAnswer["groups"];
  rows: number;
  current: RowGroup | null;
  onOpen: ((group: RowGroup) => void) | undefined;
}) {
  return (
    <section aria-label={REVIEW_WORDS.counts} className="max-w-md text-sm">
      <ul>
        {groups.map(({ group, label, rows: count }) => (
          <li
            key={group}
            className="flex min-h-11 items-center border-b last:border-b-0"
          >
            {count === 0 || onOpen === undefined ? (
              <span className="flex w-full justify-between gap-4 px-4 py-2 text-muted-foreground">
                <span className="wrap-anywhere">{label}</span>
                <span className="tabular-nums">{whole(count)}</span>
              </span>
            ) : (
              <GroupLink
                group={group}
                onOpen={onOpen}
                size="multiline"
                variant={current === group ? "secondary" : "ghost"}
                className="w-full"
                aria-current={current === group ? "true" : undefined}
              >
                <span className="flex w-full justify-between gap-4">
                  <span className="text-left wrap-anywhere">{label}</span>
                  <span className="tabular-nums">{whole(count)}</span>
                </span>
              </GroupLink>
            )}
          </li>
        ))}
      </ul>
      <p className="flex justify-between gap-4 border-t-2 border-foreground px-4 py-2 font-semibold">
        <span>{REVIEW_WORDS.rows}</span>
        <span className="tabular-nums">{whole(rows)}</span>
      </p>
    </section>
  );
}
