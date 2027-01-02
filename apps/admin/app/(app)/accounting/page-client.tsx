"use client";

import { RELEASE_BLOCKED } from "@asym/api/admin/accounting/releases-answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  BookOpen,
  CircleCheck,
  CircleDashed,
  CreditCard,
  HandCoins,
  Inbox,
  Landmark,
  PackageCheck,
  RefreshCw,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  ACCOUNTING_QUERY_KEY,
  isAlreadyStarted,
  isNoAccess,
  startAccountingSetup,
} from "./accounting-api";
import { BankActivity } from "./bank";
import { BookCheckSection } from "./book-check";
import { Books, useBooks } from "./books";
import { NOT_MANAGED, booksInAsym, stateWords } from "./books-words";
import { ConnectionSection } from "./connection";
import { ReturnNotice } from "./connection-problem";
import { CorrectionRules } from "./correction-rules";
import { ACCOUNTING_BLOCKS, NoAccess } from "./doorway-states";
import { DonorTermsSection } from "./donor-terms";
import { FundMappingSection } from "./fund-mapping";
import { GiftRules } from "./gift-rules";
import { Moment } from "./moment";
import { reconciliationHref } from "./reconciliation/reconciliation-address";
import { reportHref } from "./reports/report-address";
import { payoutsHref } from "./settlements/payout-address";
import { usePayoutsStatus } from "./settlements/use-payouts";
import { SetsOfBooks } from "./sets-of-books";
import { EvidenceUploadsAllowed } from "./evidence-file";
import { StartedBooks } from "./started-books";
import { useAccountingDoorway } from "./use-accounting-doorway";
import { useBankStatus } from "./use-bank";
import { useBookChanges, useConnectResult } from "./use-connection";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import type {
  AccountingAuthority,
  AccountingBlock,
  AccountingDoorwayAnswer,
  AccountingSource,
  ReadyForAccounting,
} from "@asym/api/admin/accounting/answer";

const TITLE = "Accounting";

const BOOKS_TITLE = "Books";

interface RecordWords {
  title: string;
  description: ReactNode;
  status: string;
  icon: LucideIcon;
}

const RECORDS: Record<AccountingAuthority["authority"], RecordWords> = {
  source_records: {
    title: "Gifts in Asym",
    description: (
      <>
        Gifts and refunds are in{" "}
        <Link href="/contributions">Contributions</Link>.
      </>
    ),
    status: "Not checked here yet",
    icon: HandCoins,
  },
  payment_processor: {
    title: "Payment processor",
    description: (
      <>
        Fees and payouts from the service that takes your payments are in{" "}
        <Link href={payoutsHref({})}>Payouts</Link>.
      </>
    ),
    status: "Not read yet",
    icon: CreditCard,
  },
  bank: {
    title: "Bank",
    description: "Money your bank received or paid out.",
    status: "Not set up yet",
    icon: Landmark,
  },
  asym_release: {
    title: "Asym releases",
    description: "Entries your team approves to send to your books.",
    status: "Not available yet",
    icon: PackageCheck,
  },
};

const RELEASES_IN_ASYM = {
  description: "Gifts your team released and posted to your books.",
  status: "Listed above",
};

const SOURCES: Record<AccountingSource["source"], string> = {
  posted_contributions: "Gifts",
  credit_adjustments: "Donor credit changes",
  deposit_groups: "Check and cash deposits",
  expense_handoffs: "Expenses and reimbursements",
};

const SOURCE_STATUS: Record<AccountingSource["status"], string> = {
  ready: "Accounting can use these records.",
  partly_ready:
    "Accounting can use some of these records. Asym has to connect the rest first.",
  not_recorded: "Asym has to connect these to accounting first.",
  disabled: "Turned off for now. Asym has to turn it back on.",
  contract_unsupported:
    "Accounting can’t read these records yet. Asym has to update them.",
  entity_not_attributed:
    "These records don’t name your legal entity yet. Asym has to add it.",
  evidence_stale: "The last check is out of date. Asym has to check again.",
};

const GIFTS_STATUS: Partial<typeof SOURCE_STATUS> = {
  not_recorded: RELEASE_BLOCKED.not_recorded,
  disabled: RELEASE_BLOCKED.disabled,
  evidence_stale: RELEASE_BLOCKED.evidence_stale,
};

const sourceWords = ({ source, status }: AccountingSource) =>
  (source === "posted_contributions" ? GIFTS_STATUS[status] : undefined) ??
  SOURCE_STATUS[status];

const SOURCE_LABELS: Partial<Record<AccountingSource["status"], string>> = {
  ready: "Ready",
  partly_ready: "Partly connected",
};

function Shell({
  actions,
  children,
}: {
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <PageShell
      title={TITLE}
      description="See what’s ready for your accounting books."
      density="compact"
      actions={actions}
    >
      {children}
    </PageShell>
  );
}

function Loading() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <Skeleton className="h-72 rounded-lg" />
      <Skeleton className="h-96 rounded-lg" />
    </div>
  );
}

function Blocked({ reason }: { reason: AccountingBlock }) {
  const { title, description } = ACCOUNTING_BLOCKS[reason];
  const [connectResult] = useConnectResult();

  return (
    <>
      {connectResult ? <ReturnNotice result={connectResult} /> : null}
      <Alert role="note">
        <AlertCircle aria-hidden="true" />
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{description}</AlertDescription>
      </Alert>
    </>
  );
}

function RecordItem({ title, description, status, icon: Icon }: RecordWords) {
  return (
    <Item variant="outline" aria-label={`${title}: ${status}`}>
      <ItemMedia variant="icon">
        <Icon aria-hidden="true" />
      </ItemMedia>
      <ItemContent className="min-w-48">
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {description}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Badge variant="outline">
          {title === BOOKS_TITLE ? null : <CircleDashed aria-hidden="true" />}
          {status}
        </Badge>
      </ItemActions>
    </Item>
  );
}

function RecordList({
  authorities,
  booksStatus,
  bankStatus,
  payoutsStatus,
  keptInAsym,
}: {
  authorities: readonly AccountingAuthority[];
  booksStatus: string;
  bankStatus: string;
  payoutsStatus: string;
  keptInAsym: boolean;
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-lg font-semibold tracking-tight">
          Accounting records
        </h2>
        <p className="text-sm text-muted-foreground">
          Each one is kept separately. A change in one never changes another.
        </p>
      </div>
      <ItemGroup aria-labelledby={headingId} className="gap-3">
        {authorities.map(({ authority }) => (
          <RecordItem
            key={authority}
            {...RECORDS[authority]}
            {...(keptInAsym && authority === "asym_release"
              ? RELEASES_IN_ASYM
              : {})}
            {...(authority === "bank" ? { status: bankStatus } : {})}
            {...(authority === "payment_processor"
              ? { status: payoutsStatus }
              : {})}
          />
        ))}
        <RecordItem
          title={BOOKS_TITLE}
          description="Where your organization keeps the books of this legal entity."
          status={booksStatus}
          icon={BookOpen}
        />
      </ItemGroup>
    </section>
  );
}

function SourceList({ sources }: { sources: readonly AccountingSource[] }) {
  const headingId = useId();
  const allReady = sources.every(({ status }) => status === "ready");

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-lg font-semibold tracking-tight">
          What accounting can use
        </h2>
        {allReady ? null : (
          <p className="text-sm text-muted-foreground">
            There’s nothing for your team to turn on. Until these are ready,
            keep your books the way you do today.
          </p>
        )}
      </div>
      <ItemGroup aria-labelledby={headingId} className="gap-3">
        {sources.map(({ source, status }) => {
          const ready = status === "ready";
          const label = SOURCE_LABELS[status] ?? "Not ready";
          const Icon = ready ? CircleCheck : CircleDashed;

          return (
            <Item
              key={source}
              variant="outline"
              size="sm"
              aria-label={`${SOURCES[source]}: ${label}`}
            >
              <ItemContent className="min-w-48">
                <ItemTitle>{SOURCES[source]}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {sourceWords({ source, status })}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Badge variant={ready ? "success" : "outline"}>
                  <Icon aria-hidden="true" />
                  {label}
                </Badge>
              </ItemActions>
            </Item>
          );
        })}
      </ItemGroup>
    </section>
  );
}

function ReconciliationLink() {
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3"
    >
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-lg font-semibold tracking-tight">
          Bank reconciliation
        </h2>
        <p className="text-sm text-muted-foreground">
          Show that your books and a bank statement say the same, to the cent.
        </p>
      </div>
      <ButtonLink
        variant="outline"
        render={<Link href={reconciliationHref()} />}
      >
        Open reconciliations
      </ButtonLink>
    </section>
  );
}

function ReportsLink({ legalEntityId }: { legalEntityId: string }) {
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3"
    >
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-lg font-semibold tracking-tight">
          Reports
        </h2>
        <p className="text-sm text-muted-foreground">
          Trial balance, financial position and activities by fund. Every figure
          opens the lines behind it.
        </p>
      </div>
      <ButtonLink
        variant="outline"
        render={<Link href={reportHref({ entity: legalEntityId })} />}
      >
        Open reports
      </ButtonLink>
    </section>
  );
}

function SetupProblem({ error }: { error: Error }) {
  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {isUnknownOutcome(error)
          ? "Setup isn’t confirmed"
          : "Setup didn’t start"}
      </AlertTitle>
      <AlertDescription>{error.message}</AlertDescription>
    </Alert>
  );
}

function AlreadyStarted({ shown }: { shown: boolean }) {
  return (
    <Alert role="status">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Setup was already started</AlertTitle>
      <AlertDescription>
        {shown
          ? "This page now shows the latest."
          : "Refresh this page to see the latest."}
      </AlertDescription>
    </Alert>
  );
}

function setupTitle(started: boolean, someReady: boolean) {
  if (!someReady) {
    return "Nothing is ready for accounting yet";
  }

  return started ? "Accounting setup has started" : "You can start setup";
}

function booksStatusOf(started: boolean, books: ReturnType<typeof useBooks>) {
  if (!started) {
    return NOT_MANAGED;
  }

  if (books.data?.state === "found") {
    return stateWords(books.data.books);
  }

  return books.isPending ? "Checking…" : "Couldn’t check";
}

function Doorway({
  doorway,
  canManage,
  canConfirm,
}: {
  doorway: ReadyForAccounting;
  canManage: boolean;
  canConfirm: boolean;
}) {
  const queryClient = useQueryClient();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [commandId, setCommandId] = useState(() => crypto.randomUUID());
  const { legalEntity, setup, freshness, authorities, sources } = doorway;
  const started = setup.status === "started";

  const someReady = sources.some(
    ({ status }) => status === "ready" || status === "partly_ready",
  );

  const books = useBooks(started);
  const { status: bankStatus, filesCanBeAdded } = useBankStatus(legalEntity.id);
  const payoutsStatus = usePayoutsStatus(legalEntity.id);
  const [connectResult, clearConnectResult] = useConnectResult();

  const [connecting, setConnecting] = useState(false);
  const known = books.data?.state === "found" ? books.data.books : null;
  const inAsym = known ? booksInAsym(known) : null;

  const bookChanges = useBookChanges(
    known !== null && known.state !== "not_managed",
  );

  const changes =
    bookChanges.data?.state === "found" ? bookChanges.data.changes : undefined;

  const waiting = started && books.isPending;

  const start = useMutation({
    mutationFn: () =>
      startAccountingSetup({
        legalEntityId: legalEntity.id,
        expectedRevision: setup.revision,
        commandId,
      }),
    onSuccess: async ({ legalEntityId, revision, startedAt }) => {
      queryClient.setQueryData<AccountingDoorwayAnswer>(
        ACCOUNTING_QUERY_KEY,
        (answer) =>
          answer?.state === "found" &&
          answer.doorway.legalEntity.id === legalEntityId
            ? {
                ...answer,
                doorway: {
                  ...answer.doorway,
                  setup: { status: "started", revision, startedAt },
                },
              }
            : answer,
      );
      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
      heading.current?.focus();
    },
    onError: async (error) => {
      if (!isUnknownOutcome(error)) {
        setCommandId(crypto.randomUUID());
      }

      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });

      const latest =
        queryClient.getQueryData<AccountingDoorwayAnswer>(ACCOUNTING_QUERY_KEY);

      if (
        latest?.state === "found" &&
        latest.doorway.setup.status === "started"
      ) {
        heading.current?.focus();
      }
    },
  });

  const alreadyStarted = isAlreadyStarted(start.error);

  return (
    <div className="flex flex-col gap-8">
      {started ? <BookCheckSection /> : null}
      {connectResult && !known && !waiting ? (
        <ReturnNotice result={connectResult} />
      ) : null}
      <section aria-labelledby={headingId} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold tracking-tight outline-none"
          >
            Ready for Accounting
          </h2>
          <p className="text-sm text-muted-foreground wrap-anywhere">
            {legalEntity.name}
          </p>
        </div>
        {alreadyStarted ? <AlreadyStarted shown={started} /> : null}
        {start.error && !alreadyStarted && !started ? (
          <SetupProblem error={start.error} />
        ) : null}
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Inbox aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{setupTitle(started, someReady)}</EmptyTitle>
            <EmptyDescription>
              {setup.startedAt ? (
                <>
                  Setup started <Moment at={setup.startedAt} />. Where your
                  books are kept and the rules for your gifts are below.
                </>
              ) : (
                "Start setup to choose how your books record gifts. This doesn’t send anything or change any gift."
              )}
            </EmptyDescription>
          </EmptyHeader>
          {started ? null : (
            <EmptyContent>
              {canManage ? (
                <Button
                  onClick={() => start.mutate()}
                  disabled={start.isPending}
                  focusableWhenDisabled
                >
                  {start.isPending ? "Starting…" : "Start setup"}
                </Button>
              ) : (
                <p className="text-muted-foreground">
                  Ask an administrator of this organization to start setup.
                </p>
              )}
            </EmptyContent>
          )}
        </Empty>
      </section>
      <SourceList sources={sources} />
      {started ? (
        <Books
          answer={books}
          canManage={canManage}
          changePlanned={changes?.refusal === "change_scheduled"}
        />
      ) : null}
      {known ? <SetsOfBooks answer={bookChanges} /> : null}
      {inAsym === "books_exist" ? (
        <>
          <ReportsLink legalEntityId={legalEntity.id} />
          <ReconciliationLink />
          <EvidenceUploadsAllowed value={filesCanBeAdded}>
            <StartedBooks canManage={canManage} canDecide={canConfirm} />
          </EvidenceUploadsAllowed>
        </>
      ) : null}
      {started ? <GiftRules canConfirm={canConfirm} /> : null}
      {inAsym ? <CorrectionRules canConfirm={canConfirm} /> : null}
      {started ? (
        <DonorTermsSection
          canDecide={canConfirm}
          keptInAsym={inAsym === "books_exist"}
        />
      ) : null}
      {known && (!inAsym || connectResult || connecting) ? (
        <ConnectionSection
          canManage={canManage}
          blockedBy={inAsym}
          changes={changes}
          changesPending={bookChanges.isLoading}
          result={connectResult}
          onStep={() => {
            clearConnectResult();
            setConnecting(true);
          }}
        />
      ) : null}
      {inAsym ? <FundMappingSection canManage={canManage} /> : null}
      <BankActivity legalEntityId={legalEntity.id} canManage={canManage} />
      <RecordList
        authorities={authorities}
        booksStatus={booksStatusOf(started, books)}
        bankStatus={bankStatus}
        payoutsStatus={payoutsStatus}
        keptInAsym={inAsym === "books_exist"}
      />
      <div className="flex flex-col gap-1 text-sm text-muted-foreground">
        <p role="status">
          Checked <Moment at={freshness.observedAt} />
        </p>
        <p>This page is a summary, not the accounting record.</p>
      </div>
    </div>
  );
}

function AccountingContent({
  canManage,
  canConfirm,
}: {
  canManage: boolean;
  canConfirm: boolean;
}) {
  const queryClient = useQueryClient();

  const accounting = useAccountingDoorway();

  const refresh = () =>
    runDetached(
      queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY }),
    );

  if (isNoAccess(accounting.error)) {
    return <NoAccess />;
  }

  const { data } = accounting;

  if (!data) {
    return (
      <Shell>
        {accounting.isError ? (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertTitle>Accounting couldn’t load</AlertTitle>
            <AlertDescription>
              <p>Check your connection and try again.</p>
              <Button variant="outline" size="sm" onClick={refresh}>
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <Loading />
        )}
      </Shell>
    );
  }

  return (
    <Shell
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={refresh}
          disabled={accounting.isFetching}
          focusableWhenDisabled
        >
          <RefreshCw aria-hidden="true" />
          Refresh
        </Button>
      }
    >
      <div className="flex flex-col gap-6">
        {accounting.isError ? (
          <Alert variant="warning">
            <AlertCircle aria-hidden="true" />
            <AlertTitle>Couldn’t refresh</AlertTitle>
            <AlertDescription>
              This is the last reading. It may be out of date.
            </AlertDescription>
          </Alert>
        ) : null}
        {data.state === "blocked" ? (
          <Blocked reason={data.reason} />
        ) : (
          <Doorway
            doorway={data.doorway}
            canManage={canManage}
            canConfirm={canConfirm}
          />
        )}
      </div>
    </Shell>
  );
}

export default function AccountingPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("accounting.view")) {
    return <NoAccess />;
  }

  return (
    <AccountingContent
      canManage={capabilities.includes("accounting.manage_setup")}
      canConfirm={capabilities.includes("accounting.confirm_policy")}
    />
  );
}
