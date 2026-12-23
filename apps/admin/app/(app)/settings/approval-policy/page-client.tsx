"use client";

import type { ApprovalPolicySettings } from "@asym/api/admin/contribution-operations/approval-policy-answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";

import {
  APPROVAL_POLICY_QUERY_KEY,
  loadApprovalPolicy,
} from "./approval-policy-api";
import { ApprovalPolicyForm } from "./approval-policy-form";

import { currentRuleText } from "@/features/approval-policy/approval-policy-text";

function Shell({ children }: { children: ReactNode }) {
  return (
    <PageShell
      title="Refund & Correction Approval Policy"
      description="Who must approve before a refund or a correction of a posted gift is carried out."
      density="compact"
    >
      <div className="flex max-w-2xl flex-col gap-8">{children}</div>
    </PageShell>
  );
}

function ReadProblem({
  message,
  note,
  onRetry,
  title,
}: {
  title: string;
  message: string;
  note?: string;
  onRetry: () => void;
}) {
  return (
    <Alert variant="destructive" role="alert">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{message}</p>
        {note ? <p>{note}</p> : null}
        <div className="pt-2">
          <Button type="button" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function ApprovalPolicyScreen() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: APPROVAL_POLICY_QUERY_KEY,
    queryFn: ({ signal }) => loadApprovalPolicy(signal),
  });

  const retry = () => runDetached(query.refetch());

  if (query.data) {
    return (
      <Shell>
        {query.isError ? (
          <ReadProblem
            title="The approval policy wasn’t read again"
            message={query.error.message}
            note="What you see below may be out of date."
            onRetry={retry}
          />
        ) : null}
        <div className="flex flex-col gap-2 text-sm">
          <p>
            <span className="font-medium">
              {query.isError ? "Last known:" : "Now:"}
            </span>{" "}
            {currentRuleText(query.data, query.data.source)}
          </p>
          <p className="text-muted-foreground">
            One approver suits a small office: one authorized person can act at
            once, with a reason, a confirmation and a record every time. A
            second person catches mistakes and protects both the money and the
            people who handle it. An amount keeps small fixes quick and asks for
            a second person only when more is at stake.
          </p>
          <p className="text-muted-foreground">
            This page is the only place to change the policy. Contribution pages
            show the rule and link here.
          </p>
        </div>
        <ApprovalPolicyForm
          settings={query.data}
          onSaved={(saved) => {
            queryClient.setQueryData<ApprovalPolicySettings>(
              APPROVAL_POLICY_QUERY_KEY,
              (known) => known && { ...known, ...saved, source: "chosen" },
            );
          }}
          onSettled={() =>
            queryClient.invalidateQueries({
              queryKey: APPROVAL_POLICY_QUERY_KEY,
            })
          }
        />
      </Shell>
    );
  }

  return (
    <Shell>
      {query.isError ? (
        <ReadProblem
          title="The approval policy didn’t load"
          message={query.error.message}
          onRetry={retry}
        />
      ) : (
        <div
          role="status"
          aria-label="Loading the approval policy"
          className="flex flex-col gap-3"
        >
          <Skeleton className="h-6 w-60" />
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      )}
    </Shell>
  );
}

export default function ApprovalPolicyPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("contributions.manage_settings")) {
    return (
      <Shell>
        <Alert role="note">
          <AlertTitle>You can’t change this policy</AlertTitle>
          <AlertDescription>
            <p>
              An administrator of your organization can. Ask them which rule
              holds now.
            </p>
            <div className="pt-2">
              <ButtonLink variant="outline" render={<Link href="/" />}>
                Go to home
              </ButtonLink>
            </div>
          </AlertDescription>
        </Alert>
      </Shell>
    );
  }

  return <ApprovalPolicyScreen />;
}
