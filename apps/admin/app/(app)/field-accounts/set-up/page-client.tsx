"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { readKeptLoad, useListLoadOptions } from "@asym/database/load-failure";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Button } from "@asym/ui/components/shadcn/button";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { notFound } from "next/navigation";
import { useId, useState } from "react";

import { runDetached } from "../../_lib/route-guards";
import { FIELD_ACCOUNTS_QUERY_KEY, isNoAccess } from "../field-accounts-api";
import { ReadProblem } from "../read-problem";
import { OpeningCorrections } from "./opening-corrections";
import { OPENINGS_QUERY_KEY, loadOpenings } from "./set-up-api";
import { ReviewAndStart } from "./review-and-start";
import { YourSetup } from "./your-setup";

import type { OpeningEntity } from "./set-up-api";

const RETRY = "Check your connection, then use Refresh to try again.";

type Choice = { value: string; name: string };

function ChoiceField({
  label,
  placeholder,
  choices,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  choices: readonly Choice[];
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const id = useId();

  return (
    <div className="max-w-prose">
      <Field>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Select
          value={value}
          items={Object.fromEntries(
            choices.map((choice) => [choice.value, choice.name]),
          )}
          onValueChange={onChange}
        >
          <SelectTrigger id={id} className="w-full">
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
          <SelectContent>
            {choices.map((choice) => (
              <SelectItem key={choice.value} value={choice.value}>
                {choice.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </div>
  );
}

function NoAccounts() {
  return (
    <p className="max-w-prose text-sm">
      This legal entity has no field account yet. Each one comes with a support
      assignment.{" "}
      <Link href="/field-accounts" className="underline underline-offset-4">
        Create a support assignment
      </Link>{" "}
      first.
    </p>
  );
}

function Scope({ entities }: { entities: readonly OpeningEntity[] }) {
  const [entityId, setEntityId] = useState<string | null>(null);
  const [currency, setCurrency] = useState<string | null>(null);

  const entity =
    entities.length === 1
      ? entities[0]
      : entities.find(({ id }) => id === entityId);

  const holdings = entity?.currencies ?? [];

  const holding =
    holdings.length === 1
      ? holdings[0]
      : holdings.find((one) => one.currency === currency);

  return (
    <>
      {entities.length > 1 ? (
        <ChoiceField
          label="Legal entity"
          placeholder="Choose a legal entity"
          choices={entities.map(({ id, name }) => ({ value: id, name }))}
          value={entityId}
          onChange={(next) => {
            setEntityId(next);
            setCurrency(null);
          }}
        />
      ) : null}
      {holdings.length > 1 ? (
        <ChoiceField
          key={entity?.id}
          label="Currency"
          placeholder="Choose a currency"
          choices={holdings.map((one) => ({
            value: one.currency,
            name: one.currency.toUpperCase(),
          }))}
          value={currency}
          onChange={setCurrency}
        />
      ) : null}
      {entity && holdings.length === 0 ? <NoAccounts /> : null}
      {entity && holding ? (
        <>
          <YourSetup
            key={`${entity.id}:${holding.currency}`}
            entity={entity}
            holding={holding}
          />
          <ReviewAndStart
            key={`review:${entity.id}:${holding.currency}`}
            entityName={entity.name}
            legalEntityId={entity.id}
            currency={holding.currency}
          />
          <OpeningCorrections
            legalEntityId={entity.id}
            currency={holding.currency}
          />
        </>
      ) : null}
    </>
  );
}

function SetUpFieldAccounts() {
  const queryClient = useQueryClient();
  const isFetching = useIsFetching({ queryKey: FIELD_ACCOUNTS_QUERY_KEY }) > 0;

  const query = useQuery({
    ...useListLoadOptions(OPENINGS_QUERY_KEY),
    queryKey: OPENINGS_QUERY_KEY,
    queryFn: ({ signal }) => loadOpenings(signal),
  });

  const { data, loadError, refreshError } = readKeptLoad(query);

  if (isNoAccess(loadError)) {
    notFound();
  }

  return (
    <PageShell
      title="Set up Field Accounts"
      description="Prepare the first day and review how Field Accounts will begin."
      density="compact"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            runDetached(
              queryClient.invalidateQueries({
                queryKey: FIELD_ACCOUNTS_QUERY_KEY,
              }),
            )
          }
          disabled={isFetching}
          focusableWhenDisabled
        >
          <RefreshCw aria-hidden="true" />
          Refresh
        </Button>
      }
    >
      <div className="flex max-w-3xl flex-col gap-8">
        <p className="max-w-prose text-sm">
          Only accounts that begin at zero can be prepared here. You can’t bring
          in earlier balances. A live start is still blocked. Your preparation
          and review are kept. Back to{" "}
          <Link href="/field-accounts" className="underline underline-offset-4">
            Field Accounts
          </Link>
          .
        </p>
        {loadError ? (
          <ReadProblem title="The setup couldn’t load" description={RETRY} />
        ) : null}
        {refreshError ? (
          <ReadProblem
            warning
            title="Couldn’t refresh the setup"
            description="This is the last reading. It may be out of date."
          />
        ) : null}
        {query.isPending ? (
          <div role="status">
            <span className="sr-only">Loading the setup</span>
            <Skeleton className="h-72 rounded-lg" />
          </div>
        ) : null}
        {data ? <Scope entities={data.legalEntities} /> : null}
      </div>
    </PageShell>
  );
}

export default function SetUpFieldAccountsPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("field_accounts.prepare_opening")) {
    notFound();
  }

  return <SetUpFieldAccounts />;
}
