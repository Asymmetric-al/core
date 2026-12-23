"use client";

import { useId } from "react";

import { NOT_COVERED, rulesInWords } from "./gift-rules-words";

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

export function NotCovered({
  rules,
}: {
  rules: Pick<PolicyRules, "notCovered">;
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium">
        Not covered yet
      </h3>
      <p className="text-sm text-muted-foreground">
        Asym has no rule for these yet, so keep recording them the way you do
        today. The date for refunds and disputes isn’t decided yet, and Asym
        won’t record a lost dispute until it also has a rule for open ones.
      </p>
      <ul className="list-disc gap-x-8 pl-5 text-sm sm:columns-2">
        {rules.notCovered.map((name) => (
          <li key={name}>{NOT_COVERED[name]}</li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">
        Asym never adds imported gifts, the ones marked “Recorded outside Asym”,
        to your books by itself.
      </p>
    </section>
  );
}
