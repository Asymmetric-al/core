"use client";

import {
  TenantLink as Link,
  useTenantRouter,
} from "@asym/auth/tenant-navigation";
import type { AccountingReport } from "@asym/api/admin/accounting/reports-answer";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, BookOpen, Printer } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useCallback, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";
import {
  ACCOUNTING_QUERY_KEY,
  isNoAccess,
  loadAccounting,
} from "../accounting-api";
import { ACCOUNTING_BLOCKS, NoAccess } from "../doorway-states";
import { Moment, useDayName, useMonthName } from "../moment";
import { ReadingFailed } from "../reading-failed";
import { Activities } from "./activities";
import { FigureLines } from "./figure-lines";
import { FinancialPosition } from "./financial-position";
import { readAddress, reportHref } from "./report-address";
import type { ReportAddress } from "./report-address";
import { ReportChoices, ReportLinks } from "./report-choices";
import { Missing, NewerEntries, WorkingReport } from "./report-state";
import { OpenFigure } from "./report-table";
import type { Opened } from "./report-table";
import { REPORT_TITLES, fundNames, workingReasons } from "./report-words";
import { gapsQueryKey, isRefused } from "./reports-api";
import { TrialBalance } from "./trial-balance";
import { useReport } from "./use-reports";

const LIGHT_ON_PAPER =
  "print:p-0 print:text-black print:[--border:var(--color-black)] print:[--card-foreground:var(--color-black)] print:[--card:transparent] print:[--foreground:var(--color-black)] print:[--muted-foreground:var(--color-black)] print:[--muted:transparent] print:[--warning:var(--color-black)]";

function Shell({
  actions,
  children,
}: {
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <PageShell
      title="Accounting reports"
      description="What your books in Asym say. Every figure opens the lines behind it."
      density="compact"
      headerClassName="print:hidden"
      className={LIGHT_ON_PAPER}
      breadcrumbs={
        <ButtonLink
          variant="outline"
          size="sm"
          render={<Link href="/accounting" />}
        >
          Back to Accounting
        </ButtonLink>
      }
      actions={actions}
    >
      {children}
    </PageShell>
  );
}

function ReportSkeleton() {
  return (
    <div role="status" aria-label="Loading the report">
      <Skeleton className="h-96 rounded-lg" />
    </div>
  );
}

export function ReportsLoading() {
  return (
    <Shell>
      <ReportSkeleton />
    </Shell>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Alert role="note">
      <BookOpen aria-hidden="true" />
      <AlertTitle className="line-clamp-none">{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

interface Organization {
  id: string;
  name: string;
}

function usePeriodWords(report: AccountingReport, address: ReportAddress) {
  const dayName = useDayName();
  const monthName = useMonthName();
  const { months, firstMonth, lastMonth } = report;

  const end =
    months.find(({ periodStart }) => periodStart === lastMonth)?.periodEnd ??
    lastMonth;

  if (address.report !== "activities") {
    return `As of ${dayName(end)}`;
  }

  return firstMonth === lastMonth
    ? monthName(lastMonth)
    : `${monthName(firstMonth)} through ${monthName(lastMonth)}`;
}

function ShownReport({
  report,
  address,
  organization,
  readAt,
  reading,
  onReadAgain,
}: {
  report: AccountingReport;
  address: ReportAddress;
  organization: Organization;
  readAt: number;
  reading: boolean;
  onReadAgain: () => void;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [open, setOpen] = useState(false);
  const monthName = useMonthName();
  const dayName = useDayName();
  const period = usePeriodWords(report, address);
  const names = fundNames(report.funds);

  const fund = report.funds.find(({ fundId }) => fundId === address.fund);
  const fundName = fund ? names.get(fund.fundId) : undefined;
  const reasons = workingReasons(report, monthName);
  const title = REPORT_TITLES[address.report];
  const about = [period, fundName].filter(Boolean).join(", ");
  const caption = `${title}. ${about}`;

  const openFigure = useCallback((next: Opened) => {
    setOpened(next);
    setOpen(true);
  }, []);

  const readAgain = () => {
    setOpen(false);
    heading.current?.focus();
    onReadAgain();
  };

  if (address.fund !== null && !fund) {
    return (
      <Notice title="This fund has nothing in your books for these months">
        Choose another fund or a later month.
      </Notice>
    );
  }

  return (
    <article aria-labelledby={headingId} className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold tracking-tight outline-none"
          >
            {title}
          </h2>
          {reasons.length > 0 ? (
            <Badge variant="outline">Working report</Badge>
          ) : null}
        </div>
        <p className="text-sm wrap-anywhere">{organization.name}</p>
        {fundName ? (
          <p className="text-sm wrap-anywhere">Fund: {fundName}</p>
        ) : null}
        <p className="text-sm">
          {period}
          {address.report === "trial-balance"
            ? `. Income and expenses since ${dayName(report.firstMonth)}.`
            : null}
        </p>
        <p className="text-sm text-muted-foreground">
          Read <Moment at={new Date(readAt).toISOString()} />
        </p>
      </header>
      <WorkingReport reasons={reasons} />
      <NewerEntries report={report} reading={reading} onReadAgain={readAgain} />
      <OpenFigure value={openFigure}>
        {address.report === "trial-balance" ? (
          <TrialBalance report={report} caption={caption} />
        ) : null}
        {address.report === "financial-position" ? (
          <FinancialPosition
            report={report}
            caption={caption}
            fund={fund ?? null}
            names={names}
          />
        ) : null}
        {address.report === "activities" ? (
          <Activities
            report={report}
            caption={caption}
            fund={fund ?? null}
            names={names}
            hrefOf={(fundId) => reportHref({ ...address, fund: fundId })}
          />
        ) : null}
      </OpenFigure>
      <Missing report={report} />
      <FigureLines
        report={report}
        opened={opened}
        open={open}
        about={about}
        onClose={() => setOpen(false)}
        onReadAgain={readAgain}
      />
    </article>
  );
}

function Reports({
  address: given,
  organization,
}: {
  address: ReportAddress;
  organization: Organization;
}) {
  const queryClient = useQueryClient();
  const router = useTenantRouter();
  const dayName = useDayName();
  const { report: name, from, through, fund } = given;
  const legalEntityId = organization.id;
  const address = { ...given, entity: legalEntityId };

  const onMonthChosen = useCallback(
    (lastMonth: string) =>
      router.replace(
        reportHref({
          entity: legalEntityId,
          report: name,
          from,
          through: lastMonth,
          fund,
        }),
      ),
    [from, fund, legalEntityId, name, router],
  );

  const query = useReport(
    { legalEntityId, firstMonth: from, lastMonth: through },
    onMonthChosen,
  );

  const { data, error, isFetching, isPlaceholderData, dataUpdatedAt } = query;
  const report = data?.state === "found" ? data.report : null;
  const current = isPlaceholderData ? null : data;

  const readAgain = async () => {
    const again = await query.refetch();

    if (again.data?.state === "found") {
      await queryClient.invalidateQueries({
        queryKey: gapsQueryKey(legalEntityId, again.data.report.lastMonth),
      });
    }
  };

  const books = data?.state === "before_opening" ? data.books : report;

  return (
    <Shell
      actions={
        current?.state === "found" ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => globalThis.print()}
          >
            <Printer aria-hidden="true" />
            Print
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-6">
        <ReportLinks address={address} />
        {books ? (
          <ReportChoices
            address={address}
            books={books}
            report={report}
            names={fundNames(report?.funds ?? [])}
            onChoose={(next) => router.push(reportHref(next))}
          />
        ) : null}
        {isRefused(error) && error ? (
          <Alert role="note">
            <AlertCircle aria-hidden="true" />
            <AlertTitle className="line-clamp-none">
              There’s no report for these months
            </AlertTitle>
            <AlertDescription>
              <p>{error.message}</p>
              <ButtonLink
                variant="outline"
                size="sm"
                render={
                  <Link
                    href={reportHref({
                      entity: legalEntityId,
                      report: name,
                      fund,
                    })}
                  />
                }
              >
                Show the last full month
              </ButtonLink>
            </AlertDescription>
          </Alert>
        ) : null}
        {error && !isRefused(error) ? (
          <ReadingFailed
            title={
              current
                ? "This report couldn’t be read again"
                : "This report couldn’t load"
            }
            old={Boolean(current)}
            onRetry={() => runDetached(readAgain())}
          />
        ) : null}
        {!current && !error ? <ReportSkeleton /> : null}
        {current?.state === "found" ? (
          <ShownReport
            key={`${name}-${fund ?? ""}`}
            report={current.report}
            address={address}
            organization={organization}
            readAt={dataUpdatedAt}
            reading={isFetching}
            onReadAgain={() => runDetached(readAgain())}
          />
        ) : null}
        {current?.state === "before_opening" ? (
          <Notice
            title={`Asym’s books start on ${dayName(current.books.openingDate)}`}
          >
            Asym has no figures from before that day. Choose a later month.
          </Notice>
        ) : null}
        {current?.state === "books_not_started" ? (
          <Notice title="Asym doesn’t keep these books">
            These reports come from books kept in Asym. The Accounting page says
            where this legal entity keeps its books.
          </Notice>
        ) : null}
        {current?.state === "blocked" ? (
          <Notice title="Accounting isn’t set up yet">
            Start setup on the Accounting page first.
          </Notice>
        ) : null}
      </div>
    </Shell>
  );
}

function ReportsContent() {
  const address = readAddress(new URLSearchParams(useSearchParams()));

  const { data, error, refetch } = useQuery({
    queryKey: ACCOUNTING_QUERY_KEY,
    queryFn: ({ signal }) => loadAccounting(signal),
    retry: false,
  });

  if (isNoAccess(error)) {
    return <NoAccess />;
  }

  if (!data) {
    return error ? (
      <Shell>
        <ReadingFailed
          title="Accounting couldn’t load"
          onRetry={() => runDetached(refetch())}
        />
      </Shell>
    ) : (
      <ReportsLoading />
    );
  }

  if (data.state === "blocked") {
    const { title, description } = ACCOUNTING_BLOCKS[data.reason];

    return (
      <Shell>
        <Notice title={title}>{description}</Notice>
      </Shell>
    );
  }

  const { legalEntity } = data.doorway;

  if (address.entity !== null && address.entity !== legalEntity.id) {
    return (
      <Shell>
        <Notice title="This report isn’t in your books">
          <p>The address names a legal entity you can’t open here.</p>
          <ButtonLink
            variant="outline"
            size="sm"
            render={<Link href={reportHref({ entity: legalEntity.id })} />}
          >
            Open your reports
          </ButtonLink>
        </Notice>
      </Shell>
    );
  }

  return <Reports address={address} organization={legalEntity} />;
}

export default function ReportsPage() {
  const { capabilities } = useMC();

  return capabilities.includes("accounting.view") ? (
    <ReportsContent />
  ) : (
    <NoAccess />
  );
}
