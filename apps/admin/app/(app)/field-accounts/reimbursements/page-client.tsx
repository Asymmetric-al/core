"use client";

import { PACKAGE_AMOUNTS_LIMIT } from "@asym/api/field-accounts/reimbursements/answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Button } from "@asym/ui/components/shadcn/button";
import { FieldError } from "@asym/ui/components/shadcn/field";
import { ItemGroup } from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { notFound } from "next/navigation";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";
import { isNoAccess } from "../field-accounts-api";
import { ProblemSummary } from "../problem-summary";
import { ReadProblem } from "../read-problem";
import { useShowMore } from "../show-more";
import { AmountItem } from "./amount-item";
import { PaymentPackageItem } from "./payment-package";
import { useRecordDialog } from "./record-dialog";
import { money } from "./reimbursement-words";
import {
  REIMBURSEMENTS_QUERY_KEY,
  preparePackage,
  usePaymentPackages,
  useReimbursements,
  useSaving,
} from "./reimbursements-api";

import type { PackageChoice } from "./reimbursements-api";
import type {
  PackageSaved,
  Reimbursement,
} from "@asym/api/field-accounts/reimbursements/answer";

type SectionQuery = Pick<
  ReturnType<typeof useReimbursements>,
  | "hasNextPage"
  | "isFetchNextPageError"
  | "isFetching"
  | "isLoadingError"
  | "isPaused"
  | "isPending"
> & {
  fetchNextPage: (options: {
    cancelRefetch: boolean;
  }) => Promise<{ isSuccess: boolean }>;
};

function Section({
  title,
  description,
  query,
  shown,
  empty,
  children,
  below,
}: {
  title: string;
  description: string;
  query: SectionQuery;
  shown: number;
  empty: string;
  children: ReactNode;
  below?: ReactNode;
}) {
  const headingId = useId();
  const items = useRef<HTMLDivElement>(null);

  const showMore = useShowMore(items, shown, async () => {
    const more = await query.fetchNextPage({ cancelRefetch: false });

    return more.isSuccess;
  });

  return (
    <section
      aria-labelledby={headingId}
      className="flex w-full flex-col items-start gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-lg font-semibold tracking-tight">
          {title}
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          {description}
        </p>
      </div>
      {query.isPending && !query.isPaused ? (
        <div role="status" className="w-full">
          <span className="sr-only">Loading</span>
          <Skeleton className="h-24 rounded-lg" />
        </div>
      ) : null}
      {query.isLoadingError ? (
        <ReadProblem
          title="This part couldn’t load"
          description="Check your connection, then use Refresh to try again."
        />
      ) : null}
      {!query.isPending && !query.isLoadingError && shown === 0 ? (
        <p className="text-sm">{empty}</p>
      ) : null}
      {shown > 0 ? (
        <ItemGroup ref={items} aria-labelledby={headingId} className="gap-2">
          {children}
        </ItemGroup>
      ) : null}
      {query.isFetchNextPageError ? (
        <ReadProblem
          title="The next ones couldn’t load"
          description="Check your connection, then show more again."
        />
      ) : null}
      {query.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          disabled={query.isFetching}
          focusableWhenDisabled
          aria-describedby={headingId}
          onClick={() => runDetached(showMore())}
        >
          Show more
        </Button>
      ) : null}
      {below}
    </section>
  );
}

function choiceProblem(picked: readonly Reimbursement[]) {
  const [first] = picked;

  if (!first) {
    return "Choose at least one expense.";
  }

  if (picked.length > PACKAGE_AMOUNTS_LIMIT) {
    return `Choose at most ${PACKAGE_AMOUNTS_LIMIT} expenses for one package.`;
  }

  return picked.every(
    ({ legalEntityId, currency }) =>
      legalEntityId === first.legalEntityId && currency === first.currency,
  )
    ? null
    : "One package is for one legal entity and one currency. Choose expenses that match.";
}

function PreparePackage({
  picked,
  onSaved,
}: {
  picked: readonly Reimbursement[];
  onSaved: (words: string) => void;
}) {
  const problemId = useId();
  const [checked, setChecked] = useState(false);
  const saving = useSaving<PackageChoice, PackageSaved>(preparePackage);
  const problem = choiceProblem(picked);
  const [first] = picked;

  const prepare = () => {
    if (problem !== null || !first) {
      setChecked(true);

      return;
    }

    setChecked(false);
    saving.send(
      {
        legalEntityId: first.legalEntityId,
        amountIds: picked.map(({ amountId }) => amountId),
      },
      {
        onSaved: ({ outcome }) =>
          onSaved(
            outcome === "already_prepared"
              ? "This package was prepared before. You find it under Payment packages."
              : "The payment package is prepared. You find it under Payment packages.",
          ),
      },
    );
  };

  return (
    <div className="flex flex-col items-start gap-2">
      <ProblemSummary failure={saving.error} />
      <p role="status" className="text-sm">
        {first && problem === null
          ? `${picked.length === 1 ? "1 expense" : `${picked.length} expenses`} chosen, ${money(
              picked.reduce((sum, { owedMinor }) => sum + owedMinor, 0),
              first.currency,
            )}.`
          : null}
      </p>
      {checked && problem !== null ? (
        <FieldError id={problemId}>{problem}</FieldError>
      ) : null}
      <Button
        size="sm"
        disabled={saving.isPending}
        focusableWhenDisabled
        aria-describedby={checked && problem !== null ? problemId : undefined}
        onClick={prepare}
      >
        {saving.isPending ? "Preparing…" : "Prepare payment package"}
      </Button>
    </div>
  );
}

const amountsOf = ({ data }: ReturnType<typeof useReimbursements>) =>
  data?.pages.flatMap((page) => page.amounts) ?? [];

function Reimbursements() {
  const queryClient = useQueryClient();
  const notice = useRef<HTMLParagraphElement>(null);
  const [said, setSaid] = useState({ words: "", count: 0 });
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const attention = useReimbursements("attention");
  const ready = useReimbursements("ready");
  const waiting = useReimbursements("waiting");
  const recorded = useReimbursements("recorded");
  const packages = usePaymentPackages();
  const queries = [attention, ready, waiting, recorded, packages];
  const isFetching = useIsFetching({ queryKey: REIMBURSEMENTS_QUERY_KEY }) > 0;
  const isPaused = queries.some((query) => query.isPaused);
  const isOld = queries.some((query) => query.isRefetchError);
  const held = isPaused || isOld;

  const say = (words: string) =>
    setSaid(({ count }) => ({ words, count: count + 1 }));

  const inAttention = amountsOf(attention);
  const isReady = amountsOf(ready);
  const isWaiting = amountsOf(waiting);
  const isRecorded = amountsOf(recorded);
  const prepared = packages.data?.pages.flatMap((page) => page.packages) ?? [];
  const canChoose = !held && isReady.some(({ isYou }) => !isYou);

  const { ask, dialog } = useRecordDialog(notice, say);
  const onAsk = held ? null : ask;

  if (queries.some(({ error }) => isNoAccess(error))) {
    notFound();
  }

  const choose = (amountId: string, isChosen: boolean) =>
    setChosen((before) => {
      const next = new Set(before);

      if (isChosen) {
        next.add(amountId);
      } else {
        next.delete(amountId);
      }

      return next;
    });

  return (
    <PageShell
      title="Reimbursements"
      description="What your organization owes people for approved expenses."
      density="compact"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setSaid(({ count }) => ({ words: "", count }));
            runDetached(
              queryClient.invalidateQueries({
                queryKey: REIMBURSEMENTS_QUERY_KEY,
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
            Asym doesn’t send money. Prepare a package here, have it paid
            outside Asym the way you do now, and record what happened. Back to{" "}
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
          {isPaused ? <p role="status">Waiting for a connection.</p> : null}
        </div>
        {isOld && !isPaused ? (
          <ReadProblem
            warning
            title="Couldn’t refresh the reimbursements"
            description="What you see may be out of date. Use Refresh before you record anything."
          />
        ) : null}
        <Section
          title="Needs attention"
          description="Money that came back, or more than was owed was paid."
          query={attention}
          shown={inAttention.length}
          empty="Nothing needs attention."
        >
          {inAttention.map((amount) => (
            <AmountItem key={amount.amountId} amount={amount} onAsk={onAsk} />
          ))}
        </Section>
        <Section
          title="Ready for external processing"
          description="Approved, and not handed over yet. Choose the expenses to hand over together. An approval can’t be taken back yet, so don’t hand over an amount that your organization’s card already paid."
          query={ready}
          shown={isReady.length}
          empty="Nothing is ready."
          below={
            canChoose ? (
              <PreparePackage
                picked={isReady.filter(({ amountId }) => chosen.has(amountId))}
                onSaved={(words) => {
                  setChosen(new Set());
                  say(words);
                  notice.current?.focus();
                }}
              />
            ) : null
          }
        >
          {isReady.map((amount) => (
            <AmountItem
              key={amount.amountId}
              amount={amount}
              chosen={chosen.has(amount.amountId)}
              onChoose={
                held
                  ? undefined
                  : (isChosen) => choose(amount.amountId, isChosen)
              }
            />
          ))}
        </Section>
        <Section
          title="Payment packages"
          description="Prepared, and not handed over yet."
          query={packages}
          shown={prepared.length}
          empty="No package is waiting to be handed over."
        >
          {prepared.map((one) => (
            <PaymentPackageItem
              key={one.packageId}
              chosen={one}
              onAsk={onAsk}
            />
          ))}
        </Section>
        <Section
          title="Waiting on external process"
          description="Handed over outside Asym. A handoff doesn’t prove a payment: record the payment when your bank or payment company shows it."
          query={waiting}
          shown={isWaiting.length}
          empty="Nothing is waiting."
        >
          {isWaiting.map((amount) => (
            <AmountItem key={amount.amountId} amount={amount} onAsk={onAsk} />
          ))}
        </Section>
        <Section
          title="Payment evidence received"
          description="Finance recorded a payment of the whole amount."
          query={recorded}
          shown={isRecorded.length}
          empty="Nothing is recorded yet."
        >
          {isRecorded.map((amount) => (
            <AmountItem key={amount.amountId} amount={amount} onAsk={onAsk} />
          ))}
        </Section>
      </div>
      {dialog}
    </PageShell>
  );
}

export default function ReimbursementsPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("expenses.reimburse")) {
    notFound();
  }

  return <Reimbursements />;
}
