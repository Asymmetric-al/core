"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import type {
  AccountingReport,
  BeforeOpening,
} from "@asym/api/admin/accounting/reports-answer";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { useId } from "react";

import { ChoiceField } from "../choice-field";
import { useMonthName } from "../moment";
import { REPORT_NAMES, reportHref } from "./report-address";
import type { ReportAddress } from "./report-address";
import { REPORT_TITLES } from "./report-words";

const ALL_FUNDS = "all";

export function ReportLinks({ address }: { address: ReportAddress | null }) {
  return (
    <nav aria-label="Reports" className="flex flex-wrap gap-2 print:hidden">
      {REPORT_NAMES.map((report) => (
        <ButtonLink
          key={report}
          variant={report === address?.report ? "secondary" : "outline"}
          aria-current={report === address?.report ? "page" : undefined}
          render={<Link href={reportHref({ ...address, report })} />}
        >
          {REPORT_TITLES[report]}
        </ButtonLink>
      ))}
      <ButtonLink
        variant={address === null ? "secondary" : "outline"}
        aria-current={address === null ? "page" : undefined}
        render={<Link href="/accounting/reports/auditor" />}
      >
        For your auditor
      </ButtonLink>
    </nav>
  );
}

export function ReportChoices({
  address,
  books,
  report,
  names,
  onChoose,
}: {
  address: ReportAddress;
  books: BeforeOpening;
  report: AccountingReport | null;
  names: ReadonlyMap<string, string>;
  onChoose: (address: ReportAddress) => void;
}) {
  const id = useId();
  const monthName = useMonthName();

  const newestFirst = [...books.months].sort((one, other) =>
    other.periodStart.localeCompare(one.periodStart),
  );

  const through = address.through ?? report?.lastMonth ?? "";
  const last = newestFirst.find(({ periodStart }) => periodStart === through);

  const firstMonths = last
    ? newestFirst.filter(
        ({ periodStart, fiscalYearStart }) =>
          periodStart <= last.periodStart &&
          fiscalYearStart === last.fiscalYearStart,
      )
    : [];

  const from = address.from ?? report?.firstMonth ?? last?.fiscalYearStart;

  const choiceOf = ({ periodStart }: (typeof newestFirst)[number]) => ({
    value: periodStart,
    label: monthName(periodStart),
  });

  return (
    <div
      role="group"
      aria-label="What to show"
      className="grid gap-3 sm:grid-cols-3 print:hidden"
    >
      {address.report === "activities" && last ? (
        <ChoiceField
          id={`${id}-from`}
          label="From"
          placeholder="Choose a month"
          choices={firstMonths.map(choiceOf)}
          value={
            firstMonths.find(({ periodStart }) => periodStart === from)
              ?.periodStart ?? ""
          }
          onChange={(next) => onChoose({ ...address, through, from: next })}
        />
      ) : null}
      <ChoiceField
        id={`${id}-through`}
        label="Through the end of"
        placeholder="Choose a month"
        choices={newestFirst.map(choiceOf)}
        value={last ? through : ""}
        onChange={(next) => {
          const chosen = newestFirst.find(
            ({ periodStart }) => periodStart === next,
          );

          const keepsFirst =
            address.from !== null &&
            chosen !== undefined &&
            address.from <= next &&
            address.from >= chosen.fiscalYearStart;

          onChoose({
            ...address,
            through: next,
            from: keepsFirst ? address.from : null,
          });
        }}
      />
      {address.report !== "trial-balance" && report ? (
        <ChoiceField
          id={`${id}-fund`}
          label="Fund"
          placeholder="Choose a fund"
          choices={[
            { value: ALL_FUNDS, label: "All funds" },
            ...report.funds.map(({ fundId }) => ({
              value: fundId,
              label: names.get(fundId) ?? "",
            })),
          ]}
          value={
            address.fund === null || names.has(address.fund)
              ? (address.fund ?? ALL_FUNDS)
              : ""
          }
          onChange={(fund) =>
            onChoose({ ...address, fund: fund === ALL_FUNDS ? null : fund })
          }
        />
      ) : null}
    </div>
  );
}
