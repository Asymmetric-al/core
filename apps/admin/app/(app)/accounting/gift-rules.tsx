"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CircleCheck, CircleDashed } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  ACCOUNTING_QUERY_KEY,
  confirmAccountingPolicy,
  loadPostingSetup,
  policyQueryKey,
} from "./accounting-api";
import { costFundProblem } from "./cost-rule-words";
import { GiftRulesForm } from "./gift-rules-form";
import {
  ANSWERS,
  CHOICES,
  CHOICE_WORDS,
  newerRulesInWords,
} from "./gift-rules-words";
import { Moment } from "./moment";
import { NativeAnswers, NotCovered, RuleList } from "./rule-list";
import { SECTIONS } from "./section-ids";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import { POLICY_CHANGED } from "@asym/api/admin/accounting/answer";
import type { Confirmation } from "./gift-rules-form";
import type {
  CostFund,
  PolicyConfirmed,
  PolicyVersion,
  PostingSetup,
  PostingSetupAnswer,
} from "@asym/api/admin/accounting/answer";

const CURRENT = policyQueryKey(null);

export function VersionLine({
  version,
}: {
  version: Pick<PolicyVersion, "version" | "effectiveFrom" | "confirmedByName">;
}) {
  return (
    <>
      Version {version.version}, confirmed <Moment at={version.effectiveFrom} />
      {version.confirmedByName ? ` by ${version.confirmedByName}` : null}
    </>
  );
}

export function WhyItChanged({
  version,
}: {
  version: Pick<PolicyVersion, "reason">;
}) {
  return version.reason ? (
    <p className="text-muted-foreground wrap-anywhere">
      Why it changed: {version.reason}
    </p>
  ) : null;
}

function EarlierVersions({
  versions,
  costFunds,
}: {
  versions: readonly PolicyVersion[];
  costFunds: readonly CostFund[];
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
            {CHOICES.map((choice) => (
              <p key={choice} className="text-muted-foreground">
                {CHOICE_WORDS[choice].title}:{" "}
                {ANSWERS[version.choices[choice]].title}
              </p>
            ))}
            {version.choices.nativeBooks ? (
              <details className="text-muted-foreground">
                <summary className="cursor-pointer">
                  Answers for books kept in Asym
                </summary>
                <div className="pt-2 pl-4">
                  <NativeAnswers
                    choices={version.choices.nativeBooks}
                    costFunds={costFunds}
                  />
                </div>
              </details>
            ) : null}
            <WhyItChanged version={version} />
          </li>
        ))}
      </ol>
    </section>
  );
}

type Fate = "stored" | "overtaken" | "unknown";

function fateOf(
  { command }: Confirmation,
  versions: readonly PolicyVersion[],
): Fate {
  const next = versions.find(
    ({ version }) => version === command.expectedVersion + 1,
  );

  if (!next) {
    return "unknown";
  }

  return next.contentSha256 === command.contentSha256 &&
    next.reason === command.reason
    ? "stored"
    : "overtaken";
}

function ConfirmProblem({ error, fate }: { error: Error; fate: Fate }) {
  const unanswered = isUnknownOutcome(error);

  if (unanswered && fate === "stored") {
    return null;
  }

  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {unanswered && fate === "unknown"
          ? "We don’t know if the rules were confirmed"
          : "The rules weren’t confirmed"}
      </AlertTitle>
      <AlertDescription>
        {unanswered && fate === "overtaken" ? POLICY_CHANGED : error.message}
      </AlertDescription>
    </Alert>
  );
}

const withVersion =
  (
    { command, rules }: Confirmation,
    { version, effectiveFrom }: PolicyConfirmed,
  ) =>
  (answer: PostingSetupAnswer | undefined) =>
    answer?.state === "found" && answer.setup.version < version
      ? {
          ...answer,
          setup: {
            ...answer.setup,
            version,
            proposed: rules,
            versions: [
              {
                ...rules,
                version,
                effectiveFrom,
                reason: command.reason,
                confirmedByName: null,
              },
              ...answer.setup.versions,
            ],
          },
        }
      : answer;

function useConfirmRules(
  heading: RefObject<HTMLHeadingElement | null>,
  onConfirmed: () => void,
) {
  const queryClient = useQueryClient();
  const attempt = useRef({ id: "", content: "" });
  const [fateAtReread, setFateAtReread] = useState<Fate>("unknown");

  const finish = () => {
    onConfirmed();
    heading.current?.focus();
  };

  const confirm = useMutation({
    mutationFn: ({ command }: Confirmation) => {
      const content = JSON.stringify(command);

      if (attempt.current.content !== content) {
        attempt.current = { id: crypto.randomUUID(), content };
      }

      return confirmAccountingPolicy({
        ...command,
        commandId: attempt.current.id,
      });
    },
    onSuccess: async (confirmed, confirmation) => {
      queryClient.setQueryData<PostingSetupAnswer>(
        CURRENT,
        withVersion(confirmation, confirmed),
      );
      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
      finish();
    },
    onError: async (error, confirmation) => {
      if (!isUnknownOutcome(error)) {
        attempt.current = { id: "", content: "" };
      }

      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });

      const latest = queryClient.getQueryData<PostingSetupAnswer>(CURRENT);

      const fate =
        latest?.state === "found"
          ? fateOf(confirmation, latest.setup.versions)
          : "unknown";

      setFateAtReread(fate);

      if (isUnknownOutcome(error) && fate === "stored") {
        finish();
      }
    },
  });

  return { confirm, fateAtReread };
}

function Rules({
  setup,
  canConfirm,
  heading,
}: {
  setup: PostingSetup;
  canConfirm: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const [editing, setEditing] = useState(setup.version === 0);

  const { confirm, fateAtReread } = useConfirmRules(heading, () =>
    setEditing(false),
  );

  const [inForce, ...earlier] = setup.versions;
  const asksNative = setup.proposed.choices.nativeBooks !== undefined;

  const fateNow =
    confirm.variables === undefined
      ? "unknown"
      : fateOf(confirm.variables, setup.versions);

  const open = canConfirm && (editing || !inForce) && fateNow !== "stored";
  const newer = inForce ? newerRulesInWords(inForce, setup.proposed) : [];

  const noFund =
    asksNative && inForce?.choices.nativeBooks
      ? costFundProblem(inForce.choices.nativeBooks, setup.costFunds)
      : null;

  const problem = confirm.error ? (
    <ConfirmProblem
      error={confirm.error}
      fate={fateNow === "unknown" ? fateAtReread : fateNow}
    />
  ) : null;

  return (
    <div className="flex flex-col gap-6">
      {inForce ? (
        <div className="flex flex-col gap-0.5 text-sm">
          <p className="wrap-anywhere">
            <VersionLine version={inForce} />
          </p>
          <WhyItChanged version={inForce} />
        </div>
      ) : null}
      {open ? (
        <GiftRulesForm
          key={String(asksNative)}
          setup={setup}
          pending={confirm.isPending}
          onConfirm={(confirmation) => confirm.mutate(confirmation)}
          onCancel={
            inForce
              ? () => {
                  confirm.reset();
                  setEditing(false);
                  heading.current?.focus();
                }
              : null
          }
        >
          {problem}
        </GiftRulesForm>
      ) : (
        <>
          {problem}
          {inForce && asksNative && !inForce.choices.nativeBooks ? (
            <Alert role="note" variant="warning">
              <AlertCircle aria-hidden="true" />
              <AlertTitle>More answers are needed</AlertTitle>
              <AlertDescription>
                These rules cover your gifts only. Change them to answer the
                questions about books kept in Asym.
              </AlertDescription>
            </Alert>
          ) : null}
          {noFund ? (
            <Alert role="note" variant="warning">
              <AlertCircle aria-hidden="true" />
              <AlertTitle>Choose a fund for processing fees</AlertTitle>
              <AlertDescription>{noFund}</AlertDescription>
            </Alert>
          ) : null}
          {newer.length > 0 ? (
            <Alert role="note" variant="warning">
              <AlertCircle aria-hidden="true" />
              <AlertTitle>There are newer rules</AlertTitle>
              <AlertDescription>
                {newer.map((words) => (
                  <p key={words}>{words}</p>
                ))}
                {canConfirm ? <p>Change your rules to confirm this.</p> : null}
              </AlertDescription>
            </Alert>
          ) : null}
          <RuleList
            current
            rules={inForce ?? setup.proposed}
            costFunds={setup.costFunds}
            title={inForce ? "Your rules" : "Suggested rules"}
          />
          <NotCovered rules={inForce ?? setup.proposed} inAsym={asksNative} />
          {canConfirm ? (
            <Button
              variant="outline"
              className="self-start"
              onClick={() => {
                confirm.reset();
                setEditing(true);
              }}
            >
              Change rules
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">
              Finance staff and administrators of this organization can{" "}
              {inForce ? "change" : "confirm"} these rules.
            </p>
          )}
        </>
      )}
      <EarlierVersions versions={earlier} costFunds={setup.costFunds} />
    </div>
  );
}

export function GiftRules({ canConfirm }: { canConfirm: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (window.location.hash === `#${SECTIONS.giftRules}`) {
      heading.current?.focus();
    }
  }, []);

  const policy = useQuery({
    queryKey: CURRENT,
    queryFn: ({ signal }) => loadPostingSetup(null, signal),
    retry: false,
  });

  const { data } = policy;

  if (data && data.state !== "found") {
    return null;
  }

  const confirmed = data ? data.setup.version > 0 : null;

  return (
    <section
      aria-labelledby={SECTIONS.giftRules}
      aria-busy={policy.isPending}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            id={SECTIONS.giftRules}
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold tracking-tight outline-none"
          >
            How your books record gifts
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
          Review these rules with your accountant. Confirming them doesn’t add
          anything to your books or change any gift.
        </p>
      </div>
      {policy.isError ? (
        <Alert variant={data ? "warning" : "destructive"}>
          <AlertCircle aria-hidden="true" />
          <AlertTitle>
            {data
              ? "These rules may be out of date"
              : "The rules couldn’t load"}
          </AlertTitle>
          <AlertDescription>
            <Button
              variant="outline"
              size="sm"
              onClick={() => runDetached(policy.refetch())}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {data ? (
        <Rules setup={data.setup} canConfirm={canConfirm} heading={heading} />
      ) : null}
      {policy.isPending ? <Skeleton className="h-72 rounded-lg" /> : null}
    </section>
  );
}
