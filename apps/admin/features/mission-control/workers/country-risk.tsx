"use client";

import type { CountryRisk } from "@asym/api/admin/worker-country-risk/contract";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { readKeptLoad } from "@asym/database/load-failure";
import { useLocaleFormat } from "@asym/lib/hooks";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@asym/ui/components/shadcn/table";
import { ChevronLeft } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { ExposureNotice, countryName } from "./country-field";
import { useCountryRisk } from "./country-risk-api";
import type { CountryRiskReview, PolicySaved } from "./country-risk-api";
import {
  AdoptListDialog,
  KeepReviewDialog,
  SetLevelsDialog,
} from "./country-risk-dialogs";
import { RereadFailed } from "./worker-display";
import { workersHref } from "./worker-view";
import { LEVEL_LABELS, SAFETY_CAPABILITY, useWorkers } from "./workers-api";
import type { Worker } from "./workers-api";
import { isNoAccess } from "../route-answer";

const NO_ACCESS =
  "Only staff with Security Clearance can open the country-risk policy. An administrator gives a role clearance in Members.";

const workers = (count: number) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? "worker" : "workers"}`;

function Section({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const heading = useId();

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={heading} className="text-lg font-semibold">
          {title}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

function SavedNotice({ saved }: { saved: PolicySaved }) {
  const effects = [
    saved.workers_raised > 0
      ? `${workers(saved.workers_raised)} raised.`
      : null,
    saved.workers_held > 0
      ? `${workers(saved.workers_held)} hidden until they have a public alias.`
      : null,
    saved.reviews > 0 ? `${workers(saved.reviews)} to review.` : null,
  ].filter((line) => line !== null);

  return (
    <Alert>
      <AlertTitle>{`Version ${saved.version} is saved`}</AlertTitle>
      <AlertDescription>
        {effects.length === 0 ? <p>No worker’s protection changed.</p> : null}
        {effects.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {saved.notice ? <ExposureNotice text={saved.notice} /> : null}
      </AlertDescription>
    </Alert>
  );
}

function PolicyTable({
  policy,
  canChange,
  onSaved,
}: {
  policy: CountryRisk;
  canChange: boolean;
  onSaved: (saved: PolicySaved) => void;
}) {
  const format = useLocaleFormat();

  if (policy.countries.length === 0) {
    return <p className="text-muted-foreground">No country has a level.</p>;
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Country</TableHead>
          <TableHead>Level</TableHead>
          <TableHead>Set by</TableHead>
          <TableHead>Source</TableHead>
          <TableHead>Since</TableHead>
          {canChange ? (
            <TableHead>
              <span className="sr-only">Change</span>
            </TableHead>
          ) : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {policy.countries.map((entry) => (
          <TableRow key={entry.country_code}>
            <TableCell>
              <span className="font-medium">
                {countryName(entry.country_code)}
              </span>
            </TableCell>
            <TableCell>{LEVEL_LABELS[entry.level]}</TableCell>
            <TableCell>
              {entry.own_level ? "Your organization" : "Adopted list"}
              {entry.own_level && entry.adopted_level ? (
                <span className="block text-xs text-muted-foreground">
                  {`The adopted list says ${LEVEL_LABELS[entry.adopted_level]}`}
                </span>
              ) : null}
            </TableCell>
            <TableCell>
              <div className="wrap-anywhere whitespace-normal">
                {entry.source_ref}
              </div>
            </TableCell>
            <TableCell>{format.formatDate(entry.effective_at)}</TableCell>
            {canChange ? (
              <TableCell>
                <SetLevelsDialog
                  policy={policy}
                  country={entry.country_code}
                  onSaved={onSaved}
                />
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function OfferedLists({
  policy,
  canChange,
  onSaved,
}: {
  policy: CountryRisk;
  canChange: boolean;
  onSaved: (saved: PolicySaved) => void;
}) {
  const format = useLocaleFormat();

  if (policy.seeds.length === 0) {
    return (
      <p className="text-muted-foreground">Core offers no country list.</p>
    );
  }

  return (
    <ul className="divide-y rounded-lg border px-4">
      {policy.seeds.map((seed) => (
        <li
          key={seed.seed_version}
          className="flex flex-wrap items-center justify-between gap-3 py-3"
        >
          <div className="min-w-0 wrap-anywhere">
            <p className="font-medium">{seed.seed_version}</p>
            <p className="text-muted-foreground">
              {`${seed.source_ref} · Countries: ${seed.countries} · ${format.formatDate(seed.effective_at)}`}
            </p>
          </div>
          {canChange ? (
            <AdoptListDialog
              version={policy.version}
              seed={seed}
              onSaved={onSaved}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function reviewText(review: CountryRiskReview) {
  const asks = LEVEL_LABELS[review.country_level];
  const has = LEVEL_LABELS[review.worker_level];

  return {
    country_lowered: `The country-risk policy now asks for ${asks}. This worker stays ${has}. Keep the level, or open the worker to lower it with their agreement.`,
    manual_below_country: `The country-risk policy asks for ${asks}. Staff chose ${has}, which is less safe. Keep the level, or open the worker to raise it.`,
    alias_required: `The country-risk policy asks for ${asks}, which needs a public alias. Open the worker and use Restrict to add one and raise the level.`,
  }[review.kind];
}

function ReviewItem({
  review,
  worker,
  onKept,
}: {
  review: CountryRiskReview;
  worker: Worker | undefined;
  onKept: () => void;
}) {
  const format = useLocaleFormat();
  const name = worker?.displayName ?? "a worker who could not be named";

  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3">
      <div className="flex max-w-prose min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          {worker ? (
            <Link
              href={workersHref("all", worker.assignmentId)}
              className="font-medium wrap-anywhere underline-offset-4 hover:underline"
            >
              {worker.displayName}
            </Link>
          ) : (
            <span className="font-medium">Worker’s name not available</span>
          )}
          {review.do_not_publish ? (
            <Badge variant="outline">Do not publish</Badge>
          ) : null}
        </div>
        <p>{reviewText(review)}</p>
        <p className="text-muted-foreground">
          {`Waiting since ${format.formatDate(review.opened_at)}`}
        </p>
      </div>
      {review.kind === "alias_required" ? null : (
        <KeepReviewDialog review={review} name={name} onKept={onKept} />
      )}
    </li>
  );
}

function Reviews({ reviews }: { reviews: CountryRisk["reviews"] }) {
  const list = readKeptLoad(useWorkers()).data;
  const byParty = new Map(list?.map((worker) => [worker.partyId, worker]));
  const status = useRef<HTMLParagraphElement>(null);
  const [kept, setKept] = useState(0);

  useEffect(() => {
    if (kept > 0) {
      status.current?.focus();
    }
  }, [kept]);

  return (
    <Section title="Reviews">
      <p ref={status} role="status" tabIndex={-1} className="empty:hidden">
        {kept > 0 ? "Review closed. The level stays as it was." : null}
      </p>
      {reviews.count === 0 ? (
        <p className="text-muted-foreground">
          No worker is waiting for review.
        </p>
      ) : null}
      {reviews.count > reviews.open.length ? (
        <p>{`The oldest ${reviews.open.length} of ${reviews.count} are shown.`}</p>
      ) : null}
      {reviews.open.length > 0 ? (
        <ul className="divide-y rounded-lg border px-4">
          {reviews.open.map((review) => (
            <ReviewItem
              key={review.id}
              review={review}
              worker={byParty.get(review.party_id)}
              onKept={() => setKept((count) => count + 1)}
            />
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

function Policy({
  policy,
  canChange,
}: {
  policy: CountryRisk;
  canChange: boolean;
}) {
  const [saved, setSaved] = useState<PolicySaved | null>(null);
  const missing = policy.workers_without_country;
  const unlisted = policy.workers_in_unlisted_countries;

  return (
    <>
      <div role="status" className="empty:hidden">
        {saved ? <SavedNotice saved={saved} /> : null}
      </div>
      <Section
        title="Country levels"
        actions={
          canChange ? (
            <SetLevelsDialog policy={policy} onSaved={setSaved} />
          ) : null
        }
      >
        <p className="max-w-prose text-muted-foreground">
          Your organization decides which countries need protection. A country
          that is not listed raises nobody.
        </p>
        {canChange ? null : (
          <p>
            You can read this policy. Changing it also needs the Restrict
            publication permission.
          </p>
        )}
        <PolicyTable policy={policy} canChange={canChange} onSaved={setSaved} />
        {missing > 0 ? (
          <p>
            {`${workers(missing)} ${missing === 1 ? "has" : "have"} no recorded country, so the policy does not protect them. Record it on each worker’s page.`}
          </p>
        ) : null}
        {unlisted > 0 ? (
          <p>
            {unlisted === 1
              ? "1 worker is in a country that is not listed."
              : `${workers(unlisted)} are in countries that are not listed.`}
          </p>
        ) : null}
      </Section>
      <Reviews reviews={policy.reviews} />
      <Section title="Lists you can adopt">
        <OfferedLists
          policy={policy}
          canChange={canChange}
          onSaved={setSaved}
        />
      </Section>
    </>
  );
}

export function CountryRiskPage() {
  const { capabilities } = useMC();
  const query = useCountryRisk();
  const { data, loadError, refreshError } = readKeptLoad(query);

  const retry = () => {
    query.refetch({ cancelRefetch: false }).catch(globalThis.reportError);
  };

  let content = (
    <div className="flex flex-col gap-3" aria-hidden="true">
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-24 w-full" />
    </div>
  );

  if (data) {
    content = (
      <Policy
        policy={data}
        canChange={capabilities.includes(SAFETY_CAPABILITY)}
      />
    );
  } else if (loadError) {
    content = (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
        {isNoAccess(loadError) ? (
          <span className="max-w-prose">{NO_ACCESS}</span>
        ) : (
          <>
            <span>The country-risk policy could not be loaded.</span>
            <Button variant="outline" size="sm" onClick={retry}>
              Try again
            </Button>
          </>
        )}
      </div>
    );
  }

  return (
    <PageShell
      title="Country risk"
      description="Which security level your organization asks for in each country."
      breadcrumbs={
        <Link
          href={workersHref("all")}
          className="inline-flex min-h-8 items-center gap-1 rounded-sm text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
          Workers
        </Link>
      }
    >
      {refreshError ? (
        <RereadFailed
          title="Couldn’t refresh the country-risk policy"
          onRetry={retry}
        />
      ) : null}
      {content}
    </PageShell>
  );
}
