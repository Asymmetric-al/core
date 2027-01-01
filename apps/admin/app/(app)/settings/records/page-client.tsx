"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { notFound } from "next/navigation";
import { useRef, useState } from "react";
import type { RefObject } from "react";

import { Moment } from "../../_lib/moment";
import { runDetached } from "../../_lib/route-guards";
import { isNoAccess } from "../../field-accounts/field-accounts-api";
import { ReadProblem } from "../../field-accounts/read-problem";
import { Choice } from "./choice";
import { LegalHolds } from "./legal-holds";
import { NeedsReview } from "./needs-review";
import { RecordCopy } from "./record-copy";
import { useRecordsPanel } from "./record-list";
import { RECORDS_QUERY_KEY, useRecords } from "./records-api";
import { useRecordsDialog } from "./records-dialog";
import { RecordsPolicy } from "./records-policy";

import type { RecordEntity } from "@asym/api/field-accounts/records/answer";

function EntityRecords({
  entity,
  others,
  observedAt,
  canChange,
  notice,
  onSaved,
}: {
  entity: RecordEntity;
  others: readonly RecordEntity[];
  observedAt: string;
  canChange: boolean;
  notice: RefObject<HTMLElement | null>;
  onSaved: (words: string) => void;
}) {
  const { ask, dialog } = useRecordsDialog(entity, observedAt, notice, onSaved);
  const { onOpen, panel } = useRecordsPanel(entity.id, observedAt, notice);
  const onAsk = canChange ? ask : null;

  return (
    <>
      <NeedsReview entity={entity} others={others} onOpen={onOpen} />
      <RecordsPolicy
        entity={entity}
        observedAt={observedAt}
        onAsk={onAsk}
        onOpen={onOpen}
      />
      <LegalHolds holds={entity.holds} onAsk={onAsk} />
      <RecordCopy kinds={entity.kinds} />
      {dialog}
      {panel}
    </>
  );
}

function RecordsScreen({ seesFieldAccounts }: { seesFieldAccounts: boolean }) {
  const queryClient = useQueryClient();
  const notice = useRef<HTMLParagraphElement>(null);
  const [said, setSaid] = useState({ words: "", count: 0 });
  const [chosen, setChosen] = useState<string | null>(null);
  const query = useRecords();
  const isFetching = useIsFetching({ queryKey: RECORDS_QUERY_KEY }) > 0;
  const { data, isPaused } = query;

  if (isNoAccess(query.error)) {
    notFound();
  }

  const entities = data?.legalEntities ?? [];
  const entity = entities.find(({ id }) => id === chosen) ?? entities[0];

  return (
    <PageShell
      title="Records & exports"
      description="How long Asym keeps the records of Field Accounts, and why."
      density="compact"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setSaid(({ count }) => ({ words: "", count }));
            runDetached(
              queryClient.invalidateQueries({ queryKey: RECORDS_QUERY_KEY }),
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
        <div className="flex w-full flex-col gap-2">
          <p className="max-w-prose text-sm">
            This isn’t legal advice. Your organization decides with its own
            advisers what it has to keep, and looks after its own copies.
            {seesFieldAccounts ? (
              <>
                {" "}
                Back to{" "}
                <Link
                  href="/field-accounts"
                  className="underline underline-offset-4"
                >
                  Field Accounts
                </Link>
                .
              </>
            ) : null}
          </p>
          {data ? (
            <p className="text-sm text-muted-foreground">
              Checked <Moment at={data.observedAt} />
            </p>
          ) : null}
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
        {query.isLoadingError ? (
          <ReadProblem
            title="The records couldn’t load"
            description="Check your connection, then use Refresh to try again."
          />
        ) : null}
        {query.isRefetchError && !isPaused ? (
          <ReadProblem
            warning
            title="Couldn’t refresh the records"
            description="What you see may be out of date. Use Refresh before you change anything."
          />
        ) : null}
        {query.isPending && !isPaused ? (
          <div role="status" className="flex w-full flex-col gap-3">
            <span className="sr-only">Loading the records</span>
            <Skeleton className="h-32 rounded-lg" />
            <Skeleton className="h-64 rounded-lg" />
          </div>
        ) : null}
        {entity && entities.length > 1 ? (
          <div className="w-full sm:max-w-sm">
            <Choice
              label="Legal entity"
              options={entities.map(({ id, name }) => ({
                value: id,
                label: name,
              }))}
              value={entity.id}
              onChange={setChosen}
            />
          </div>
        ) : null}
        {data && entity ? (
          <EntityRecords
            key={entity.id}
            entity={entity}
            others={entities.filter((other) => other !== entity)}
            observedAt={data.observedAt}
            canChange={!isPaused && !query.isRefetchError}
            notice={notice}
            onSaved={(words) =>
              setSaid(({ count }) => ({ words, count: count + 1 }))
            }
          />
        ) : null}
      </div>
    </PageShell>
  );
}

export default function RecordsPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("field_accounts.manage_records")) {
    notFound();
  }

  return (
    <RecordsScreen
      seesFieldAccounts={capabilities.includes("field_accounts.view")}
    />
  );
}
