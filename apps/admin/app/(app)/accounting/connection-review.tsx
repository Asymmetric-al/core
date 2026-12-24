import type {
  AccountingConnection,
  ConnectedCompany,
} from "@asym/api/admin/accounting/connection-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { RadioQuestion, focusField } from "./books-form";
import type { ReviewedCompany } from "./connection-api";
import { PROVIDERS, PROVIDER_WORDS } from "./connection-words";
import { Moment } from "./moment";

type CompanyReviewed = Pick<ConnectedCompany, "provider" | "environment"> & {
  attemptId: string;
  expiresAt: string;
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
  legalEntityName: string;
  canManage: boolean;
  connecting: boolean;
  leaving: boolean;
  describedBy: string | undefined;
  heading: RefObject<HTMLHeadingElement | null>;
  onConnect: (company: ReviewedCompany) => void;
  children: ReactNode;
}) {
  const id = useId();
  const [chosenId, setChosenId] = useState<string>();
  const [missing, setMissing] = useState(false);
  const { place, company: noun, companies: nouns } = PROVIDER_WORDS[provider];
  const many = companies.length > 1;

  const chosen = many
    ? companies.find(({ candidateId }) => candidateId === chosenId)
    : companies[0];

  return (
    <>
      <div className="flex flex-col gap-1">
        {many ? (
          <h3
            ref={heading}
            tabIndex={-1}
            className="text-sm font-medium outline-none"
          >
            Choose the {place} {noun}
          </h3>
        ) : (
          <h3 className="text-sm font-medium">Is this the right {noun}?</h3>
        )}
        <p className="text-sm text-muted-foreground">
          Check the name and the {noun} ID. Two {nouns} can have the same name.
        </p>
      </div>
      {many ? (
        <RadioQuestion
          id={id}
          question={`Which ${noun} keeps the books of ${legalEntityName}?`}
          options={companies.map(optionOf)}
          value={chosen?.candidateId}
          onChange={(candidateId) => {
            setChosenId(candidateId);
            setMissing(false);
          }}
          problem={missing ? `Choose an ${noun}.` : undefined}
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
        <p>You can’t disconnect or change the {noun} in Asym yet.</p>
        <p className="text-muted-foreground">
          This sign-in ends <Moment at={expiresAt} />.
        </p>
      </div>
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => {
              if (chosen) {
                onConnect(chosen);
              } else {
                setMissing(true);
                focusField(id);
              }
            }}
            aria-describedby={describedBy}
            disabled={connecting || leaving}
            focusableWhenDisabled
          >
            {connecting ? "Connecting…" : `Connect this ${noun}`}
          </Button>
          {children}
        </div>
      ) : null}
    </>
  );
}
