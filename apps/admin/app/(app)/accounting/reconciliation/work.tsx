"use client";

import { RECONCILIATION_REFUSED } from "@asym/api/admin/accounting/reconciliation-answer";
import type { Reconciliation } from "@asym/api/admin/accounting/reconciliation-answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { NavTabs, NavTabsLink } from "@asym/ui/components/primitives/nav-tabs";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Day, Moment } from "../moment";
import { EvidenceChanged } from "./evidence";
import { TwoSums } from "./figures";
import { Finish, History } from "./finish";
import { Matches } from "./matches";
import { Matching } from "./matching";
import { VIEWS, reconciliationHref } from "./reconciliation-address";
import type { View } from "./reconciliation-address";
import { STATE_WORDS, VIEW_TITLES } from "./reconciliation-words";
import { StatementForm } from "./statement-form";
import { useReconciliationChange } from "./use-reconciliation";

const CLOSED = {
  finished: "This reconciliation is finished now, so this can’t be saved.",
  dropped: "This reconciliation was given up, so this can’t be saved.",
  gone: "This reconciliation isn’t here any more, so this can’t be saved.",
};

export function Work({
  shown: found,
  isGone,
  view: asked,
}: {
  shown: Reconciliation;
  isGone: boolean;
  view: View | null;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [editing, setEditing] = useState<Reconciliation | null>(null);
  const shown = isGone ? { ...found, mayWork: false } : found;
  const isWorking = shown.state === "working";
  const view = asked ?? (isWorking ? "match" : "finish");
  const { figures } = shown;

  const change = useReconciliationChange(
    shown,
    heading,
    () => setEditing(null),
    editing,
  );

  const closedBecause = shown.state === "working" ? null : CLOSED[shown.state];
  const isDropped = shown.state === "dropped";

  const bank = shown.bankLast4
    ? `${shown.bankLabel} (ends in ${shown.bankLast4})`
    : shown.bankLabel;

  const books = [shown.accountNumber, shown.accountName]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby={headingId} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id={headingId}
              ref={heading}
              tabIndex={-1}
              className="text-lg font-semibold tracking-tight wrap-anywhere outline-none"
            >
              {bank}: <Day on={figures.startsOn} /> to{" "}
              <Day on={figures.endDate} />
            </h2>
            <Badge variant={isWorking ? "outline" : "secondary"}>
              {STATE_WORDS[shown.state]}
            </Badge>
          </div>
          <p className="text-sm wrap-anywhere text-muted-foreground">
            In your books: {books}. Last changed <Moment at={shown.changedAt} />
            {shown.changedByName ? ` by ${shown.changedByName}` : null}.
          </p>
        </div>
        <EvidenceChanged shown={shown} />
        {isWorking && figures.refusals.includes("second_person_needed") ? (
          <Alert role="note">
            <AlertCircle aria-hidden="true" />
            <AlertTitle>One person can’t finish this</AlertTitle>
            <AlertDescription>
              {RECONCILIATION_REFUSED.second_person_needed}
            </AlertDescription>
          </Alert>
        ) : null}
        {isDropped ? (
          <Alert role="note">
            <AlertCircle aria-hidden="true" />
            <AlertTitle>This one was given up</AlertTitle>
            <AlertDescription>
              It doesn’t count any more, because the bank account’s place in
              your books was changed. What it said when it was finished stays
              readable below.
            </AlertDescription>
          </Alert>
        ) : null}
        {change.done}
        {editing ? (
          <StatementForm
            legalEntityId={editing.legalEntityId}
            bankAccountId={editing.bankAccountId}
            today={shown.today}
            after={null}
            opening={
              editing.number === 1
                ? {
                    fromNothing: !editing.figures.hasOpening,
                    openingDate: editing.figures.startsOn,
                    bookCents: editing.figures.openingBookCents,
                    items: editing.openingList,
                  }
                : null
            }
            existing={{
              reconciliationId: editing.reconciliationId,
              revision: (change.basis ?? editing).revision,
              endDate: editing.figures.endDate,
              closingCents: editing.figures.closingCents,
              beforeCents: editing.figures.beforeCents,
            }}
            closedWords={isGone ? CLOSED.gone : closedBecause}
            sending={change.sending}
            onCancel={() => {
              change.reset();
              setEditing(null);
              heading.current?.focus();
            }}
          >
            {change.problem}
          </StatementForm>
        ) : null}
        {editing || isDropped ? null : <TwoSums figures={figures} />}
        {shown.mayWork && isWorking && !editing ? (
          <Button
            variant="outline"
            size="multiline"
            className="self-start"
            onClick={() => {
              change.reset();
              setEditing(shown);
            }}
          >
            Change the statement’s day or balance
          </Button>
        ) : null}
      </section>
      {isDropped ? (
        <History shown={shown} />
      ) : (
        <>
          <NavTabs aria-label="Parts of this reconciliation" wrap>
            {VIEWS.map((one) => (
              <NavTabsLink
                key={one}
                active={one === view}
                render={
                  <Link
                    href={reconciliationHref({
                      reconciliation: shown.reconciliationId,
                      view: one,
                    })}
                  />
                }
              >
                {one === "finish" && !isWorking ? "Finished" : VIEW_TITLES[one]}
              </NavTabsLink>
            ))}
          </NavTabs>
          {view === "match" ? <Matching shown={shown} /> : null}
          {view === "matches" ? <Matches shown={shown} /> : null}
          {view === "finish" ? <Finish shown={shown} /> : null}
        </>
      )}
    </div>
  );
}
