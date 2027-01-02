"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { BookOpen } from "lucide-react";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";
import { isNoAccess } from "../accounting-api";
import { ACCOUNTING_BLOCKS, NoAccess } from "../doorway-states";
import { ReadingFailed } from "../reading-failed";
import { useAccountingDoorway } from "../use-accounting-doorway";

import type { AccountingDoorwayAnswer } from "@asym/api/admin/accounting/answer";

export interface Frame {
  readonly title: string;
  readonly description: string;
}

export function ReportShell({
  frame,
  actions,
  children,
}: {
  frame: Frame;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <PageShell
      title={frame.title}
      description={frame.description}
      density="compact"
      headerClassName="print:hidden"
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

export function Notice({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <Alert role="note">
      <BookOpen aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export const NotOurBooks = ({ what }: { what: string }) => (
  <Notice title="Asym doesn’t keep these books">
    {what} from books kept in Asym. The Accounting page says where this legal
    entity keeps its books.
  </Notice>
);

type Organization = Extract<
  AccountingDoorwayAnswer,
  { state: "found" }
>["doorway"]["legalEntity"];

function ReadDoorway({
  frame,
  loading,
  children,
}: {
  frame: Frame;
  loading: ReactNode;
  children: (organization: Organization) => ReactNode;
}) {
  const { data, error, refetch } = useAccountingDoorway();

  if (isNoAccess(error)) {
    return <NoAccess />;
  }

  if (!data) {
    return error ? (
      <ReportShell frame={frame}>
        <ReadingFailed
          title="Accounting couldn’t load"
          onRetry={() => runDetached(refetch())}
        />
      </ReportShell>
    ) : (
      loading
    );
  }

  if (data.state === "blocked") {
    const { title, description } = ACCOUNTING_BLOCKS[data.reason];

    return (
      <ReportShell frame={frame}>
        <Notice title={title}>{description}</Notice>
      </ReportShell>
    );
  }

  return children(data.doorway.legalEntity);
}

export function ReportDoorway(given: Parameters<typeof ReadDoorway>[0]) {
  const { capabilities } = useMC();

  return capabilities.includes("accounting.view") ? (
    <ReadDoorway {...given} />
  ) : (
    <NoAccess />
  );
}
