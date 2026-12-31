"use client";

import { useId } from "react";

import { NOT_COVERED, rulesInWords } from "./gift-rules-words";

import {
  NATIVE_CHOICES,
  NATIVE_WORDS,
  nativeAnswer,
  undecided,
} from "./native-words";

import type { PolicyRules } from "@asym/api/admin/accounting/answer";
import type { NativeChoices } from "@asym/api/admin/accounting/native-choices";

export function NativeAnswers({ choices }: { choices: NativeChoices }) {
  return (
    <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
      {NATIVE_CHOICES.map((choice) => (
        <div key={choice} className="flex flex-col gap-0.5">
          <dt className="font-medium">{NATIVE_WORDS[choice].title}</dt>
          <dd className="text-muted-foreground">
            {nativeAnswer(choices, choice)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function RuleList({
  rules,
  title,
}: {
  rules: Pick<PolicyRules, "choices" | "rulesVersion">;
  title: string;
}) {
  const headingId = useId();
  const { nativeBooks } = rules.choices;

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
      {nativeBooks ? (
        <>
          <h4 className="text-sm font-medium">For books kept in Asym</h4>
          <NativeAnswers choices={nativeBooks} />
          {undecided(nativeBooks).length > 0 ? (
            <p className="text-sm text-muted-foreground">
              Whatever needs an answer you haven’t decided yet waits.
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

export function NotCovered({
  rules,
  inAsym,
}: {
  rules: Pick<PolicyRules, "notCovered">;
  inAsym: boolean;
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium">
        Not covered yet
      </h3>
      <p className="text-sm text-muted-foreground">
        Asym has no rule for these yet, so keep recording them the way you do
        today.{" "}
        {inAsym
          ? "The dates for refunds, lost disputes, corrected gifts and late gifts follow the rules you confirm under “When something changes later”. Asym records refunds under “Refunds”. It doesn’t record the others in your books yet, and"
          : "The date for refunds and disputes isn’t decided yet, and Asym"}{" "}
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
