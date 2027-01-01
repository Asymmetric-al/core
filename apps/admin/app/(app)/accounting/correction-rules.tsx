"use client";

import { POLICY_CHANGED } from "@asym/api/admin/accounting/answer";
import type { PolicyConfirmed } from "@asym/api/admin/accounting/answer";
import type {
  CorrectionSetup,
  CorrectionSetupAnswer,
  CorrectionVersion,
} from "@asym/api/admin/accounting/corrections-answer";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { CircleCheck, CircleDashed } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  confirmCorrectionRules,
  correctionsQueryKey,
  loadCorrectionRules,
} from "./accounting-api";
import type { CorrectionRulesAsked } from "./accounting-api";
import { CorrectionRulesForm } from "./correction-rules-form";
import { CorrectionPreview } from "./correction-rules-preview";
import {
  FIXED_RULES,
  SECTION_TITLE,
  answersInWords,
} from "./correction-rules-words";
import { VersionLine, WhyItChanged } from "./gift-rules";
import { ReadingFailed } from "./reading-failed";
import { useChange } from "./use-change";
import type { ChangeRules, Fate } from "./use-change";

const CURRENT = correctionsQueryKey(null);

function fateOf(
  { change }: { change: CorrectionRulesAsked },
  { versions }: CorrectionSetup,
): Fate {
  const next = versions.find(
    ({ version }) => version === change.expectedVersion + 1,
  );

  if (!next) {
    return "unknown";
  }

  return next.contentSha256 === change.contentSha256 &&
    next.reason === change.reason
    ? "stored"
    : "overtaken";
}

const CONFIRMING: ChangeRules<
  CorrectionRulesAsked,
  CorrectionSetup,
  PolicyConfirmed
> = {
  send: confirmCorrectionRules,
  latest: (queryClient) => {
    const answer = queryClient.getQueryData<CorrectionSetupAnswer>(CURRENT);

    return answer?.state === "found" ? answer.setup : null;
  },
  fateOf,
  titlesOf: () => ({
    refused: "The rules weren’t confirmed",
    lost: "No answer came back",
    saved: "The rules are confirmed",
  }),
  overtaken: POLICY_CHANGED,
  editable:
    "Your first answers were confirmed. To confirm these instead, choose “Keep current rules” and then “Change rules”.",
};

function Sentences({
  title,
  rules,
}: {
  title: string;
  rules: readonly { title: string; description: string }[];
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-sm font-medium">
        {title}
      </h3>
      <dl className="flex flex-col gap-3 text-sm">
        {rules.map(({ title: term, description }) => (
          <div key={term} className="flex flex-col gap-0.5">
            <dt className="font-medium">{term}</dt>
            <dd className="text-muted-foreground">{description}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function EarlierVersions({
  versions,
}: {
  versions: readonly CorrectionVersion[];
}) {
  const headingId = useId();

  if (versions.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-sm font-medium">
        Earlier versions
      </h3>
      <ol aria-labelledby={headingId} className="flex flex-col gap-3 text-sm">
        {versions.map((version) => (
          <li key={version.version} className="flex flex-col gap-0.5">
            <p className="font-medium wrap-anywhere">
              <VersionLine version={version} />
            </p>
            {answersInWords(version.choices).map(({ title, description }) => (
              <p key={title} className="text-muted-foreground">
                {title}: {description}
              </p>
            ))}
            <WhyItChanged version={version} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function Rules({
  setup,
  canConfirm,
  heading,
}: {
  setup: CorrectionSetup;
  canConfirm: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const [editing, setEditing] = useState(setup.version === 0);
  const [confirmedVersion, setConfirmedVersion] = useState(0);

  const { sending, problem, saved, reset } = useChange(
    CONFIRMING,
    setup,
    heading,
    (confirmed) => {
      setEditing(false);

      if (confirmed) {
        setConfirmedVersion(confirmed.version);
      }
    },
  );

  const [inForce, ...earlier] = setup.versions;
  const unseen = confirmedVersion > setup.version;
  const open = canConfirm && (editing || !inForce) && !unseen;

  return (
    <div className="flex flex-col gap-6">
      {saved}
      {inForce ? (
        <div className="flex flex-col gap-0.5 text-sm">
          <p className="wrap-anywhere">
            <VersionLine version={inForce} />
          </p>
          <WhyItChanged version={inForce} />
        </div>
      ) : null}
      <Sentences title="What always holds" rules={FIXED_RULES} />
      {open ? (
        <CorrectionRulesForm
          setup={setup}
          sending={sending}
          onCancel={
            inForce
              ? () => {
                  reset();
                  setEditing(false);
                  heading.current?.focus();
                }
              : null
          }
        >
          {problem}
        </CorrectionRulesForm>
      ) : (
        <>
          {problem}
          {inForce ? (
            <>
              <Sentences
                title="What you decided"
                rules={answersInWords(inForce.choices)}
              />
              <CorrectionPreview examples={setup.preview} proposed={false} />
            </>
          ) : null}
          {canConfirm && inForce && !unseen ? (
            <Button
              variant="outline"
              className="self-start"
              onClick={() => {
                reset();
                setEditing(true);
              }}
            >
              Change rules
            </Button>
          ) : null}
          {canConfirm ? null : (
            <p className="text-sm text-muted-foreground">
              Finance staff and administrators of this organization can{" "}
              {inForce ? "change" : "confirm"} these rules.
            </p>
          )}
        </>
      )}
      <EarlierVersions versions={earlier} />
    </div>
  );
}

export function CorrectionRules({ canConfirm }: { canConfirm: boolean }) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  const answer = useQuery({
    queryKey: CURRENT,
    queryFn: ({ signal }) => loadCorrectionRules(null, signal),
    retry: false,
  });

  const { data } = answer;

  if (data && data.state !== "found") {
    return null;
  }

  const confirmed = data ? data.setup.version > 0 : null;

  return (
    <section
      aria-labelledby={headingId}
      aria-busy={answer.isPending}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold tracking-tight outline-none"
          >
            {SECTION_TITLE}
          </h2>
          {confirmed === null ? null : (
            <Badge variant={confirmed ? "success" : "outline"}>
              {confirmed ? (
                <CircleCheck aria-hidden="true" />
              ) : (
                <CircleDashed aria-hidden="true" />
              )}
              {confirmed ? "Confirmed" : "Not confirmed yet"}
            </Badge>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          These rules decide which date a refund, a lost dispute, a corrected
          gift or a late gift gets in your books. Review them with your
          accountant. Refunds and failed refunds follow these rules when you
          release them. Lost disputes, corrected gifts and late gifts aren’t
          recorded in your books yet.
        </p>
      </div>
      {answer.isError ? (
        <ReadingFailed
          title={data ? "This may be out of date" : "The rules couldn’t load"}
          old={data !== undefined}
          onRetry={() => runDetached(answer.refetch())}
        />
      ) : null}
      {data ? (
        <Rules setup={data.setup} canConfirm={canConfirm} heading={heading} />
      ) : null}
      {answer.isPending ? <Skeleton className="h-72 rounded-lg" /> : null}
    </section>
  );
}
