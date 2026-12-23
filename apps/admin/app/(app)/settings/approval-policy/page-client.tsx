"use client";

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

function ApprovalPolicyScreen() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: APPROVAL_POLICY_QUERY_KEY,
    queryFn: ({ signal }) => loadApprovalPolicy(signal),
  });

  if (query.data) {
    return (
      <Shell>
        <div className="flex flex-col gap-2 text-sm">
          <p>
            <span className="font-medium">Now: </span>
            {currentRuleText(query.data, query.data.source)}
          </p>
          <p className="text-muted-foreground">
            A second person catches mistakes and protects both the money and the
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
        <Alert variant="destructive" role="alert">
          <AlertTitle>The approval policy didn’t load</AlertTitle>
          <AlertDescription>
            <p>{query.error.message}</p>
            <div className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => runDetached(query.refetch())}
              >
                Try again
              </Button>
            </div>
          </AlertDescription>
        </Alert>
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
