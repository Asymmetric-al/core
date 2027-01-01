"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { notFound } from "next/navigation";
import { useId, useRef, useState } from "react";

import { Fact } from "../../_lib/fact";
import { Moment } from "../../_lib/moment";
import { runDetached } from "../../_lib/route-guards";
import { isNoAccess } from "../field-accounts-api";
import { ProblemSummary } from "../problem-summary";
import { ReadProblem } from "../read-problem";
import { ADD_TITLES, useAddDialog } from "./add-dialog";
import { emptyList, resultOf, scopeName } from "./check-words";
import { ACCOUNT_CHECKS_QUERY_KEY, useAccountChecks } from "./checks-api";
import { EarlierProblem, OpenProblem } from "./problem-item";
import { ProblemList } from "./problem-list";

import type {
  IntegrityCase,
  IntegrityScope,
} from "@asym/api/field-accounts/checks/answer";

const scopeOf = (
  scopes: readonly IntegrityScope[],
  { legalEntityId, currency }: IntegrityCase,
) =>
  scopes.find(
    (scope) =>
      scope.legalEntityId === legalEntityId && scope.currency === currency,
  );

function Loading({ words }: { words: string }) {
  return (
    <div role="status" className="w-full">
      <span className="sr-only">{words}</span>
      <Skeleton className="h-48 rounded-lg" />
    </div>
  );
}

function LastChecks({ scopes }: { scopes: readonly IntegrityScope[] }) {
  const id = useId();

  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <h2 id={id} className="text-lg font-semibold tracking-tight">
        Last checks
      </h2>
      <dl className="flex max-w-prose flex-col gap-3 text-sm">
        {scopes.map((scope) => (
          <Fact
            key={`${scope.legalEntityId}/${scope.currency}`}
            term={scopeName(scope)}
          >
            {resultOf(scope)}
            {scope.checkedAt ? (
              <>
                {" "}
                Last checked: <Moment at={scope.checkedAt} />.
              </>
            ) : null}
          </Fact>
        ))}
      </dl>
    </section>
  );
}

function EarlierList({
  scopes,
  labelledBy,
}: {
  scopes: readonly IntegrityScope[];
  labelledBy: string;
}) {
  const reading = useAccountChecks("cleared");

  if (reading.isLoadingError) {
    return (
      <ReadProblem
        title="The earlier problems couldn’t load"
        description="Check your connection, then use Refresh to try again."
      />
    );
  }

  if (!reading.data) {
    return reading.isPaused ? null : (
      <Loading words="Loading the earlier problems" />
    );
  }

  return (
    <ProblemList
      reading={reading}
      labelledBy={labelledBy}
      none="No problem has been solved yet."
    >
      {(problem) => (
        <EarlierProblem
          key={problem.id}
          problem={problem}
          scope={scopeOf(scopes, problem)}
        />
      )}
    </ProblemList>
  );
}

function EarlierProblems({ scopes }: { scopes: readonly IntegrityScope[] }) {
  const id = useId();
  const [open, setOpen] = useState(false);

  return (
    <section aria-labelledby={id} className="w-full min-w-0">
      <Collapsible open={open} onOpenChange={setOpen}>
        <h2 id={id}>
          <CollapsibleTrigger
            render={
              <Button variant="outline" size="sm">
                Earlier problems
                {open ? (
                  <ChevronUp aria-hidden="true" />
                ) : (
                  <ChevronDown aria-hidden="true" />
                )}
              </Button>
            }
          />
        </h2>
        <CollapsibleContent>
          <div className="flex flex-col items-start gap-3 pt-3">
            <EarlierList scopes={scopes} labelledBy={id} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}

function AccountChecks({ mayAdd }: { mayAdd: boolean }) {
  const queryClient = useQueryClient();
  const openId = useId();
  const notice = useRef<HTMLParagraphElement>(null);
  const problem = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState({ words: "", count: 0 });
  const [refusal, setRefusal] = useState<Error | null>(null);
  const reading = useAccountChecks("open");
  const isFetching = useIsFetching({ queryKey: ACCOUNT_CHECKS_QUERY_KEY }) > 0;

  const say = (words: string) => {
    setRefusal(null);
    setSaid(({ count }) => ({ words, count: count + 1 }));
  };

  const { ask, dialog } = useAddDialog({
    notice,
    problem,
    onAsk: () => say(""),
    onAdded: say,
    onRefused: setRefusal,
  });

  if (isNoAccess(reading.error)) {
    notFound();
  }

  const scopes = reading.data?.pages[0]?.scopes;
  const isOld = reading.isRefetchError;
  const onAdd = mayAdd && !reading.isPaused && !isOld ? ask : null;

  return (
    <PageShell
      title="Account checks"
      description="See what doesn’t add up in the field accounts, and who takes care of it."
      density="compact"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            say("");
            runDetached(
              queryClient.invalidateQueries({
                queryKey: ACCOUNT_CHECKS_QUERY_KEY,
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
            Asym compares your gifts, the field accounts and the closed support
            cycles by itself. Refresh shows the latest result. It doesn’t start
            a check. Back to{" "}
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
          {reading.isPaused ? (
            <p role="status">Waiting for a connection.</p>
          ) : null}
        </div>
        <ProblemSummary ref={problem} failure={refusal} titles={ADD_TITLES} />
        {isOld && !reading.isPaused ? (
          <ReadProblem
            warning
            title="Couldn’t refresh the account checks"
            description="What you see may be out of date. Use Refresh to try again."
          />
        ) : null}
        {reading.isLoadingError ? (
          <ReadProblem
            title="The account checks couldn’t load"
            description="Check your connection, then use Refresh to try again."
          />
        ) : null}
        {reading.isPending && !reading.isPaused ? (
          <Loading words="Loading the account checks" />
        ) : null}
        {scopes?.length === 0 ? (
          <p className="max-w-prose text-sm">
            Field Accounts haven’t started for any legal entity that you can
            see. The checks begin when they do.
          </p>
        ) : null}
        {scopes && scopes.length > 0 ? (
          <>
            <LastChecks scopes={scopes} />
            <section
              aria-labelledby={openId}
              className="flex w-full min-w-0 flex-col items-start gap-3"
            >
              <h2 id={openId} className="text-lg font-semibold tracking-tight">
                Open problems
              </h2>
              <ProblemList
                reading={reading}
                labelledBy={openId}
                none={emptyList(scopes)}
              >
                {(one) => (
                  <OpenProblem
                    key={one.id}
                    problem={one}
                    scope={scopeOf(scopes, one)}
                    mayAdd={mayAdd}
                    onAdd={onAdd}
                  />
                )}
              </ProblemList>
            </section>
            <EarlierProblems scopes={scopes} />
          </>
        ) : null}
      </div>
      {dialog}
    </PageShell>
  );
}

export default function AccountChecksPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("field_accounts.view_integrity")) {
    notFound();
  }

  return (
    <AccountChecks
      mayAdd={capabilities.includes("field_accounts.repair_integrity")}
    />
  );
}
