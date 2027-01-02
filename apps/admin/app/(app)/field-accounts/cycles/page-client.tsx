"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Button } from "@asym/ui/components/shadcn/button";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { notFound } from "next/navigation";
import { useId, useRef, useState } from "react";

import { runDetached } from "../../_lib/route-guards";
import { isNoAccess } from "../field-accounts-api";
import { ProblemSummary } from "../problem-summary";
import { ReadProblem } from "../read-problem";
import { CadenceChoice } from "./cadence-choice";
import { CLOSE_TITLES, useCloseDialog } from "./close-dialog";
import { ClosedCycles } from "./closed-cycles";
import { scopeName } from "./cycle-words";
import { SUPPORT_CYCLES_QUERY_KEY, useSupportCycles } from "./cycles-api";
import { OpenCycle } from "./open-cycle";

import type { ScopeChoice } from "./cycles-api";
import type { SupportCycleScope } from "@asym/api/field-accounts/cycles/answer";

const keyOf = ({ legalEntityId, currency }: ScopeChoice) =>
  `${legalEntityId}/${currency}`;

function ScopeSelect({
  scopes,
  chosen,
  onChoose,
}: {
  scopes: readonly SupportCycleScope[];
  chosen: ScopeChoice;
  onChoose: (scope: SupportCycleScope) => void;
}) {
  const id = useId();

  const items = scopes.map((scope) => ({
    value: keyOf(scope),
    label: scopeName(scope),
  }));

  return (
    <div className="w-full sm:max-w-sm">
      <Field>
        <FieldLabel htmlFor={id}>Legal entity and currency</FieldLabel>
        <Select
          value={keyOf(chosen)}
          items={items}
          onValueChange={(next) => {
            const scope = scopes.find((one) => keyOf(one) === next);

            if (scope) {
              onChoose(scope);
            }
          }}
        >
          <SelectTrigger id={id} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </div>
  );
}

function Loading() {
  return (
    <div role="status" className="w-full">
      <span className="sr-only">Loading the support cycles</span>
      <Skeleton className="h-72 rounded-lg" />
    </div>
  );
}

function SupportCycles() {
  const queryClient = useQueryClient();
  const notice = useRef<HTMLParagraphElement>(null);
  const problem = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState({ words: "", count: 0 });
  const [chosen, setChosen] = useState<ScopeChoice | null>(null);
  const [refusal, setRefusal] = useState<Error | null>(null);
  const [closedReview, setClosedReview] = useState("");
  const query = useSupportCycles(chosen);
  const isFetching = useIsFetching({ queryKey: SUPPORT_CYCLES_QUERY_KEY }) > 0;

  const say = (words: string) => {
    setRefusal(null);
    setSaid(({ count }) => ({ words, count: count + 1 }));
  };

  const { ask, isClosing, dialog } = useCloseDialog({
    notice,
    problem,
    onAsk: () => say(""),
    onClosed: (words, reviewedSha256) => {
      setClosedReview(reviewedSha256);
      say(words);
    },
    onRefused: setRefusal,
  });

  if (isNoAccess(query.error)) {
    notFound();
  }

  const [first] = query.data?.pages ?? [];
  const isOld = query.isRefetchError;
  const held = query.isPaused || isOld;
  const shown = first && !query.isPlaceholderData ? first : null;

  return (
    <PageShell
      title="Support cycles"
      description="Lock the figures of a period for your statements and your bookkeeping."
      density="compact"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            say("");
            runDetached(
              queryClient.invalidateQueries({
                queryKey: SUPPORT_CYCLES_QUERY_KEY,
              }),
            );
          }}
          disabled={isFetching}
          focusableWhenDisabled
        >
          <RefreshCw aria-hidden="true" />
          Refresh
        </Button>
      }
    >
      <div className="flex max-w-3xl flex-col items-start gap-8">
        <div className="flex flex-col gap-2">
          <p className="max-w-prose text-sm">
            Gifts and gift reversals change a support balance at once, and they
            never wait for a cycle. Closing a cycle locks what the accounts held
            in that period. Back to{" "}
            <Link
              href="/field-accounts"
              className="underline underline-offset-4"
            >
              Field Accounts
            </Link>
            .
          </p>
          <p
            ref={notice}
            role="status"
            tabIndex={-1}
            className="text-sm font-medium wrap-anywhere outline-none"
          >
            <span key={said.count}>{said.words}</span>
          </p>
          {query.isPaused ? (
            <p role="status">Waiting for a connection.</p>
          ) : null}
        </div>
        <ProblemSummary ref={problem} failure={refusal} titles={CLOSE_TITLES} />
        {isOld && !query.isPaused ? (
          <ReadProblem
            warning
            title="Couldn’t refresh the support cycles"
            description="What you see may be out of date. Use Refresh before you close anything."
          />
        ) : null}
        {query.isLoadingError ? (
          <ReadProblem
            title="The support cycles couldn’t load"
            description="Check your connection, then use Refresh to try again."
          />
        ) : null}
        {first?.scope && first.scopes.length > 1 ? (
          <ScopeSelect
            scopes={first.scopes}
            chosen={chosen ?? first.scope}
            onChoose={(scope) => {
              say("");
              setChosen(scope);
            }}
          />
        ) : null}
        {!shown && !query.isLoadingError && !query.isPaused ? (
          <Loading />
        ) : null}
        {shown && !shown.scope ? (
          <p className="max-w-prose text-sm">
            No legal entity that you can see has a field account yet. A support
            cycle begins with the first one.
          </p>
        ) : null}
        {shown?.scope && shown.cycle ? (
          <OpenCycle
            scope={shown.scope}
            cycle={shown.cycle}
            isClosing={isClosing || shown.cycle.reviewedSha256 === closedReview}
            onAsk={held ? null : ask}
          />
        ) : null}
        {shown?.scope ? (
          <ClosedCycles
            key={keyOf(shown.scope)}
            scope={shown.scope}
            cycles={query.data?.pages.flatMap((page) => page.closed) ?? []}
            more={{
              has: query.hasNextPage,
              failed: query.isFetchNextPageError,
              isFetching: query.isFetching,
              read: async () =>
                (await query.fetchNextPage({ cancelRefetch: false })).isSuccess,
            }}
          />
        ) : null}
        {shown ? (
          <CadenceChoice
            current={shown.cadence}
            mayChange={!held}
            onSaved={(words) => {
              say(words);
              notice.current?.focus();
            }}
          />
        ) : null}
      </div>
      {dialog}
    </PageShell>
  );
}

export default function SupportCyclesPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("field_accounts.close_cycles")) {
    notFound();
  }

  return <SupportCycles />;
}
