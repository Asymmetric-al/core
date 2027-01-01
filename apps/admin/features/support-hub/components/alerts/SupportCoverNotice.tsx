"use client";

import type { SupportCover } from "@asym/api/admin/support-hub/answers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";

import type { SupportReadOutcome } from "../../lib/api-client";

const list = new Intl.ListFormat("en", { type: "conjunction" });

export interface CoverState {
  data: SupportCover | undefined;
  isError: boolean;
  refetch: () => Promise<SupportReadOutcome>;
}

export function needsCoverNotice({ data, isError }: CoverState): boolean {
  return data
    ? data.inboxes.some(({ people }) => people.length === 0)
    : isError;
}

export function SupportCoverNotice({ cover }: { cover: CoverState }) {
  const { data, isError, refetch } = cover;

  if (!data) {
    return isError ? (
      <Alert role="status">
        <AlertTitle>Can’t tell who covers the inboxes</AlertTitle>
        <AlertDescription>
          <p>Support Hub couldn’t load it. Conversations still arrive here.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              refetch().catch(globalThis.reportError);
            }}
          >
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    ) : null;
  }

  const uncovered = data.inboxes.filter(({ people }) => people.length === 0);

  if (uncovered.length === 0) {
    return null;
  }

  const names = list.format(uncovered.map(({ name }) => name));
  const isOne = uncovered.length === 1;
  const them = isOne ? "it" : "them";

  return (
    <Alert role="status">
      <AlertTitle>
        {isOne ? "Inbox not covered" : "Inboxes not covered"}
      </AlertTitle>
      <AlertDescription>
        <p className="wrap-anywhere">
          {`Nobody covers the ${names} ${isOne ? "inbox" : "inboxes"}.`}
        </p>
        <p>
          New conversations still arrive and wait here until someone takes them.
          {data.staff
            ? ""
            : ` Ask an administrator to choose who covers ${them}.`}
        </p>
        {data.staff ? (
          <Link
            href="/support/settings/inbox"
            className={buttonVariants({ variant: "link" })}
          >
            {`Choose who covers ${them}`}
          </Link>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
