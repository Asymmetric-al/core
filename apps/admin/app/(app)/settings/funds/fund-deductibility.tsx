"use client";

import type { DeductibilityDefaults } from "@asym/api/receipts/deductibility-answers";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { runDetached } from "../../_lib/route-guards";

import {
  ORGANIZATION_FUNDS_QUERY_PREFIX,
  fundAnswer,
  fundLabel,
  loadDeductibilityDefaults,
  setDeductibilityDefault,
  setFundDeductibility,
} from "./funds-api";
import type { OrganizationFund } from "./funds-api";

import {
  DEDUCTIBILITY_DEFAULT_CHOICES,
  DeductibilityDialog,
  ON_NEW_RECEIPTS,
  deductibilityText,
} from "@/features/mission-control/deductibility-dialog";

type Settle = () => Promise<void>;

interface DefaultRow {
  legalEntityId: string | null;
  name: string;
  currency: string;
  policy: DeductibilityDefaults["tenant_default"];
}

export function fundReceiveText(fund: OrganizationFund): string {
  const answer = fundAnswer(fund);

  return answer
    ? `Donors receive: ${deductibilityText(answer, fund.currency)}`
    : "Nobody has said what donors receive.";
}

export function FundDeductibilityDialog({
  fund,
  onClose,
  onSettled,
}: {
  fund: OrganizationFund;
  onClose: () => void;
  onSettled: Settle;
}) {
  return (
    <DeductibilityDialog
      title={`What donors receive: ${fundLabel(fund)}`}
      description="This answer is for every gift to this fund, unless a gift has its own."
      legend="In return for a gift, donors receive"
      noneLabel="No answer for this fund"
      current={fundAnswer(fund)}
      currency={fund.currency}
      save={(answer, reason) => setFundDeductibility(fund.id, answer, reason)}
      onSettled={onSettled}
      onClose={onClose}
    />
  );
}

export function DeductibilityDefaultsSection({
  onSettled,
}: {
  onSettled: Settle;
}) {
  const headingId = useId();
  const [editing, setEditing] = useState<DefaultRow | null>(null);

  const query = useQuery({
    queryKey: [...ORGANIZATION_FUNDS_QUERY_PREFIX, "deductibility-defaults"],
    queryFn: ({ signal }) => loadDeductibilityDefaults(signal),
  });

  const rows: DefaultRow[] = query.data
    ? [
        ...query.data.legal_entities.map((entity) => ({
          legalEntityId: entity.id,
          name: entity.name,
          currency: entity.currency,
          policy: entity.deductibility_policy,
        })),
        {
          legalEntityId: null,
          name: "Your organization",
          currency: query.data.legal_entities[0]?.currency ?? "usd",
          policy: query.data.tenant_default,
        },
      ]
    : [];

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-base font-semibold">
          When a fund has no answer
        </h2>
        <p className="text-sm text-muted-foreground">
          The default of the gift&apos;s legal entity comes first, then your
          organization&apos;s. With no default, a gift counts as fully
          deductible and is marked as not confirmed.
        </p>
        <p className="text-sm text-muted-foreground">{ON_NEW_RECEIPTS}</p>
      </div>
      {query.isPending ? (
        <div role="status" aria-label="Loading defaults">
          <Skeleton className="h-20 w-full" />
        </div>
      ) : null}
      {query.isError ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            <p>{query.error.message}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => runDetached(query.refetch())}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {rows.length > 0 ? (
        <ul aria-label="Defaults" className="flex flex-col gap-3">
          {rows.map((row) => (
            <li key={row.legalEntityId ?? "tenant"} className="wrap-anywhere">
              <Item variant="outline">
                <ItemContent className="min-w-0 basis-64">
                  <ItemTitle className="max-w-full">{row.name}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {row.policy
                      ? deductibilityText(
                          { deductibility_policy: row.policy },
                          row.currency,
                        )
                      : "No default"}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`Change: ${row.name}`}
                    onClick={() => setEditing(row)}
                  >
                    Change
                  </Button>
                </ItemActions>
              </Item>
            </li>
          ))}
        </ul>
      ) : null}
      {editing ? (
        <DeductibilityDialog
          title={`Default: ${editing.name}`}
          description="Used for a gift when neither the gift nor its fund has an answer."
          legend="In return for a gift, donors receive"
          choices={DEDUCTIBILITY_DEFAULT_CHOICES}
          noneLabel="No default"
          current={
            editing.policy ? { deductibility_policy: editing.policy } : null
          }
          currency={editing.currency}
          save={(answer, reason) =>
            setDeductibilityDefault(editing.legalEntityId, answer, reason)
          }
          onSettled={onSettled}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  );
}
