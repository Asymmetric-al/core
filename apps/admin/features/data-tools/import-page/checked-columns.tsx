import {
  columnName,
  RULE_WORDS,
  somebodySaid,
} from "@asym/api/admin/imports-migration/import-words";
import { useId } from "react";

import type { Prepared } from "./step-props";

type Mapping = NonNullable<Prepared["mapping"]>;

export function CheckedColumns({ columns }: Pick<Mapping, "columns">) {
  const id = useId();

  const checked = columns.flatMap(({ column, header, rules }) =>
    rules?.override === undefined
      ? []
      : [
          {
            column,
            name: header.trim() || columnName(column),
            override: rules.override,
          },
        ],
  );

  return checked.length === 0 ? null : (
    <section
      aria-labelledby={id}
      className="flex max-w-2xl flex-col gap-2 text-sm"
    >
      <h4 id={id} className="font-medium">
        {RULE_WORDS.overrides}
      </h4>
      <ul className="flex flex-col gap-3">
        {checked.map(({ column, name, override }) => (
          <li key={column} className="wrap-anywhere">
            <p className="font-medium">{name}</p>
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
