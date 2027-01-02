"use client";

import { TERMS_CHANGED } from "@asym/api/admin/accounting/terms-answer";
import type {
  DonorTerms,
  DonorTermsSet,
} from "@asym/api/admin/accounting/terms-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CircleCheck } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { tellApart } from "../_lib/tell-apart";
import { isNotAllowed } from "./accounting-api";
import { TERMS_QUERY_KEY, loadDonorTerms } from "./donor-terms-api";
import { DonorTermsForm } from "./donor-terms-form";
import { DonorTermsItem } from "./donor-terms-item";
import {
  canBeDecided,
  fateOf,
  keyOf,
  nameInWords,
  scopeInWords,
  otherGiftsInWords,
  openTerms,
  termsFormWords,
  versionOf,
} from "./donor-terms-words";
import { Day } from "./moment";
import { OpenBadge } from "./open-badge";
import { PlacedGiftsSection } from "./placed-gifts";
import { openIn } from "./placed-gifts-words";
import { useDecideTerms } from "./use-donor-terms";
import { usePlacedFunds } from "./use-placed-gifts";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

const NOT_ALLOWED =
  "Your active assignment can’t do this. Ask an administrator of this organization.";

const MATCHING =
  "These terms now have a decision with the same answers, but we couldn’t tell whether it’s yours. Check it below.";

interface Open {
  key: string;
  version: number;
}

const focusOnArrival = (note: HTMLElement | null) => note?.focus();

function Problem({
  title,
  takesFocus,
  children,
}: {
  title: string;
  takesFocus: boolean;
  children: ReactNode;
}) {
  return (
    <Alert
      variant="destructive"
      ref={takesFocus ? focusOnArrival : undefined}
      tabIndex={-1}
    >
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

function Saved({ seen }: { seen: boolean }) {
  return (
    <Alert role="status">
      <CircleCheck aria-hidden="true" />
      <AlertTitle>Your decision is saved</AlertTitle>
      {seen ? null : (
        <AlertDescription>
          This page couldn’t load the change, so what you see below is older.
        </AlertDescription>
      )}
    </Alert>
  );
}

function SetList({
  title,
  sets,
  render,
}: {
  title: string;
  sets: readonly DonorTermsSet[];
  render: (set: DonorTermsSet) => ReactNode;
}) {
  const headingId = useId();

  return sets.length > 0 ? (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-sm font-medium">
        {title}
      </h3>
      <ul aria-labelledby={headingId} className="flex flex-col gap-3">
        {sets.map(render)}
      </ul>
    </section>
  ) : null;
}

function OtherGifts({ terms }: { terms: DonorTerms }) {
  return terms.otherWaiting.length > 0 ? (
    <div className="flex flex-col gap-1 text-sm">
      <p>{otherGiftsInWords(terms.otherWaiting)}</p>
      <p className="text-muted-foreground">
        Their fund became a missionary’s after the gift, so Asym can’t show its
        words here. They keep waiting: Asym has no way to decide them yet.
      </p>
    </div>
  ) : null;
}

function TermsContent({
  terms,
  canDecide,
  heading,
}: {
  terms: DonorTerms;
  canDecide: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const id = useId();
  const placed = usePlacedFunds();
  const [open, setOpen] = useState<Open | null>(null);
  const [overtaken, setOvertaken] = useState(false);

  const decide = useDecideTerms(() => {
    setOpen(null);
    heading.current?.focus();
  });

  const tried = decide.variables;
  const fate = tried ? fateOf(tried, terms) : "unknown";
  const lost = decide.isError && isUnknownOutcome(decide.error);

  const saved =
    decide.status === "success" ||
    (decide.isError && lost && fate === "stored");

  const unseen = decide.status === "success" && fate === "unknown";

  const current = open
    ? terms.sets.find((set) => keyOf(set) === open.key)
    : undefined;

  if (
    open &&
    !decide.isPending &&
    !(
      canDecide &&
      current &&
      canBeDecided(current) &&
      versionOf(current) === open.version
    )
  ) {
    setOpen(null);
    setOvertaken(!saved);
  }

  let problem: ReactNode = null;

  if (decide.isError && !saved) {
    let said = decide.error.message;

    if (lost && fate === "overtaken") {
      said = TERMS_CHANGED;
    } else if (lost && fate === "matching") {
      said = MATCHING;
    } else if (isNotAllowed(decide.error)) {
      said = NOT_ALLOWED;
    }

    problem = (
      <Problem
        title={
          lost && fate !== "overtaken"
            ? "Your decision isn’t confirmed"
            : "Your decision wasn’t saved"
        }
        takesFocus={open === null}
      >
        {said}
      </Problem>
    );
  }

  const names = tellApart(
    [...new Map(terms.sets.map((set) => [set.fundId, set])).values()].map(
      ({ fundId, fundName }) => ({
        id: fundId,
        name: fundName ?? "A missionary’s fund",
      }),
    ),
  );

  const item = (set: DonorTermsSet) => {
    const key = keyOf(set);
    const titleId = `${id}-${key}`;
    const isDeciding = open?.key === key;
    const isAsking = isDeciding && decide.isPending && fate === "matching";
    const isOpen = isDeciding && fate !== "stored" && fate !== "matching";

    const waitsForReload =
      unseen && tried !== undefined && keyOf(tried) === key;

    return (
      <DonorTermsItem
        key={key}
        set={set}
        name={nameInWords(set, names.get(set.fundId) ?? "")}
        scope={scopeInWords(set, names.get(set.fundId) ?? "")}
        titleId={titleId}
        canDecide={canDecide && !decide.isPending && !waitsForReload && !isOpen}
        onOpen={() => {
          decide.reset();
          setOvertaken(false);
          setOpen({ key, version: versionOf(set) });
        }}
      >
        {isAsking ? (
          <p role="status" className="text-muted-foreground">
            Checking whether this decision is yours…
          </p>
        ) : null}
        {isOpen ? (
          <DonorTermsForm
            key={open.version}
            words={termsFormWords(set, names.get(set.fundId) ?? "")}
            inForce={set.decisions.slice(0, 1)}
            pending={decide.isPending}
            onDecide={(choices, reason) =>
              decide.mutate({
                legalEntityId: terms.legalEntityId,
                fundId: set.fundId,
                termsKey: set.termsKey,
                expectedVersion: open.version,
                ...choices,
                reason,
              })
            }
            onCancel={() => {
              decide.reset();
              setOpen(null);
              document.querySelector<HTMLElement>(`[id="${titleId}"]`)?.focus();
            }}
          >
            {problem}
          </DonorTermsForm>
        ) : null}
      </DonorTermsItem>
    );
  };

  return (
    <div className="flex flex-col gap-6">
      {saved ? <Saved seen={!unseen} /> : null}
      {open ? null : problem}
      {overtaken && !problem ? (
        <Alert role="note" ref={focusOnArrival} tabIndex={-1}>
          <AlertCircle aria-hidden="true" />
          <AlertTitle>These terms changed</AlertTitle>
          <AlertDescription>
            They changed while you were deciding. Check what they say now, then
            decide again.
          </AlertDescription>
        </Alert>
      ) : null}
      {terms.sets.length === 0 && placed.read && !placed.found ? (
        <p className="text-sm">There are no donor terms to decide yet.</p>
      ) : null}
      {terms.waitingSince && terms.sets.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          Only gifts dated <Day on={terms.waitingSince} /> or later are counted.
          That’s when your books in Asym begin.
        </p>
      ) : null}
      {!canDecide && terms.sets.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          Finance staff and administrators of this organization can decide these
          terms.
        </p>
      ) : null}
      <SetList
        title="To decide"
        sets={terms.sets.filter(({ decisions }) => decisions.length === 0)}
        render={item}
      />
      <SetList
        title="Decided"
        sets={terms.sets.filter(({ decisions }) => decisions.length > 0)}
        render={item}
      />
      <OtherGifts terms={terms} />
      <PlacedGiftsSection canDecide={canDecide} />
    </div>
  );
}

function StateBadge({ terms }: { terms: DonorTerms }) {
  const { read, found } = usePlacedFunds();

  return read && (found || terms.sets.length > 0) ? (
    <OpenBadge
      open={openTerms(terms) + openIn(found?.funds ?? [])}
      done="All terms decided"
    />
  ) : null;
}

export function DonorTermsSection({
  canDecide,
  keptInAsym,
}: {
  canDecide: boolean;
  keptInAsym: boolean;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  const answer = useQuery({
    queryKey: TERMS_QUERY_KEY,
    queryFn: ({ signal }) => loadDonorTerms(signal),
    retry: false,
  });

  const { data } = answer;

  if (data && data.state !== "found") {
    return null;
  }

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
            Donor terms
          </h2>
          {data ? <StateBadge terms={data.terms} /> : null}
        </div>
        <p className="text-sm text-muted-foreground">
          A gift goes into your books by the terms the donor accepted. Read what
          donors were shown for each fund, and decide with your accountant how
          those gifts are treated. Gifts your team placed are decided apart, at
          the end.{" "}
          {keptInAsym
            ? "Gifts toward your missionaries are decided apart, once for each fund they go into. "
            : null}
          Gifts under terms you haven’t decided wait.
        </p>
      </div>
      {answer.isError ? (
        <Alert variant={data ? "warning" : "destructive"}>
          <AlertCircle aria-hidden="true" />
          <AlertTitle>
            {data ? "This may be out of date" : "These terms couldn’t load"}
          </AlertTitle>
          <AlertDescription>
            <Button
              variant="outline"
              size="sm"
              onClick={() => runDetached(answer.refetch())}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {data ? (
        <TermsContent
          terms={data.terms}
          canDecide={canDecide}
          heading={heading}
        />
      ) : null}
      {answer.isPending ? <Skeleton className="h-40 rounded-lg" /> : null}
    </section>
  );
}
