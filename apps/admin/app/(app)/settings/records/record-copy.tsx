"use client";

import { useId } from "react";

import { Fact, Facts } from "./facts";
import { copyWords } from "./records-words";

import type { RecordEntity } from "@asym/api/field-accounts/records/answer";

export function RecordCopy({ kinds }: Pick<RecordEntity, "kinds">) {
  const id = useId();

  return (
    <section
      aria-labelledby={id}
      className="flex w-full flex-col items-start gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 id={id} className="text-lg font-semibold tracking-tight">
          What a full copy would hold today
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          You can’t make a copy here yet. This is what one would hold and leave
          out.
        </p>
      </div>
      <Facts>
        {copyWords(kinds).map(({ term, words }) => (
          <Fact key={term} term={term}>
            {words}
          </Fact>
        ))}
      </Facts>
    </section>
  );
}
