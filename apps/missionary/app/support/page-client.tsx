"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { PageHeader } from "@asym/ui/components/page-header";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useId, useLayoutEffect } from "react";

import { RecordedSupport } from "./recorded-support";
import { ReadProblem } from "../resources/resource-states";

import { useOwnSupport } from "@/components/own-support-data";

import type {
  OwnSupportAccount,
  OwnSupportAccounts,
} from "@asym/api/field-accounts/own-answer";

const TITLE = "Support account";
const TAB_TITLE = `${TITLE} | Missionary Dashboard`;

function TabTitle() {
  useLayoutEffect(() => {
    let given = document.title;

    const keep = () => {
      if (document.title && document.title !== TAB_TITLE) {
        given = document.title;
        document.title = TAB_TITLE;
      }
    };

    const observer = new MutationObserver(keep);
    observer.observe(document.head, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    keep();

    return () => {
      observer.disconnect();

      if (document.title === TAB_TITLE) {
        document.title = given;
      }
    };
  }, []);

  return null;
}

function NotFound() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <h1>Page not found</h1>
        </EmptyTitle>
        <EmptyDescription>
          This page may have moved. Check the address or return home.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <ButtonLink render={<Link href="/" />}>Return home</ButtonLink>
      </EmptyContent>
    </Empty>
  );
}

function Account({
  account,
  observedAt,
}: {
  account: OwnSupportAccount;
  observedAt: string;
}) {
  const titleId = useId();

  if (account.status !== "not_started") {
    return (
      <Item variant="outline" aria-labelledby={titleId}>
        <ItemContent className="min-w-0">
          <h2 dir="auto" id={titleId} className="text-base font-semibold">
            <bdi>{account.legalEntityName}</bdi> ·{" "}
            {account.currency.toUpperCase()}
          </h2>
          {account.status === "published" ? (
            <RecordedSupport account={account} observedAt={observedAt} />
          ) : (
            <p dir="auto">
              We couldn’t read this account. Check again later or ask your
              finance team.
            </p>
          )}
        </ItemContent>
      </Item>
    );
  }

  return (
    <Item variant="outline" aria-labelledby={titleId}>
      <ItemContent className="min-w-0">
        <ItemTitle id={titleId}>{account.legalEntityName}</ItemTitle>
        <p>Your support account hasn’t started yet</p>
        <p className="text-muted-foreground">
          Kept in {account.currency.toUpperCase()}
        </p>
      </ItemContent>
    </Item>
  );
}

function Accounts({ accounts, observedAt }: OwnSupportAccounts) {
  const { formatDateTime } = useLocaleFormat();

  return (
    <div className="flex max-w-2xl flex-col gap-4 wrap-anywhere">
      <ItemGroup aria-label="Support accounts" className="gap-3">
        {accounts.map((account) => (
          <Account
            key={account.fieldAccountId}
            account={account}
            observedAt={observedAt}
          />
        ))}
      </ItemGroup>
      {accounts.every((account) => account.status === "not_started") ? (
        <p className="text-sm text-muted-foreground">
          There’s nothing for you to do. Gifts go on as before.
        </p>
      ) : null}
      <p role="status" className="text-sm text-muted-foreground">
        Checked{" "}
        <time dateTime={observedAt}>
          {formatDateTime(observedAt, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        </time>
      </p>
    </div>
  );
}

export default function SupportPage() {
  const own = useOwnSupport({ enabled: true });

  if (own.data?.state === "not_found") {
    return <NotFound />;
  }

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 pb-20 rtl:text-right">
      {own.data ? (
        <div dir="auto">
          <PageHeader
            title={TITLE}
            description="Your organization’s own record of the support it sets aside for your ministry. It isn’t a bank account."
          />
        </div>
      ) : null}
      <ReadProblem load={own} />
      {own.data ? (
        <>
          <TabTitle />
          {own.data.state === "multiple" ? (
            <p dir="auto" role="status" className="max-w-prose">
              This page can’t show your support accounts separately yet. Contact
              the finance team at your organization for details.
            </p>
          ) : (
            <Accounts {...own.data} />
          )}
        </>
      ) : null}
      {own.isPending ? (
        <div role="status">
          <span className="sr-only">Loading this page</span>
          <Skeleton aria-busy="true" className="h-20 max-w-2xl rounded-lg" />
        </div>
      ) : null}
    </div>
  );
}
