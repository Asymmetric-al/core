"use client";

import { useId } from "react";

import { rulesInWords } from "./gift-rules-words";

import type { PolicyRules } from "@asym/api/admin/accounting/answer";

export function RuleList({
  rules,
  title,
}: {
  rules: Pick<PolicyRules, "choices">;
  title: string;
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-sm font-medium">
        {title}
      </h3>
      <dl className="flex flex-col gap-3 text-sm">
        {rulesInWords(rules).map(({ title: term, description }) => (
          <div key={term} className="flex flex-col gap-0.5">
            <dt className="font-medium">{term}</dt>
            <dd className="text-muted-foreground">{description}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
