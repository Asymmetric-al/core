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
import { useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  ACCOUNTING_QUERY_KEY,
  confirmAccountingPolicy,
  loadPostingSetup,
  policyQueryKey,
} from "./accounting-api";
import { GiftRulesForm } from "./gift-rules-form";
import {
  ANSWERS,
  CHOICES,
  CHOICE_WORDS,
  NOT_COVERED,
} from "./gift-rules-words";
import { Moment } from "./moment";
import { RuleList } from "./rule-list";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import type { Confirmation } from "./gift-rules-form";
import type {
  PolicyConfirmed,
  PolicyRules,
  PolicyVersion,
  PostingSetup,
  PostingSetupAnswer,
} from "@asym/api/admin/accounting/answer";

const CURRENT = policyQueryKey(null);

function NotCovered({ rules }: { rules: PolicyRules }) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium">
        Not covered yet
      </h3>
      <p className="text-sm text-muted-foreground">
        Asym has no rule for these yet, so keep recording them the way you do
        today. The date for refunds and disputes isn’t decided yet either.
      </p>
      <ul className="list-disc gap-x-8 pl-5 text-sm sm:columns-2">
        {rules.notCovered.map((name) => (
          <li key={name}>{NOT_COVERED[name]}</li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">
        Gifts you only recorded in Asym, and received somewhere else, are never
        added to your books.
      </p>
    </section>
  );
}

function VersionLine({ version }: { version: PolicyVersion }) {
  return (
    <>
      Version {version.version}, confirmed <Moment at={version.effectiveFrom} />
      {version.confirmedByName ? ` by ${version.confirmedByName}` : null}
    </>
  );
}

function EarlierVersions({ versions }: { versions: readonly PolicyVersion[] }) {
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
            {version.reason ? (
              <p className="text-muted-foreground wrap-anywhere">
                Why it changed: {version.reason}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

function ConfirmProblem({ error }: { error: Error }) {
  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {isUnknownOutcome(error)
          ? "We don’t know if the rules were confirmed"
          : "The rules weren’t confirmed"}
      </AlertTitle>
      <AlertDescription>{error.message}</AlertDescription>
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

  const finish = () => {
    onConfirmed();
    heading.current?.focus();
  };

  return useMutation({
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
    onError: async (error, { command }) => {
      if (!isUnknownOutcome(error)) {
        attempt.current = { id: "", content: "" };
      }

      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });

      const latest = queryClient.getQueryData<PostingSetupAnswer>(CURRENT);

      if (
        isUnknownOutcome(error) &&
        latest?.state === "found" &&
        latest.setup.version > command.expectedVersion
      ) {
        finish();
      }
    },
  });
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
  const [editing, setEditing] = useState(false);
  const confirm = useConfirmRules(heading, () => setEditing(false));
  const [inForce, ...earlier] = setup.versions;
  const open = canConfirm && (editing || !inForce);

  const problem =
    confirm.error &&
    (confirm.variables?.command.expectedVersion === setup.version ||
      !isUnknownOutcome(confirm.error)) ? (
      <ConfirmProblem error={confirm.error} />
    ) : null;

  return (
    <div className="flex flex-col gap-6">
      {inForce ? (
        <p className="text-sm wrap-anywhere">
          <VersionLine version={inForce} />
        </p>
      ) : null}
      {open ? (
        <GiftRulesForm
          key={setup.version}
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
          <RuleList
            rules={inForce ?? setup.proposed}
            title={inForce ? "Your rules" : "Suggested rules"}
          />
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
      <NotCovered rules={inForce ?? setup.proposed} />
      <EarlierVersions versions={earlier} />
    </div>
  );
}

export function GiftRules({ canConfirm }: { canConfirm: boolean }) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);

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
      aria-labelledby={headingId}
      aria-busy={policy.isPending}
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
