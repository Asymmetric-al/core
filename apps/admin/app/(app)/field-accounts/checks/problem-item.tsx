"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button } from "@asym/ui/components/shadcn/button";
import { Item, ItemContent, ItemTitle } from "@asym/ui/components/shadcn/item";
import { useId } from "react";
import type { ReactNode } from "react";

import { Fact } from "../../_lib/fact";
import { Moment, useDayName } from "../../_lib/moment";
import { affectsOnlyNotes, careOf, endingOf, wordsOf } from "./check-words";

import type {
  IntegrityCase,
  IntegrityScope,
} from "@asym/api/field-accounts/checks/answer";

export type AskToAdd = (
  problem: IntegrityCase,
  opener: HTMLButtonElement,
) => void;

export function Balances({
  accounts: { count, labels },
}: {
  accounts: NonNullable<IntegrityCase["accounts"]>;
}) {
  const names = [...new Set(labels)];
  const more = count - names.length;

  return (
    <>
      {count === 1
        ? "balance of "
        : `balances of ${count.toLocaleString("en-US")} field accounts: `}
      {names.map((name, place) => (
        <span key={name}>
          {place > 0 ? ", " : null}
          <bdi>{name}</bdi>
        </span>
      ))}
      {more > 0 ? ` and ${more.toLocaleString("en-US")} more` : null}
    </>
  );
}

function Affected({
  problem,
  scope,
}: {
  problem: IntegrityCase;
  scope: IntegrityScope | undefined;
}) {
  const { accounts, cycle, currency } = problem;

  if (affectsOnlyNotes(problem)) {
    return "Nothing in the accounts.";
  }

  if (cycle) {
    return `Support cycle ${cycle.number} and the ones after it.`;
  }

  if (accounts) {
    return (
      <>
        The support <Balances accounts={accounts} />.
      </>
    );
  }

  return (
    <>
      Every field account
      {scope ? (
        <>
          {" "}
          of <bdi>{scope.legalEntityName}</bdi>
        </>
      ) : null}{" "}
      in {currency.toUpperCase()}.
    </>
  );
}

function GiftLink({ gift }: { gift: IntegrityCase["gift"] }) {
  const dayName = useDayName();

  return gift?.contributionId ? (
    <>
      {" "}
      <Link
        href={`/contributions/${gift.contributionId}`}
        className="underline underline-offset-4"
      >
        Open the gift of {dayName(gift.givenOn)}
      </Link>
    </>
  ) : null;
}

function Problem({
  title,
  children,
  anchor,
}: {
  title: string;
  children: ReactNode;
  anchor?: string;
}) {
  const id = useId();

  return (
    <Item
      id={anchor}
      variant="outline"
      role="listitem"
      tabIndex={-1}
      aria-labelledby={id}
    >
      <ItemContent className="min-w-0 items-start gap-3">
        <ItemTitle>
          <h3 id={id} className="wrap-anywhere">
            {title}
          </h3>
        </ItemTitle>
        {children}
      </ItemContent>
    </Item>
  );
}

function Reference({ id }: { id: string }) {
  return (
    <Fact term="Reference">
      <span className="font-mono text-xs">{id}</span>
    </Fact>
  );
}

export function OpenProblem({
  problem,
  scope,
  mayAdd,
  onAdd,
}: {
  problem: IntegrityCase;
  scope: IntegrityScope | undefined;
  mayAdd: boolean;
  onAdd: AskToAdd | null;
}) {
  const words = wordsOf(problem);
  const { next, owner } = careOf(problem, mayAdd);
  const title = words.title(problem, useDayName());

  return (
    <Problem
      title={title}
      anchor={
        problem.cause === "entries_changed"
          ? `entries_changed-${problem.legalEntityId}-${problem.currency}`
          : undefined
      }
    >
      <p className="max-w-prose">{words.happened}</p>
      {problem.recurrence > 1 ? (
        <p className="font-medium">This was solved before, and it’s back.</p>
      ) : null}
      <dl className="flex max-w-prose flex-col gap-3">
        <Fact term="What it affects">
          <Affected problem={problem} scope={scope} />
          {words.holds ? ` ${words.holds}` : null}
        </Fact>
        <Fact term="Why it matters">{words.matters}</Fact>
        <Fact term="What to do next">
          {next}
          <GiftLink gift={problem.gift} />
        </Fact>
        <Fact term="Who takes care of it">{owner}</Fact>
      </dl>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <Fact term="Found">
          <Moment at={problem.openedAt} />
        </Fact>
        {scope?.checkedAt ? (
          <Fact term="Last checked">
            <Moment at={scope.checkedAt} />
          </Fact>
        ) : null}
        <Reference id={problem.id} />
      </dl>
      {problem.repairable && onAdd ? (
        <Button
          variant={problem.automatic ? "outline" : "default"}
          size="sm"
          onClick={({ currentTarget }) => onAdd(problem, currentTarget)}
        >
          Add what’s missing
          <span className="sr-only">, {title}</span>
        </Button>
      ) : null}
    </Problem>
  );
}

export function EarlierProblem({
  problem,
  scope,
}: {
  problem: IntegrityCase;
  scope: IntegrityScope | undefined;
}) {
  return (
    <Problem title={wordsOf(problem).title(problem, useDayName())}>
      <dl className="flex max-w-prose flex-col gap-3">
        <Fact term="What it affected">
          <Affected problem={problem} scope={scope} />
          <GiftLink gift={problem.gift} />
        </Fact>
        <Fact term="How it ended">{endingOf(problem)}</Fact>
      </dl>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <Fact term="Found">
          <Moment at={problem.openedAt} />
        </Fact>
        <Fact term="Ended">
          <Moment at={problem.changedAt} />
        </Fact>
        <Reference id={problem.id} />
      </dl>
    </Problem>
  );
}
