"use client";

import type {
  FundMapping,
  MappingVersion,
} from "@asym/api/admin/accounting/mapping-answer";
import { MAPPING_CHANGED } from "@asym/api/admin/accounting/mapping-answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CircleCheck, CircleDashed } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { isNotAllowed } from "./accounting-api";
import { MAPPING_QUERY_KEY, loadFundMapping } from "./fund-mapping-api";
import { MissionaryList } from "./fund-mapping-list";
import { MappingReview } from "./fund-mapping-review";
import {
  CHOOSE_A_FUND,
  changesOf,
  fateOf,
  isSameReview,
  stillWithoutFund,
  withChoice,
} from "./fund-mapping-words";
import type { Attempt, Draft, Reviewed } from "./fund-mapping-words";
import { Moment } from "./moment";
import { useActivateMapping } from "./use-fund-mapping";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

const NOT_ALLOWED =
  "Your active assignment can’t do this. Ask an administrator of this organization.";

function Note({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Alert role="note">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

function Problem({
  error,
  attempt,
  mapping,
}: {
  error: Error;
  attempt: Attempt;
  mapping: FundMapping;
}) {
  const lost = isUnknownOutcome(error);
  const fate = fateOf(attempt, mapping);

  if (lost && fate === "stored") {
    return null;
  }

  const said = isNotAllowed(error) ? NOT_ALLOWED : error.message;

  if (!lost || fate === "overtaken") {
    return (
      <Alert variant="destructive">
        <AlertCircle aria-hidden="true" />
        <AlertTitle>Your mapping wasn’t used</AlertTitle>
        <AlertDescription>{lost ? MAPPING_CHANGED : said}</AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Your mapping isn’t confirmed</AlertTitle>
      <AlertDescription>
        {fate === "later"
          ? "This mapping has changed since. Check what it says now."
          : said}
      </AlertDescription>
    </Alert>
  );
}

function SavedUnseen() {
  return (
    <Alert role="status">
      <CircleCheck aria-hidden="true" />
      <AlertTitle>Your mapping is in use</AlertTitle>
      <AlertDescription>
        This page couldn’t load the change, so what you see below is older.
      </AlertDescription>
    </Alert>
  );
}

function VersionText({ version }: { version: MappingVersion }) {
  return (
    <>
      <p className="wrap-anywhere">
        Version {version.version}, used since{" "}
        <Moment at={version.effectiveFrom} />
        {version.activatedByName ? ` by ${version.activatedByName}` : null}
      </p>
      {version.reason ? (
        <p className="text-muted-foreground wrap-anywhere">
          Why it changed: {version.reason}
        </p>
      ) : null}
    </>
  );
}

function EarlierVersions({
  versions,
}: {
  versions: readonly MappingVersion[];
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
            <VersionText version={version} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function WhatStops({
  mapping,
  canManage,
}: {
  mapping: FundMapping;
  canManage: boolean;
}) {
  if (!mapping.policyConfirmed) {
    return (
      <Note title="Confirm your gift rules first">
        You can choose funds once the rules under “How your books record gifts”
        are confirmed.
      </Note>
    );
  }

  if (!canManage) {
    return (
      <p className="text-sm text-muted-foreground">
        Finance staff and administrators of this organization can choose these
        funds.
      </p>
    );
  }

  return mapping.missionaries.length > 0 &&
    !mapping.funds.some(({ isActive }) => isActive) ? (
    <Note title="There’s no fund to choose">
      <p>
        Add or open a fund in <Link href="/settings/funds">Funds</Link>. A
        missionary’s own fund can’t be used here.
      </p>
    </Note>
  ) : null;
}

function MappingContent({
  mapping,
  canManage,
  heading,
  headingId,
}: {
  mapping: FundMapping;
  canManage: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  headingId: string;
}) {
  const [draft, setDraft] = useState<Draft>({});
  const [reason, setReason] = useState("");
  const [reviewing, setReviewing] = useState<Reviewed | null>(null);
  const [overtaken, setOvertaken] = useState(false);

  const toList = () => {
    setReviewing(null);
    heading.current?.focus();
  };

  const activate = useActivateMapping({
    onUsed: () => {
      setDraft({});
      setReason("");
      toList();
    },
    onNotUsed: toList,
  });

  const editable = canManage && mapping.policyConfirmed;
  const changes = changesOf(mapping, draft);
  const canUse = editable && (mapping.version === 0 || changes.length > 0);
  const [inForce, ...earlier] = mapping.versions;

  if (
    reviewing &&
    !activate.isPending &&
    !(editable && isSameReview(reviewing, { mapping, changes }))
  ) {
    setReviewing(null);
    setOvertaken(editable);
  }

  const problem =
    activate.status === "error" ? (
      <Problem
        error={activate.error}
        attempt={activate.variables}
        mapping={mapping}
      />
    ) : null;

  if (editable && reviewing) {
    return (
      <MappingReview
        mapping={reviewing.mapping}
        changes={reviewing.changes}
        reason={reason}
        onReason={setReason}
        pending={activate.isPending}
        onUse={(given) =>
          activate.mutate({
            command: {
              legalEntityId: reviewing.mapping.legalEntityId,
              expectedVersion: reviewing.mapping.version,
              changes: reviewing.changes,
              reason: given,
            },
            before: reviewing.mapping,
          })
        }
        onBack={() => {
          activate.reset();
          toList();
        }}
      >
        {problem}
      </MappingReview>
    );
  }

  return (
    <>
      {inForce ? (
        <div className="flex flex-col gap-0.5 text-sm">
          <VersionText version={inForce} />
        </div>
      ) : null}
      {mapping.books === "being_prepared" ? (
        <p className="text-sm">
          These books haven’t started yet. What you choose here waits for them.
          Your opening balances use these funds too. A gift from before the
          opening can need one, even if no gifts are waiting here.
        </p>
      ) : null}
      {activate.status === "success" &&
      activate.data.version > mapping.version ? (
        <SavedUnseen />
      ) : null}
      {problem}
      {overtaken && !problem ? (
        <Note title="This mapping changed">
          It changed while you were reviewing. Check what it says now, then
          review again.
        </Note>
      ) : null}
      <WhatStops mapping={mapping} canManage={canManage} />
      {mapping.missionaries.length > 0 ? (
        <MissionaryList
          mapping={mapping}
          draft={draft}
          editable={editable}
          labelledBy={headingId}
          onChoose={(missionary, fundId) =>
            setDraft((current) => withChoice(current, missionary, fundId))
          }
        />
      ) : (
        <p className="text-sm">
          This legal entity has no missionaries, so there’s no fund to choose.
        </p>
      )}
      {canUse ? (
        <Button
          className="self-start"
          onClick={() => {
            activate.reset();
            setOvertaken(false);
            setReviewing({ mapping, changes });
            heading.current?.focus();
          }}
        >
          Review and use this mapping
        </Button>
      ) : null}
      <EarlierVersions versions={earlier} />
    </>
  );
}

function MappingBadge({ mapping }: { mapping: FundMapping }) {
  const without = stillWithoutFund(mapping, []);
  const ready = without === 0 && mapping.version > 0;
  let words = ready ? "Ready" : "Not used yet";

  if (without > 0) {
    words = `${without.toLocaleString("en-US")} without a fund`;
  }

  return (
    <Badge variant={ready ? "success" : "outline"}>
      {ready ? (
        <CircleCheck aria-hidden="true" />
      ) : (
        <CircleDashed aria-hidden="true" />
      )}
      {words}
    </Badge>
  );
}

export function FundMappingSection({ canManage }: { canManage: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);

  const answer = useQuery({
    queryKey: MAPPING_QUERY_KEY,
    queryFn: ({ signal }) => loadFundMapping(signal),
    retry: false,
  });

  const { data } = answer;

  if (data && data.state !== "found") {
    return null;
  }

  return (
    <section
      aria-labelledby={CHOOSE_A_FUND.id}
      aria-busy={answer.isPending}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            id={CHOOSE_A_FUND.id}
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold tracking-tight outline-none"
          >
            Funds for your missionaries
          </h2>
          {data ? <MappingBadge mapping={data.mapping} /> : null}
        </div>
        <p className="text-sm text-muted-foreground">
          In your books, a gift to a fund stays in that fund. A gift toward a
          missionary goes into the fund you choose here, and waits until you
          have chosen one. What is already posted stays in its fund when you
          choose another.
        </p>
      </div>
      {answer.isError ? (
        <Alert variant={data ? "warning" : "destructive"}>
          <AlertCircle aria-hidden="true" />
          <AlertTitle>
            {data ? "This may be out of date" : "These funds couldn’t load"}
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
        <div className="flex flex-col gap-6">
          <MappingContent
            mapping={data.mapping}
            canManage={canManage}
            heading={heading}
            headingId={CHOOSE_A_FUND.id}
          />
        </div>
      ) : null}
      {answer.isPending ? <Skeleton className="h-40 rounded-lg" /> : null}
    </section>
  );
}
