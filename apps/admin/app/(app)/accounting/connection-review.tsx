import type { BookChanges } from "@asym/api/admin/accounting/book-changes-answer";
import type {
  AccountingConnection,
  ConnectedCompany,
} from "@asym/api/admin/accounting/connection-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { firstOfNextMonth, moveProblems } from "./book-changes-words";
import { RadioQuestion, focusField } from "./books-form";
import { ChangeFields } from "./change-fields";
import type { PlannedMove, ReviewedCompany } from "./connection-api";
import { PROVIDERS, PROVIDER_WORDS } from "./connection-words";
import { LockedFields } from "./locked-fields";
import { Moment } from "./moment";

type CompanyReviewed = Pick<ConnectedCompany, "provider" | "environment"> & {
  attemptId: string;
  expiresAt: string;
  replacesSequence: number | null;
  companies: readonly ReviewedCompany[];
};

export function reviewOf({
  candidate,
  choice,
}: AccountingConnection): CompanyReviewed | null {
  return candidate ? { ...candidate, companies: [candidate] } : choice;
}

const sentenceCase = (words: string) =>
  `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

export function CompanyDetails({
  company,
  legalEntityName,
}: {
  company: ConnectedCompany;
  legalEntityName: string;
}) {
  const words = PROVIDER_WORDS[company.provider];
  const noun = sentenceCase(words.company);

  const details = [
    ["Accounting software", PROVIDERS[company.provider]],
    [noun, company.companyName],
    [`${noun} ID`, `Ends in ${company.companyIdEnding}`],
    ["Type", words.environments[company.environment]],
    ["Country", company.country ?? "Not given"],
    ["Home currency", company.currency ?? "Not given"],
    ["Legal entity in Asym", legalEntityName],
  ];

  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-2">
      {details.map(([term, value]) => (
        <div key={term} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-muted-foreground">{term}</dt>
          <dd className="font-medium wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const optionOf = (company: ReviewedCompany) => ({
  value: company.candidateId ?? "",
  title: (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="wrap-anywhere">{company.companyName}</span>{" "}
      <span className="font-normal wrap-anywhere text-muted-foreground">
        {[
          `ID ends in ${company.companyIdEnding}`,
          company.country,
          company.currency,
        ]
          .filter(Boolean)
          .join(", ")}
      </span>
    </span>
  ),
});

export function CompanyReview({
  review: { provider, environment, expiresAt, companies },
  replaced,
  legalEntityName,
  canManage,
  connecting,
  leaving,
  describedBy,
  heading,
  onConnect,
  children,
}: {
  review: CompanyReviewed;
  replaced: { name: string; changes: BookChanges } | null;
  legalEntityName: string;
  canManage: boolean;
  connecting: boolean;
  leaving: boolean;
  describedBy: string | undefined;
  heading: RefObject<HTMLHeadingElement | null>;
  onConnect: (company: ReviewedCompany, move?: PlannedMove) => void;
  children: ReactNode;
}) {
  const id = useId();
  const [chosenId, setChosenId] = useState<string>();
  const [missing, setMissing] = useState(false);
  const [checked, setChecked] = useState(false);

  const [draft, setDraft] = useState<PlannedMove>(() => ({
    firstDay: replaced ? firstOfNextMonth(replaced.changes.today) : "",
    reason: "",
  }));

  const { place, company: noun, companies: nouns } = PROVIDER_WORDS[provider];
  const many = companies.length > 1;

  const chosen = many
    ? companies.find(({ candidateId }) => candidateId === chosenId)
    : companies[0];

  const problems = replaced ? moveProblems(draft, replaced.changes) : [];
  const Heading = replaced ? "h4" : "h3";

  const connect = () => {
    const [problem] = problems;

    if (!chosen) {
      setMissing(true);
      focusField(id);
    } else if (problem) {
      setChecked(true);
      focusField(`${id}-${problem.field}`);
    } else if (replaced) {
      onConnect(chosen, { ...draft, reason: draft.reason.trim() });
    } else {
      onConnect(chosen);
    }
  };

  const waiting = replaced ? "Planning…" : "Connecting…";
  const ready = replaced ? "Plan this change" : `Connect this ${noun}`;

  return (
    <>
      <div className="flex flex-col gap-1">
        {many ? (
          <Heading
            ref={replaced ? undefined : heading}
            tabIndex={-1}
            className="text-sm font-medium outline-none"
          >
            Choose the {place} {noun}
          </Heading>
        ) : (
          <Heading className="text-sm font-medium">
            Is this the right {noun}?
          </Heading>
        )}
        <p className="text-sm text-muted-foreground">
          Check the name and the {noun} ID. Two {nouns} can have the same name.
        </p>
      </div>
      {many ? (
        <RadioQuestion
          id={id}
          question={`Which ${noun} ${replaced ? "will keep" : "keeps"} the books of ${legalEntityName}?`}
          options={companies.map(optionOf)}
          value={chosen?.candidateId}
          onChange={(candidateId) => {
            setChosenId(candidateId);
            setMissing(false);
          }}
          problem={missing ? `Choose an ${noun}.` : undefined}
          required
        />
      ) : null}
      {chosen ? (
        <CompanyDetails
          company={{ ...chosen, provider, environment }}
          legalEntityName={legalEntityName}
        />
      ) : null}
      <div className="flex flex-col gap-2 text-sm">
        <p>
          Asym will keep access to this {noun}’s accounting data, so it can send
          the entries your team approves once that’s available. Connecting sends
          nothing and changes no gift.
        </p>
        {replaced ? null : (
          <p>
            You can’t disconnect the {noun} in Asym yet. You can move the books
            to another company later, from a day you choose.
          </p>
        )}
        <p className="text-muted-foreground">
          This sign-in ends <Moment at={expiresAt} />.
        </p>
      </div>
      {replaced && canManage ? (
        <LockedFields locked={connecting}>
          <ChangeFields
            id={id}
            changes={replaced.changes}
            from={replaced.name}
            to={chosen?.companyName ?? `the new ${noun}`}
            draft={draft}
            problems={checked ? problems : []}
            onChange={setDraft}
          />
        </LockedFields>
      ) : null}
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={connect}
            aria-describedby={describedBy}
            disabled={connecting || leaving}
            focusableWhenDisabled
          >
            {connecting ? waiting : ready}
          </Button>
          {children}
        </div>
      ) : null}
    </>
  );
}
