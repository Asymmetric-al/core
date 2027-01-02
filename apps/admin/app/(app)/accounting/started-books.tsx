"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Hourglass } from "lucide-react";

import { Accounts } from "./accounts";
import { EarlierBookChecks } from "./book-check";
import { BooksFunds } from "./books-funds";
import { CostReleases } from "./cost-releases";
import { Designations } from "./designations";
import { Entries } from "./entries";
import { NATIVE_WORDS } from "./native-words";
import { PayoutReleases } from "./payout-releases";
import { Periods } from "./periods";
import { ProcessorMoney } from "./processor-money";
import { RefundReleases } from "./refund-releases";
import { Releases } from "./releases";
import { Restrictions } from "./restrictions";
import { MoneyToDecide } from "./settle-money";
import { ChartStatus, useChart } from "./use-chart";

import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";

function StillToDecide({ policy }: Pick<AccountingChart, "policy">) {
  if (!policy || policy.notDecided.length === 0) {
    return null;
  }

  return (
    <Alert role="note">
      <Hourglass aria-hidden="true" />
      <AlertTitle>Some rules aren’t decided yet</AlertTitle>
      <AlertDescription>
        <p>Anything that needs one of these waits until you decide it:</p>
        <ul className="list-disc gap-x-8 pl-5 sm:columns-2">
          {policy.notDecided.map((choice) => (
            <li key={choice}>{NATIVE_WORDS[choice].title}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

export function StartedBooks({
  canManage,
  canDecide,
}: {
  canManage: boolean;
  canDecide: boolean;
}) {
  const reading = useChart();
  const { chart } = reading;

  return (
    <>
      <ChartStatus {...reading} />
      {chart?.state === "native" ? (
        <>
          <StillToDecide policy={chart.policy} />
          <Releases legalEntityId={chart.legalEntityId} />
          <RefundReleases legalEntityId={chart.legalEntityId}>
            <MoneyToDecide chart={chart} canManage={canManage} />
          </RefundReleases>
          <CostReleases legalEntityId={chart.legalEntityId} />
          <PayoutReleases
            legalEntityId={chart.legalEntityId}
            funds={chart.funds}
            canManage={canManage}
          />
          <ProcessorMoney legalEntityId={chart.legalEntityId} />
          <Periods canManage={canManage} />
          <Entries chart={chart} canManage={canManage} canDecide={canDecide} />
          <Restrictions chart={chart} canManage={canManage} />
          <Accounts chart={chart} canManage={canManage} />
          <BooksFunds funds={chart.funds} />
          <Designations chart={chart} canManage={canManage} />
          <EarlierBookChecks />
        </>
      ) : null}
    </>
  );
}
