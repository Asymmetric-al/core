"use client";

import { formatSharedContributionAmount } from "@asym/api/admin/contribution-shared";
import { ownApiFetch } from "@asym/database/own-api";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { useInfiniteQuery } from "@tanstack/react-query";
import { RotateCcw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { z } from "zod";

import type {
  OperationDefinition,
  OperationDonorChoice,
  OperationFieldValues,
} from "@asym/api/admin/contribution-operations/catalog";
import type { ContributionSourceSurface } from "@asym/api/admin/contribution-operations/types";

import { readRoute } from "@/features/mission-control/route-answer";
import { runDetached } from "@/lib/detached";

import { entryPointSentence } from "./posted-change-consequence";
import type { useContributionDetail } from "./contribution-detail-query";

type OperationDetail = ReturnType<typeof useContributionDetail>["data"];

const DONOR_MATCH_PAGE_SIZE = 20;

const donorMatchPageSchema = z.looseObject({
  rows: z.array(
    z.looseObject({
      id: z.string(),
      displayName: z.string().nullish(),
      primaryContactLine: z.string().nullish(),
      lifecycleStatus: z.string().nullish(),
    }),
  ),
  nextCursor: z.string().nullish(),
  hasMore: z.boolean(),
});

interface DonorMatchPage {
  donors: OperationDonorChoice[];
  archivedCount: number;
  nextCursor: string | null;
}

async function fetchDonorMatchPage(
  term: string,
  after: string | null,
): Promise<DonorMatchPage> {
  const params = new URLSearchParams({
    q: term,
    limit: String(DONOR_MATCH_PAGE_SIZE),
  });

  if (after) {
    params.set("after", after);
  }

  const page = await readRoute(
    () =>
      ownApiFetch(`/api/admin/crm/records?${params.toString()}`, {
        headers: { accept: "application/json" },
      }),
    donorMatchPageSchema,
    {
      refused: "Couldn’t search donors.",
      unread: "Couldn’t search donors.",
    },
  );

  const active = page.rows.filter(
    (row) => row.lifecycleStatus?.trim().toLowerCase() !== "archived",
  );

  return {
    donors: active.map((row) => ({
      id: row.id,
      displayName: row.displayName?.trim() || "Unnamed donor",
      contactLine: row.primaryContactLine?.trim() || null,
    })),
    archivedCount: page.rows.length - active.length,
    nextCursor: page.hasMore ? (page.nextCursor ?? null) : null,
  };
}

function donorMatchSummary({
  found,
  archivedCount,
  hasMore,
  term,
}: {
  found: number;
  archivedCount: number;
  hasMore: boolean;
  term: string;
}): string {
  const archivedNote =
    archivedCount > 0 ? " Archived donors are not listed." : "";

  if (found === 0) {
    return hasMore
      ? `No active donor in the matches so far.${archivedNote} Show more matches, or search a fuller name or an email.`
      : `No active donor matches “${term}”.${archivedNote} Check the spelling or search by email.`;
  }

  const count = `${found} active ${found === 1 ? "donor" : "donors"} found`;

  return `${count}${hasMore ? " so far" : ""}.${archivedNote}`;
}

function DonorMatches({
  term,
  legendId,
  values,
  onChoose,
  onResults,
}: {
  term: string;
  legendId: string;
  values: OperationFieldValues;
  onChoose: (donor: OperationDonorChoice) => void;
  onResults: (donors: OperationDonorChoice[]) => void;
}) {
  const matches = useInfiniteQuery({
    queryKey: ["admin", "contribution-operations", "donor-matches", term],
    queryFn: ({ pageParam }) => fetchDonorMatchPage(term, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    retry: 1,
    staleTime: 30_000,
  });

  const pages = matches.data?.pages;

  const donors = useMemo(
    () => pages?.flatMap((page) => page.donors) ?? null,
    [pages],
  );

  useEffect(() => {
    if (donors) {
      onResults(donors);
    }
  }, [donors, onResults]);

  if (matches.isPending) {
    return (
      <p
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Spinner aria-hidden="true" />
        Searching donors…
      </p>
    );
  }

  if (matches.isError && !donors) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center gap-2 text-sm text-destructive"
      >
        <span>{matches.error.message}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => runDetached(matches.refetch())}
        >
          <RotateCcw aria-hidden="true" data-icon="inline-start" />
          Try again
        </Button>
      </div>
    );
  }

  const found = donors ?? [];

  const archivedCount =
    pages?.reduce((total, page) => total + page.archivedCount, 0) ?? 0;

  return (
    <>
      {found.length > 0 ? (
        <RadioGroup
          aria-labelledby={legendId}
          value={values.donor?.id ?? null}
          onValueChange={(donorId) => {
            const chosen = found.find((donor) => donor.id === donorId);

            if (chosen) {
              onChoose(chosen);
            }
          }}
        >
          {found.map((donor) => (
            <label
              key={donor.id}
              className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-data-checked:border-primary has-data-checked:bg-muted/40"
            >
              <RadioGroupItem value={donor.id} className="mt-0.5" />
              <span className="flex min-w-0 flex-col">
                <span className="font-medium text-foreground">
                  {donor.displayName}
                </span>
                {donor.contactLine ? (
                  <span className="truncate text-muted-foreground">
                    {donor.contactLine}
                  </span>
                ) : null}
              </span>
            </label>
          ))}
        </RadioGroup>
      ) : null}
      <p role="status" className="text-sm text-muted-foreground">
        {donorMatchSummary({
          found: found.length,
          archivedCount,
          hasMore: matches.hasNextPage,
          term,
        })}
      </p>
      {matches.isFetchNextPageError ? (
        <div role="alert" className="text-sm text-destructive">
          {matches.error?.message ?? "Couldn’t search donors."}
        </div>
      ) : null}
      {matches.hasNextPage ? (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={matches.isFetchingNextPage}
            onClick={() => runDetached(matches.fetchNextPage())}
          >
            {matches.isFetchingNextPage ? (
              <Spinner aria-hidden="true" data-icon="inline-start" />
            ) : null}
            Show more matches
          </Button>
        </div>
      ) : null}
    </>
  );
}

function sameDonorChoice(
  left: OperationDonorChoice,
  right: OperationDonorChoice,
) {
  return (
    left.id === right.id &&
    left.displayName === right.displayName &&
    left.contactLine === right.contactLine
  );
}

export function OperationDonorField({
  operation,
  donorError,
  fieldId,
  values,
  captureDraftRevision,
  setValues,
  onSearched,
}: {
  operation: OperationDefinition;
  donorError: string | null;
  fieldId: string;
  values: OperationFieldValues;
  captureDraftRevision: () => void;
  setValues: React.Dispatch<React.SetStateAction<OperationFieldValues>>;
  onSearched: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [term, setTerm] = useState<string | null>(null);

  const keepChoiceInResults = useCallback(
    (donors: OperationDonorChoice[]) => {
      setValues((prev) => {
        if (!prev.donor) {
          return prev;
        }

        const chosenId = prev.donor.id;
        const fresh = donors.find((donor) => donor.id === chosenId) ?? null;

        if (fresh && sameDonorChoice(fresh, prev.donor)) {
          return prev;
        }

        return { ...prev, donor: fresh, confirmed: false };
      });
    },
    [setValues],
  );

  if (!operation.fields.includes("donor")) {
    return null;
  }

  const legendId = `${fieldId}-legend`;
  const searchId = `${fieldId}-search`;
  const errorId = `${fieldId}-error`;
  const showMatches = term !== null && draft.trim() === term;

  const forgetChoice = () => {
    setValues((prev) =>
      prev.donor || prev.confirmed
        ? { ...prev, donor: null, confirmed: false }
        : prev,
    );
  };

  const runSearch = () => {
    const next = draft.trim();

    if (!next) {
      return;
    }

    captureDraftRevision();
    forgetChoice();
    setTerm(next);
    onSearched();
  };

  return (
    <FieldSet data-invalid={Boolean(donorError)} className="gap-3">
      <FieldLegend id={legendId} variant="label" className="mb-0">
        Donor to link
      </FieldLegend>
      <Field data-invalid={Boolean(donorError)}>
        <FieldLabel htmlFor={searchId}>Find the donor</FieldLabel>
        <div className="flex gap-2 @max-[12rem]/operation:flex-col">
          <Input
            id={searchId}
            type="search"
            autoComplete="off"
            value={draft}
            placeholder="Name or email"
            aria-describedby={donorError ? errorId : undefined}
            aria-invalid={Boolean(donorError)}
            onChange={(event) => {
              setDraft(event.target.value);
              forgetChoice();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                runSearch();
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            disabled={!draft.trim()}
            onClick={runSearch}
          >
            <Search aria-hidden="true" data-icon="inline-start" />
            Search
          </Button>
        </div>
        <FieldDescription>
          Search your organization’s donor records, then choose the donor this
          gift came from.
        </FieldDescription>
      </Field>
      {showMatches ? (
        <DonorMatches
          term={term}
          legendId={legendId}
          values={values}
          onChoose={(donor) => {
            captureDraftRevision();
            setValues((prev) => ({ ...prev, donor, confirmed: false }));
          }}
          onResults={keepChoiceInResults}
        />
      ) : null}
      <FieldError
        id={errorId}
        errors={donorError ? [{ message: donorError }] : []}
      />
    </FieldSet>
  );
}

export function OperationDonorLinkSummary({
  operation,
  detail,
  donor,
}: {
  operation: OperationDefinition;
  detail: OperationDetail;
  donor: OperationDonorChoice | null | undefined;
}) {
  const { formatDate } = useLocaleFormat();

  if (!operation.fields.includes("donor") || !detail || !donor) {
    return null;
  }

  return (
    <dl
      data-testid="donor-link-summary"
      className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg border bg-muted/30 p-3 text-sm"
    >
      <dt className="text-muted-foreground">Link to</dt>
      <dd className="text-right font-medium text-foreground">
        {donor.displayName}
        {donor.contactLine ? (
          <span className="block font-normal text-muted-foreground">
            {donor.contactLine}
          </span>
        ) : null}
      </dd>
      <dt className="text-muted-foreground">Gift</dt>
      <dd className="text-right font-medium text-foreground tabular-nums">
        {formatSharedContributionAmount(
          detail.shared.amountCents,
          detail.shared.currencyCode,
        )}
        {" · "}
        {formatDate(detail.shared.giftDate, {
          month: "short",
          day: "numeric",
          year: "numeric",
        })}
      </dd>
      <dt className="text-muted-foreground">Designation</dt>
      <dd className="text-right font-medium text-foreground">
        {detail.shared.designationSummary.fundName}
      </dd>
    </dl>
  );
}

const HELD_FROM_HISTORY = new Set(["name_mismatch", "possible_duplicate"]);

export function OperationDonorLinkEffect({
  id,
  operation,
  detail,
  donor,
  sourceSurface,
}: {
  id: string;
  operation: OperationDefinition;
  detail: OperationDetail;
  donor: OperationDonorChoice | null | undefined;
  sourceSurface: ContributionSourceSurface;
}) {
  if (operation.actionType !== "donor_relink" || !detail) {
    return null;
  }

  const entryPoint = entryPointSentence(sourceSurface);

  const held = detail.stagedGift?.holds?.some(
    ({ reason, resolvedAt }) =>
      resolvedAt === null && HELD_FROM_HISTORY.has(reason),
  );

  const leavesEarlierDonor =
    detail.shared.donorId !== null && detail.shared.donorId !== donor?.id;

  return (
    <div id={id} aria-live="polite">
      {donor ? (
        <Alert role="note">
          <AlertDescription>
            <strong>What the donor will see</strong>
            <p>
              {held
                ? `Once its review is finished, this gift shows in ${donor.displayName}’s giving history.`
                : `This gift then shows in ${donor.displayName}’s giving history.`}
            </p>
            {leavesEarlierDonor && (
              <p>
                It no longer shows in the giving history of the donor it is
                linked to now.
              </p>
            )}
            <p>
              Linking sends no receipt. A receipt made when the gift is posted
              is made out to {donor.displayName}.
            </p>
            {entryPoint && <p>{entryPoint}</p>}
          </AlertDescription>
        </Alert>
      ) : (
        <p className="text-sm text-muted-foreground">
          Choose a donor to see what they will see. Then you can confirm.
        </p>
      )}
    </div>
  );
}
