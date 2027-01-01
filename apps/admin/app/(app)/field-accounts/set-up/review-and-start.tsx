"use client";

import { useMC } from "@asym/lib/mission-control/context";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useRef } from "react";

import { Day, Moment } from "../../_lib/moment";
import { isNoAccess } from "../field-accounts-api";
import { ReadProblem } from "../read-problem";
import { counted } from "./opening-words";
import { useReadiness } from "./readiness-api";
import { checkGroups, needsMoreThanRecords } from "./readiness-words";
import { StartFieldAccounts } from "./start-field-accounts";
import { TryAndCompare } from "./try-and-compare";

import type { Readiness } from "@asym/api/field-accounts/readiness/answer";
import type { OpeningScope } from "./opening-shadow-api";

type Props = OpeningScope & {
  entityName: string;
};

function CheckGroup({ title, issues }: { title: string; issues: Set<string> }) {
  if (!issues.size) {
    return null;
  }

  return (
    <div className="space-y-1">
      <h3 className="font-medium">{title}</h3>
      <ul className="list-disc space-y-1 ps-5">
        {[...issues].map((issue) => (
          <li key={issue}>{issue}</li>
        ))}
      </ul>
    </div>
  );
}

function Checks({ current }: { current: Readiness }) {
  const { automatic, organization, qualified } = checkGroups([
    ...current.faults,
    ...current.productionFaults,
    ...current.changes,
  ]);

  return (
    <>
      <p>
        Checked <Moment at={current.checkedAt} />. A live start is blocked. You
        can keep working on the opening.
      </p>
      <CheckGroup title="Your organization" issues={organization} />
      <CheckGroup title="Qualified review" issues={qualified} />
      <CheckGroup title="Asym checks automatically" issues={automatic} />
    </>
  );
}

function MissionaryView({ publication }: Pick<Readiness, "publication">) {
  const { profile, version, effectiveAt } = publication;

  return (
    <p>
      After the start, missionaries with access will see{" "}
      {profile === "activity_only" && "recent activity without balances."}
      {profile === "balance_and_activity" &&
        "recent activity and the balance in each currency."}
      {profile === "hidden" && "nothing. Finance turned the view off."}
      {profile === null && "nothing. No view has been chosen."}
      {effectiveAt ? (
        <span>
          {" "}
          Version {version} since <Moment at={effectiveAt} />.
        </span>
      ) : null}
    </p>
  );
}

function Consequences({
  current,
  entityName,
  currency,
}: {
  current: Readiness;
  entityName: string;
  currency: string;
}) {
  const { readers, throughDate, timeZone, firstCycle, proofClass } = current;

  return (
    <>
      <p className="font-medium">
        {proofClass === "synthetic"
          ? "Practice data. This comparison counts only for a rehearsal."
          : "No authorized live comparison has been verified."}
      </p>
      <p>
        <bdi>{entityName}</bdi> · {currency.toUpperCase()} ·{" "}
        {counted(current.accounts, "field account", "field accounts")}
      </p>
      {throughDate && timeZone ? (
        <p>
          The whole group begins at zero from the start of{" "}
          <Day on={throughDate} /> in <bdi>{timeZone}</bdi>. Linked gifts from
          that point count toward support. Finance checks each cycle{" "}
          {firstCycle === "monthly" ? "monthly" : "every two weeks"}. Starting
          doesn’t close a cycle.
        </p>
      ) : null}
      <p>
        Across the accounts there are{" "}
        {counted(readers.takingPart, "participant", "participants")} and{" "}
        {counted(readers.withAccess, "reader", "readers")}. Each person counts
        once per account.{" "}
        {counted(readers.nobodyCanOpen, "account has", "accounts have")} no
        reader. Starting gives nobody new access or a statement.
      </p>
      <MissionaryView publication={current.publication} />
      <details>
        <summary className="cursor-pointer py-2 font-medium">
          Not used for this start
        </summary>
        <p>
          Statements, messages, expense claims, reimbursements, accounting
          transfers, external feeds and provider actions stay off. No provider
          test counts as live evidence.
        </p>
      </details>
      <p>
        After a start, only affected new activity can be paused. History,
        permitted reads and exports, existing obligations and required
        corrections continue. A start can’t be undone.
      </p>
    </>
  );
}

function ReviewStatus({ current }: { current: Readiness }) {
  if (!current.review) {
    return "Saving keeps these answers for review. It starts nothing.";
  }

  if (current.changes.length) {
    return (
      <>
        Review out of date.{" "}
        {current.changes.includes("readers_changed")
          ? "Who can see support has changed. "
          : null}
        {current.changes.includes("publication_changed")
          ? "The missionary view was saved more recently. "
          : null}
        Check what changed above and save a new review.
      </>
    );
  }

  return (
    <>
      Review saved <Moment at={current.review.recordedAt} />. Saving the review
      does not start the accounts.
    </>
  );
}

export function ReviewAndStart({ legalEntityId, currency, entityName }: Props) {
  const { capabilities } = useMC();
  const checksId = useId();
  const reviewId = useId();

  const status = useRef<HTMLParagraphElement>(null);

  const { reading, saving, save } = useReadiness(
    { legalEntityId, currency },
    () => {
      requestAnimationFrame(() => status.current?.focus());
    },
  );

  const current =
    reading.isSuccess && !isNoAccess(saving.error) ? reading.data : null;

  const busy = reading.isFetching || reading.isPaused || saving.isPending;

  const canPrepare =
    current &&
    (!current.review || current.changes.length > 0) &&
    current.proofClass &&
    !current.faults.some(needsMoreThanRecords);

  const manifestId = current?.manifestId;
  const shadowId = current?.shadowId;

  const canRehearse =
    !saving.isError &&
    capabilities.includes("field_accounts.start") &&
    current?.proofClass === "synthetic" &&
    current.review?.proofClass === "synthetic" &&
    !current.changes.length &&
    !current.faults.length;

  if (isNoAccess(reading.error) || isNoAccess(saving.error)) {
    return (
      <p role="alert">
        You can’t review this opening any more. Ask an administrator to check
        your access.
      </p>
    );
  }

  return (
    <>
      <section
        aria-labelledby={checksId}
        className="max-w-prose space-y-4 text-sm wrap-anywhere"
      >
        <h2 id={checksId} className="text-lg font-semibold tracking-tight">
          Checks
        </h2>
        {current ? <Checks current={current} /> : null}
        {reading.isPending ? (
          <p role="status">
            {reading.isPaused
              ? "Waiting for a connection."
              : "Checking the opening…"}
          </p>
        ) : null}
        {reading.isError ? (
          <ReadProblem
            title="Couldn’t check this opening"
            description="Use Refresh to check again. Nothing can start until the checks return."
          />
        ) : null}
      </section>
      <TryAndCompare legalEntityId={legalEntityId} currency={currency} />
      <section
        aria-labelledby={reviewId}
        className="max-w-prose space-y-4 text-sm wrap-anywhere"
      >
        <h2 id={reviewId} className="text-lg font-semibold tracking-tight">
          Review and start
        </h2>
        {current ? (
          <>
            <Consequences
              current={current}
              currency={currency}
              entityName={entityName}
            />
            <p
              role="status"
              ref={status}
              tabIndex={-1}
              className="scroll-mt-4 rounded-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {saving.isPending ? (
                "Saving this review…"
              ) : (
                <ReviewStatus current={current} />
              )}
            </p>
            {saving.error ? <p role="alert">{saving.error.message}</p> : null}
            {canPrepare && manifestId && shadowId ? (
              <Button
                disabled={busy}
                focusableWhenDisabled
                onClick={() =>
                  save({
                    manifestId,
                    shadowId,
                    expectedVersion: current.version,
                  })
                }
              >
                Save this review
              </Button>
            ) : null}
          </>
        ) : null}
        <StartFieldAccounts
          busy={busy}
          current={current}
          review={
            canRehearse && current.review && current.throughDate
              ? {
                  legalEntityId,
                  currency,
                  readinessId: current.review.readinessId,
                  readinessSha256: current.review.readinessSha256,
                  throughDate: current.throughDate,
                }
              : null
          }
        />
      </section>
    </>
  );
}
