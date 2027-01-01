"use client";

import { ORGANIZATION_SEARCH_MAX } from "@asym/api/operator/tenant-answers";
import type {
  OperatorOrganization,
  OrganizationStatus,
  OrganizationStatusAnswer,
  OrganizationStatusChange,
} from "@asym/api/operator/tenant-answers";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import {
  isSessionRefusedRead,
  operatorOrganizationsKey,
  readOperatorOrganizations,
} from "./operator-organizations-api";
import { OrganizationStatusDialog } from "./organization-status-dialog";
import type { StatusChange } from "./organization-status-dialog";
import { recordedAt } from "./recorded-at";
import { SessionRefusedAlert } from "./session-refused-alert";

import {
  NOT_CONFIRMED,
  UnconfirmedWriteAlert,
} from "@/features/mission-control/unconfirmed-write-alert";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";
import { runDetached } from "@/lib/detached";

const READ_AGAIN = "Read the list again";

const STATUSES = {
  active: {
    label: "Active",
    variant: "success",
    changes: [
      { status: "suspended", label: "Suspend" },
      { status: "closed", label: "Close" },
    ],
  },
  suspended: {
    label: "Suspended",
    variant: "warning",
    changes: [
      { status: "active", label: "Reactivate" },
      { status: "closed", label: "Close" },
    ],
  },
  closed: { label: "Closed", variant: "outline", changes: [] },
} as const satisfies Record<
  OrganizationStatus,
  {
    label: string;
    variant: "success" | "warning" | "outline";
    changes: readonly { status: OrganizationStatus; label: string }[];
  }
>;

function StatusHistory({
  name,
  history,
}: {
  name: string;
  history: OrganizationStatusChange[];
}) {
  return (
    <Collapsible className="flex flex-col items-start gap-2">
      <CollapsibleTrigger
        aria-label={`Status history of ${name}`}
        render={<Button type="button" variant="ghost" size="sm" />}
      >
        Status history
      </CollapsibleTrigger>
      <CollapsibleContent className="w-full">
        <ol className="flex flex-col gap-3 border-l pl-3 text-sm">
          {history.map((change) => (
            <li key={change.id} className="flex flex-col gap-0.5">
              <span className="font-medium">
                {STATUSES[change.from].label} to {STATUSES[change.to].label}
              </span>
              <span className="wrap-anywhere">{change.reason}</span>
              <span className="text-xs wrap-anywhere text-muted-foreground">
                <time dateTime={change.changedAt}>
                  {recordedAt(change.changedAt)}
                </time>
                {change.changedBy ? ` · ${change.changedBy}` : null}
              </span>
            </li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}

function OrganizationRow({
  organization,
  held,
  onChange,
}: {
  organization: OperatorOrganization;
  held: boolean;
  onChange: (status: OrganizationStatus) => void;
}) {
  const nameId = useId();
  const { label, variant, changes } = STATUSES[organization.status];

  return (
    <li
      aria-labelledby={nameId}
      className="flex flex-col gap-3 rounded-lg border p-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p id={nameId} className="text-sm font-medium wrap-anywhere">
            {organization.name}
          </p>
          <p
            dir="ltr"
            className="font-mono text-xs wrap-anywhere text-muted-foreground"
          >
            {organization.slug}
          </p>
          <p
            dir="ltr"
            className="font-mono text-xs wrap-anywhere text-muted-foreground"
          >
            {organization.id}
          </p>
        </div>
        <Badge variant={held ? "outline" : variant}>
          {held ? NOT_CONFIRMED : label}
        </Badge>
      </div>
      {changes.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {changes.map((change) => (
            <Button
              key={change.label}
              type="button"
              variant="outline"
              size="sm"
              disabled={held}
              aria-label={`${change.label} ${organization.name}`}
              onClick={() => onChange(change.status)}
            >
              {change.label}
            </Button>
          ))}
        </div>
      ) : null}
      {organization.history.length > 0 ? (
        <StatusHistory
          name={organization.name}
          history={organization.history}
        />
      ) : null}
    </li>
  );
}

function outcomeText(name: string, answer: OrganizationStatusAnswer) {
  return answer.changed
    ? `${name} is ${answer.status}.`
    : `${name} was already ${answer.status}. Nothing changed.`;
}

export function OperatorOrganizationsPanel({
  onCheckSession,
}: {
  onCheckSession: () => void;
}) {
  const titleId = useId();
  const searchId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const settled = useRef(false);
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [change, setChange] = useState<StatusChange | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const list = useQuery({
    queryKey: [...operatorOrganizationsKey, search],
    queryFn: () => readOperatorOrganizations(search),
    retry: false,
    staleTime: 0,
  });

  const reread = useRereadAfterUnknown(
    operatorOrganizationsKey,
    list,
    (things, data) => {
      const stored = data?.organizations.filter(({ id }) =>
        things.includes(id),
      );

      setMessage(
        stored
          ?.map(({ name, status }) => `${name} is ${status} now.`)
          .join(" ") ?? null,
      );
    },
  );

  const readList = () => runDetached(list.refetch());

  function checkSession() {
    setChange(null);
    onCheckSession();
    readList();
  }

  function settle(outcome: string | null) {
    settled.current = true;
    setMessage(outcome);
    setChange(null);
  }

  return (
    <section aria-labelledby={titleId}>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2
              ref={headingRef}
              id={titleId}
              tabIndex={-1}
              className="text-lg font-semibold tracking-tight outline-none"
            >
              Organizations
            </h2>
          </CardTitle>
          <CardDescription>
            Suspend, reactivate or close an organization. Each change needs a
            reason and is recorded in the organization’s audit log.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form
            role="search"
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              setMessage(null);

              if (typed.trim() === search) {
                readList();
              } else {
                setSearch(typed.trim());
              }
            }}
          >
            <div className="min-w-0 flex-1">
              <Field>
                <FieldLabel htmlFor={searchId}>Find an organization</FieldLabel>
                <Input
                  id={searchId}
                  type="search"
                  value={typed}
                  maxLength={ORGANIZATION_SEARCH_MAX}
                  placeholder="Name, slug or ID"
                  onChange={(event) => setTyped(event.target.value)}
                />
              </Field>
            </div>
            <Button type="submit" variant="outline">
              Search
            </Button>
          </form>

          {message ? (
            <Alert role="status">
              <AlertDescription>{message}</AlertDescription>
            </Alert>
          ) : null}

          {reread.write ? (
            <UnconfirmedWriteAlert
              title="The status change may have been made"
              write={reread.write}
              readFailed={reread.readFailed}
              readLabel={READ_AGAIN}
              onReadAgain={reread.readAgain}
            />
          ) : null}

          {list.isPending ? (
            <div className="flex flex-col gap-2" aria-busy="true">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : null}

          {list.isError && isSessionRefusedRead(list.error) ? (
            <SessionRefusedAlert onCheckSession={checkSession} />
          ) : null}

          {list.isError && !isSessionRefusedRead(list.error) ? (
            <Alert variant="destructive">
              <AlertTitle>{list.error.message}</AlertTitle>
              <AlertDescription>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={readList}
                >
                  {READ_AGAIN}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          {list.isSuccess && list.data.organizations.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {search
                ? `No organization matches “${search}”.`
                : "There are no organizations yet."}
            </p>
          ) : null}

          {list.isSuccess && list.data.organizations.length > 0 ? (
            <ul aria-labelledby={titleId} className="flex flex-col gap-2">
              {list.data.organizations.map((organization) => (
                <OrganizationRow
                  key={organization.id}
                  organization={organization}
                  held={reread.held(organization.id)}
                  onChange={(status) => {
                    settled.current = false;
                    setMessage(null);
                    setChange({ organization, status });
                  }}
                />
              ))}
            </ul>
          ) : null}

          {list.isSuccess && list.data.more ? (
            <p className="text-sm text-muted-foreground">
              More organizations match than are shown. Search for a name, slug
              or ID to find the others.
            </p>
          ) : null}
        </CardContent>
      </Card>
      <OrganizationStatusDialog
        change={change}
        finalFocus={() =>
          settled.current ? (headingRef.current ?? true) : true
        }
        onClose={() => setChange(null)}
        onChanged={(answer) => {
          settle(change ? outcomeText(change.organization.name, answer) : null);
          readList();
        }}
        onUnconfirmed={(error) => {
          const id = change?.organization.id;
          settle(null);
          reread.afterWriteError(
            error,
            id,
            (data) => data?.organizations.some((row) => row.id === id) ?? false,
          );
        }}
        onRefused={readList}
        onCheckSession={checkSession}
      />
    </section>
  );
}
