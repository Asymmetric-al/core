import {
  columnName,
  RULE_WORDS,
  somebodySaid,
} from "@asym/api/admin/imports-migration/import-words";
import { useId } from "react";

import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";

export function CheckedColumns({
  overrides,
}: {
  readonly overrides: NonNullable<ImportAnswer["overrides"]>;
}) {
  const id = useId();

  return overrides.length === 0 ? null : (
    <section
      aria-labelledby={id}
      className="flex max-w-2xl flex-col gap-2 text-sm"
    >
      <h4 id={id} className="font-medium">
        {RULE_WORDS.overrides}
      </h4>
      <ul className="flex flex-col gap-3">
        {overrides.map(({ column, header, ...override }) => (
          <li key={column} className="wrap-anywhere">
            <p className="font-medium">
              {header?.trim() || columnName(column)}
            </p>
            <p>{somebodySaid(override)}</p>
            <p className="text-muted-foreground">
              {override.reason ?? RULE_WORDS.reasonHidden}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
