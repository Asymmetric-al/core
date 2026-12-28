"use client";

import {
  createDefaultEveModelPolicy,
  eveModelPolicyActions,
  eveModelPolicyDocumentSchema,
} from "@asym/api/eve/model-policy";
import {
  eveModelPolicyAnswerSchema,
  eveModelPolicyReceiptSchema,
  eveModelPolicyVersionsAnswerSchema,
} from "@asym/api/eve/model-policy/answer";
import { readKeptLoad, useListLoadOptions } from "@asym/database/load-failure";
import { ownApiFetch } from "@asym/database/own-api";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@asym/ui/components/shadcn/alert-dialog";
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
import { FieldError } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  Select,
  SelectContent,
  SelectControlLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  BadgeDollarSign,
  BrainCircuit,
  ChevronDown,
  Network,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { runDetached } from "../../_lib/route-guards";
import { EveUnavailableSections, useEveSectionReady } from "./section-states";

import type { EveModelPolicyAnswer } from "@asym/api/eve/model-policy/answer";
import type {
  EveModelPolicyAdminView,
  EveModelPolicyRecord,
} from "@asym/api/eve/model-policy/types";
import type { ReactNode } from "react";

import {
  grantReceipt,
  pressGrant,
  resendGrant,
  refuseGrant,
  settleGrant,
  settleShownGrants,
  useUnresolvedGrants,
} from "@/features/mission-control/grant-identity";
import type { GrantBody } from "@/features/mission-control/grant-identity";
import {
  readRoute,
  RefusedWrite,
  unreadAnswer,
  writeRoute,
} from "@/features/mission-control/route-answer";
import { UnconfirmedWriteAlert } from "@/features/mission-control/unconfirmed-write-alert";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";

type EveModelPolicyResponse = EveModelPolicyAnswer;

type OverrideBody = {
  action: "override_budget";
  additionalInputTokens: number;
  additionalOutputTokens: number;
  additionalRequests: number;
  additionalUsdMicros: number;
  expiresAt: string;
  overrideId: string;
  policyId: string;
  reason: string;
  scopeId: string;
  scopeType: "role" | "subagent";
};

type EveModelPolicyMutation =
  | { method: "POST"; body: { policy: unknown } }
  | {
      method: "PATCH";
      body:
        | { action: "evaluate"; policyId: string }
        | {
            action: "activate";
            expectedActivePolicyId: string | null;
            policyId: string;
          }
        | { action: "rollback"; expectedActivePolicyId: string }
        | GrantBody;
    };

function allowanceOf(mutation: EveModelPolicyMutation | undefined) {
  return mutation?.method === "PATCH" &&
    mutation.body.action === "override_budget"
    ? mutation.body
    : undefined;
}

const MODEL_POLICY_QUERY_KEY = ["admin", "eve", "model-policy"] as const;

const OLDER_MODEL_POLICIES_QUERY_KEY = [
  ...MODEL_POLICY_QUERY_KEY,
  "older",
] as const;

const MODEL_POLICY_PATH = "/api/admin/eve/model-policy";

function loadOlderEveModelPolicies(beforeVersion: number) {
  return readRoute(
    () =>
      ownApiFetch(`${MODEL_POLICY_PATH}?beforeVersion=${beforeVersion}`, {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      }),
    eveModelPolicyVersionsAnswerSchema.refine(({ policies }) =>
      policies.every(({ version }) => version < beforeVersion),
    ),
    {
      refused: "Could not load older model-policy versions.",
      unread: unreadAnswer("older model-policy versions"),
    },
  );
}

function loadEveModelPolicy(): Promise<EveModelPolicyResponse> {
  return readRoute(
    () =>
      ownApiFetch(MODEL_POLICY_PATH, {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      }),
    eveModelPolicyAnswerSchema,
    {
      refused: "Could not load Eve model policy.",
      unread: unreadAnswer("Eve model policy"),
    },
  );
}

function mutateEveModelPolicy(
  mutation: EveModelPolicyMutation,
): Promise<EveModelPolicyResponse> {
  const receipt =
    mutation.method === "POST"
      ? eveModelPolicyReceiptSchema({ action: "draft" })
      : eveModelPolicyReceiptSchema(
          "overrideId" in mutation.body
            ? grantReceipt(mutation.body)
            : mutation.body,
        );

  return writeRoute(
    () =>
      ownApiFetch(MODEL_POLICY_PATH, {
        method: mutation.method,
        credentials: "same-origin",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(mutation.body),
      }),
    receipt,
    { refused: "Could not update Eve model policy." },
  );
}

export function EveModelPolicyReadiness({
  data,
}: {
  data: EveModelPolicyAdminView;
}) {
  const evaluatedPolicy =
    data.activePolicy ??
    data.policies.find((policy) => policy.evalStatus !== "not_evaluated");

  const checks = evaluatedPolicy?.evalSummary?.checks ?? [];
  const passedChecks = checks.filter((check) => check.passed).length;

  const subagentOverrides = Object.entries(
    data.activePolicy?.policy.subagentOverrides ?? {},
  );

  let evalHealthVariant: "destructive" | "secondary" | "outline" = "outline";

  if (evaluatedPolicy?.evalStatus === "failed") {
    evalHealthVariant = "destructive";
  } else if (data.activePolicy) {
    evalHealthVariant = "secondary";
  }

  let evalHealthLabel = "Not ready";

  if (data.activePolicy) {
    evalHealthLabel = "Passed";
  } else if (evaluatedPolicy?.evalStatus === "failed") {
    evalHealthLabel = "Failed";
  }

  return (
    <div className="mb-4 grid gap-4 lg:grid-cols-2">
      <section
        id="eve-eval-health"
        aria-labelledby="eve-eval-health-title"
        className="rounded-lg border border-border p-4"
      >
        <div className="flex items-start justify-between gap-3">
          <h3
            id="eve-eval-health-title"
            className="flex items-center gap-2 text-sm font-medium"
          >
            <Activity aria-hidden="true" className="size-4" />
            Eval health
          </h3>
          <Badge variant={evalHealthVariant}>{evalHealthLabel}</Badge>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          {evaluatedPolicy
            ? `Policy v${evaluatedPolicy.version}: ${passedChecks} of ${checks.length} recorded checks passed.`
            : "No policy evaluation has been recorded. Eve remains fail-closed."}
        </p>
      </section>

      <section
        id="eve-subagents"
        aria-labelledby="eve-subagents-title"
        className="rounded-lg border border-border p-4"
      >
        <div className="flex items-start justify-between gap-3">
          <h3
            id="eve-subagents-title"
            className="flex items-center gap-2 text-sm font-medium"
          >
            <Network aria-hidden="true" className="size-4" />
            Subagent policy
          </h3>
          <Badge variant="outline">{subagentOverrides.length} configured</Badge>
        </div>
        {subagentOverrides.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            No active subagent overrides are configured.
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {subagentOverrides.map(([name, override]) => (
              <li
                key={name}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span className="font-medium text-foreground">{name}</span>
                <span className="text-muted-foreground">{override.role}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function PolicyLifecycleRow({
  activePolicyId,
  canManage,
  isPending,
  onMutate,
  policy,
}: {
  activePolicyId?: string;
  canManage: boolean;
  isPending: boolean;
  onMutate: (mutation: EveModelPolicyMutation) => void;
  policy: EveModelPolicyRecord;
}) {
  const actions = eveModelPolicyActions(policy);
  const canEvaluate = canManage && actions.canEvaluate;
  const canActivate = canManage && actions.canActivate;

  const canRollback =
    canManage && actions.canRollback && policy.id === activePolicyId;

  return (
    <li className="space-y-3 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-foreground">
            Policy v{policy.version}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {policy.policyHash.slice(0, 12)} · agent {policy.policy.agentRole} ·
            judge {policy.policy.judgeRole}
          </p>
        </div>
        <div className="flex gap-2">
          <Badge variant={policy.status === "active" ? "default" : "outline"}>
            {policy.status}
          </Badge>
          <Badge
            variant={
              policy.evalStatus === "failed" ? "destructive" : "secondary"
            }
          >
            eval: {policy.evalStatus}
          </Badge>
        </div>
      </div>

      {policy.evalSummary ? (
        <ul className="grid gap-1 text-xs text-muted-foreground md:grid-cols-2">
          {policy.evalSummary.checks.map((check) => (
            <li key={check.id}>
              {check.passed ? "Pass" : "Fail"}: {check.message}
            </li>
          ))}
        </ul>
      ) : null}

      {canEvaluate || canActivate || canRollback ? (
        <div className="flex flex-wrap gap-2">
          {canEvaluate ? (
            <Button
              size="sm"
              variant="outline"
              aria-label={`Run policy eval: Policy v${policy.version}`}
              disabled={isPending}
              onClick={() =>
                onMutate({
                  method: "PATCH",
                  body: { action: "evaluate", policyId: policy.id },
                })
              }
            >
              Run policy eval
            </Button>
          ) : null}
          {canActivate ? (
            <AlertDialog>
              <AlertDialogTrigger
                disabled={isPending}
                render={
                  <Button
                    size="sm"
                    aria-label={`Activate eval-passed policy: Policy v${policy.version}`}
                  >
                    Activate eval-passed policy
                  </Button>
                }
              />
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Activate policy v{policy.version}?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    This changes the app-owned model control plane, retires the
                    prior active version, and creates an accountable audit row.
                    It does not enable Eve or call a model provider.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() =>
                      onMutate({
                        method: "PATCH",
                        body: {
                          action: "activate",
                          policyId: policy.id,
                          expectedActivePolicyId: activePolicyId ?? null,
                        },
                      })
                    }
                  >
                    Confirm activation
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
          {canRollback ? (
            <AlertDialog>
              <AlertDialogTrigger
                disabled={isPending}
                render={
                  <Button
                    size="sm"
                    variant="destructive"
                    aria-label={`Roll back: Policy v${policy.version}`}
                  >
                    Roll back
                  </Button>
                }
              />
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Restore the previous policy?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    The current version will be marked rolled back and its
                    previously evaluated predecessor restored atomically.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    onClick={() =>
                      onMutate({
                        method: "PATCH",
                        body: {
                          action: "rollback",
                          expectedActivePolicyId: policy.id,
                        },
                      })
                    }
                  >
                    Confirm rollback
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

const MODEL_POLICY_SECTIONS = [
  {
    id: "eve-model-policy",
    title: "Model policy",
    description: "Which models Eve may use.",
  },
  {
    id: "eve-eval-health",
    title: "Eval health",
    description: "Test results for the model policy.",
  },
  {
    id: "eve-subagents",
    title: "Subagent policy",
    description: "Helper agents and their overrides.",
  },
] as const;

function EveModelPolicyLoadError({
  message,
  onRetry,
}: {
  message?: string;
  onRetry: () => void;
}) {
  return (
    <Alert variant="destructive">
      <AlertTriangle aria-hidden="true" className="size-4" />
      <AlertTitle>Could not load Eve model policy</AlertTitle>
      <AlertDescription>
        {message ?? "The model-policy store is unavailable."}
        <Button variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function EveModelPolicyActiveAlert({
  activePolicy,
}: {
  activePolicy: EveModelPolicyRecord | null | undefined;
}) {
  if (activePolicy) {
    return (
      <Alert className="mb-4">
        <ShieldCheck aria-hidden="true" className="size-4" />
        <AlertTitle>
          Active policy v{activePolicy.version} is eval-passed
        </AlertTitle>
        <AlertDescription>
          Primary routing remains Vercel AI Gateway. Direct providers are
          fallback-only and are revoked by model-policy kill-switch state.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert className="mb-4">
      <AlertTriangle aria-hidden="true" className="size-4" />
      <AlertTitle>No active model policy</AlertTitle>
      <AlertDescription>
        Eve remains fail-closed. Draft and evaluate a policy before any
        activation can succeed.
      </AlertDescription>
    </Alert>
  );
}

function withActivePolicy({
  activePolicy,
  policies,
}: Pick<EveModelPolicyAdminView, "activePolicy" | "policies">) {
  if (!activePolicy) {
    return policies;
  }

  return policies.some(({ id }) => id === activePolicy.id)
    ? policies.map((policy) =>
        policy.id === activePolicy.id ? activePolicy : policy,
      )
    : [...policies, activePolicy];
}

function EveModelPolicyVersionList({
  activePolicyId,
  canManage,
  isPending,
  onMutate,
  policies,
}: {
  activePolicyId?: string;
  canManage: boolean;
  isPending: boolean;
  onMutate: (mutation: EveModelPolicyMutation) => void;
  policies: EveModelPolicyRecord[];
}) {
  if (policies.length === 0) {
    return (
      <ul className="divide-y divide-border">
        <li className="py-4 text-sm text-muted-foreground">
          No model-policy versions have been drafted.
        </li>
      </ul>
    );
  }

  return (
    <ul className="divide-y divide-border">
      {policies.map((policy) => (
        <PolicyLifecycleRow
          key={policy.id}
          activePolicyId={activePolicyId}
          canManage={canManage}
          isPending={isPending}
          onMutate={onMutate}
          policy={policy}
        />
      ))}
    </ul>
  );
}

function EveModelPolicyVersions({
  data,
  isPending,
  onMutate,
}: {
  data: EveModelPolicyAdminView;
  isPending: boolean;
  onMutate: (mutation: EveModelPolicyMutation) => void;
}) {
  const [showOlder, setShowOlder] = useState(false);
  const { nextBeforeVersion } = data;
  const activePolicyId = data.activePolicy?.id;

  const older = useInfiniteQuery({
    queryKey: [...OLDER_MODEL_POLICIES_QUERY_KEY, nextBeforeVersion],
    queryFn: ({ pageParam }) => loadOlderEveModelPolicies(pageParam),
    initialPageParam: nextBeforeVersion ?? 0,
    getNextPageParam: (page) => page.nextBeforeVersion,
    enabled: (query) =>
      nextBeforeVersion !== undefined &&
      (showOlder || query.state.data !== undefined),
    retry: false,
  });

  const olderPolicies =
    older.data?.pages.flatMap((page) => page.policies) ?? [];

  const rereadOutdated = useEffectEvent((activeId: string | undefined) => {
    const outdated = olderPolicies.some(
      ({ id, status }) => (status === "active") !== (id === activeId),
    );

    if (outdated) {
      runDetached(older.refetch({ cancelRefetch: false }));
    }
  });

  useEffect(() => rereadOutdated(activePolicyId), [activePolicyId]);

  const policies = withActivePolicy({
    activePolicy: data.activePolicy,
    policies: [...data.policies, ...olderPolicies],
  });

  const canShowOlder =
    nextBeforeVersion !== undefined &&
    (!older.data || older.hasNextPage || older.isError);

  const readOlder = () => {
    if (!showOlder && !older.data) {
      setShowOlder(true);
    } else if (older.hasNextPage && !older.isRefetchError) {
      runDetached(older.fetchNextPage());
    } else {
      runDetached(older.refetch());
    }
  };

  return (
    <>
      <EveModelPolicyVersionList
        activePolicyId={activePolicyId}
        canManage={data.canManage}
        isPending={isPending}
        onMutate={onMutate}
        policies={policies}
      />
      {older.isError ? (
        <Alert variant="destructive" className="mt-2">
          <AlertTriangle aria-hidden="true" className="size-4" />
          <AlertTitle>Could not load older versions</AlertTitle>
          <AlertDescription>{older.error.message}</AlertDescription>
        </Alert>
      ) : null}
      {canShowOlder ? (
        <Button
          variant="outline"
          size="sm"
          className="mt-2"
          disabled={older.isFetching}
          focusableWhenDisabled
          onClick={readOlder}
        >
          Show older versions
        </Button>
      ) : null}
    </>
  );
}

function EveModelPolicyDraftCard({
  draftText,
  isPending,
  onDraftTextChange,
  onSubmit,
}: {
  draftText: string;
  isPending: boolean;
  onDraftTextChange: (value: string) => void;
  onSubmit: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          Draft a policy version
        </CardTitle>
        <CardDescription>
          Drafts are immutable. Editing this JSON creates a new version;
          evaluation and activation remain separate deliberate actions.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Collapsible className="flex flex-col gap-4">
          <CollapsibleTrigger
            render={
              <Button variant="outline" className="self-start">
                <ChevronDown aria-hidden="true" />
                Edit policy JSON
              </Button>
            }
          />
          <CollapsibleContent className="flex flex-col gap-4">
            <Textarea
              aria-label="Model policy JSON"
              rows={20}
              value={draftText}
              onChange={(event) => onDraftTextChange(event.target.value)}
            />
            <Button
              className="self-start"
              disabled={isPending}
              onClick={onSubmit}
            >
              Create immutable draft
            </Button>
          </CollapsibleContent>
        </Collapsible>
      </CardContent>
    </Card>
  );
}

function EveModelPolicyOverrideCard({
  isPending,
  overrideMinutes,
  overrideReason,
  overrideRequests,
  overrideScopeId,
  overrideScopeType,
  overrideUsd,
  onOverrideMinutesChange,
  onOverrideReasonChange,
  onOverrideRequestsChange,
  onOverrideScopeIdChange,
  onOverrideScopeTypeChange,
  onOverrideUsdChange,
  onSubmit,
  unresolved,
}: {
  isPending: boolean;
  unresolved: GrantBody[];
  overrideMinutes: string;
  overrideReason: string;
  overrideRequests: string;
  overrideScopeId: string;
  overrideScopeType: "role" | "subagent";
  overrideUsd: string;
  onOverrideMinutesChange: (value: string) => void;
  onOverrideReasonChange: (value: string) => void;
  onOverrideRequestsChange: (value: string) => void;
  onOverrideScopeIdChange: (value: string) => void;
  onOverrideScopeTypeChange: (value: "role" | "subagent") => void;
  onOverrideUsdChange: (value: string) => void;
  onSubmit: (resend: string | null) => boolean;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const scopeIdRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLInputElement>(null);
  const scopeId = overrideScopeId.trim();

  const pending =
    unresolved.find(
      (grant) =>
        grant.scopeType === overrideScopeType && grant.scopeId === scopeId,
    )?.overrideId ?? null;

  const resending = pending !== null;
  const scopeIdMissing = !scopeId;
  const reasonMissing = !resending && !overrideReason.trim();

  const scopeIdError =
    showErrors && scopeIdMissing ? "Enter a scope identifier." : undefined;

  const reasonError =
    showErrors && reasonMissing ? "Enter a reason." : undefined;

  const review = () => {
    if (isPending) {
      return;
    }

    if (scopeIdMissing || reasonMissing) {
      setShowErrors(true);
      (scopeIdMissing ? scopeIdRef : reasonRef).current?.focus();

      return;
    }

    setOpenedFor(pending);
    setConfirmOpen(true);
  };

  const confirm = () => {
    if (pending !== openedFor || !onSubmit(openedFor)) {
      setShowErrors(true);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          <span className="flex items-center gap-2">
            <BadgeDollarSign aria-hidden="true" className="size-5" />
            Emergency budget override
          </span>
        </CardTitle>
        <CardDescription>
          Add a bounded, expiring allowance to one active role or subagent.
          Every override requires the dedicated permission and is audited.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {unresolved.map((grant) => {
          const scope = `${grant.scopeType} ${grant.scopeId}`;

          return (
            <Alert key={grant.overrideId}>
              <AlertTitle>Earlier allowance not confirmed</AlertTitle>
              <AlertDescription>
                <p>
                  An allowance asked for {scope} may have been applied.
                  Confirming an override for {scope} sends that same allowance
                  again, and it is applied at most once.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Start a new allowance instead for ${scope}`}
                  disabled={isPending}
                  onClick={() => settleGrant("model", grant)}
                >
                  Start a new allowance instead
                </Button>
              </AlertDescription>
            </Alert>
          );
        })}
        <form
          noValidate
          className="grid gap-4 md:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            review();
          }}
        >
          <div className="space-y-2">
            <Select
              items={{ role: "Role", subagent: "Subagent" }}
              value={overrideScopeType}
              onValueChange={(value) => {
                if (value === "role" || value === "subagent") {
                  onOverrideScopeTypeChange(value);
                }
              }}
            >
              <SelectControlLabel>Scope type</SelectControlLabel>
              <SelectTrigger id="eve-override-scope-type" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="role">Role</SelectItem>
                <SelectItem value="subagent">Subagent</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="eve-override-scope-id">Scope identifier</Label>
            <Input
              ref={scopeIdRef}
              id="eve-override-scope-id"
              value={overrideScopeId}
              onChange={(event) => onOverrideScopeIdChange(event.target.value)}
              aria-invalid={scopeIdError ? true : undefined}
              aria-describedby={
                scopeIdError ? "eve-override-scope-id-error" : undefined
              }
            />
            {scopeIdError ? (
              <FieldError id="eve-override-scope-id-error">
                {scopeIdError}
              </FieldError>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="eve-override-usd">Additional spend (USD)</Label>
            <Input
              id="eve-override-usd"
              max="100"
              step="0.01"
              inputMode="decimal"
              min="0"
              type="number"
              value={overrideUsd}
              onChange={(event) => onOverrideUsdChange(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="eve-override-requests">
              Additional requests/minute
            </Label>
            <Input
              id="eve-override-requests"
              max="1000"
              min="0"
              type="number"
              value={overrideRequests}
              onChange={(event) => onOverrideRequestsChange(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="eve-override-minutes">Expiry in minutes</Label>
            <Input
              id="eve-override-minutes"
              max="1440"
              min="1"
              type="number"
              value={overrideMinutes}
              onChange={(event) => onOverrideMinutesChange(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="eve-override-reason">Reason</Label>
            <Input
              ref={reasonRef}
              id="eve-override-reason"
              value={overrideReason}
              onChange={(event) => onOverrideReasonChange(event.target.value)}
              aria-invalid={reasonError ? true : undefined}
              aria-describedby={
                reasonError ? "eve-override-reason-error" : undefined
              }
            />
            {reasonError ? (
              <FieldError id="eve-override-reason-error">
                {reasonError}
              </FieldError>
            ) : null}
          </div>
          <div className="md:col-span-2">
            {/* A disabled submit Button is natively disabled and drops focus,
                so it is a plain button while pending; both branches keep one
                DOM node. */}
            {isPending ? (
              <Button
                type="button"
                variant="destructive"
                focusableWhenDisabled
                disabled
              >
                Review emergency override
              </Button>
            ) : (
              <Button type="submit" variant="destructive">
                Review emergency override
              </Button>
            )}
          </div>
        </form>
        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Grant a temporary hard-limit increase?
              </AlertDialogTitle>
              <AlertDialogDescription>
                {openedFor === null
                  ? `This applies only to ${overrideScopeType} ${scopeId}, expires automatically, and creates a permanent accountable audit record. It does not bypass any other governance gate.`
                  : `This sends again the allowance asked for earlier for ${overrideScopeType} ${scopeId}, not the values in the form, and it is applied at most once.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={confirm}>
                Confirm bounded override
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}

type EveModelAllowance = EveModelPolicyAdminView["budgetOverrides"][number];

const AMOUNTS = new Intl.ListFormat("en", { type: "conjunction" });

const USD = new Intl.NumberFormat("en", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
  useGrouping: false,
});

function allowanceAmounts(allowance: EveModelAllowance) {
  return AMOUNTS.format([
    `${USD.format(allowance.additionalUsdMicros / 1_000_000)} USD`,
    `${allowance.additionalRequests} requests`,
    ...(allowance.additionalInputTokens > 0
      ? [`${allowance.additionalInputTokens} input tokens`]
      : []),
    ...(allowance.additionalOutputTokens > 0
      ? [`${allowance.additionalOutputTokens} output tokens`]
      : []),
  ]);
}

function EveModelPolicyAllowances({
  allowances,
}: {
  allowances: EveModelAllowance[];
}) {
  const { formatDateTime } = useLocaleFormat();

  return (
    <section
      id="eve-allowances"
      aria-labelledby="eve-allowances-title"
      className="mb-4 rounded-lg border border-border p-4"
    >
      <h3
        id="eve-allowances-title"
        className="flex items-center gap-2 text-sm font-medium"
      >
        <BadgeDollarSign aria-hidden="true" className="size-4" />
        Emergency allowances
      </h3>
      {allowances.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No emergency allowance is in force.
        </p>
      ) : (
        <ul aria-label="Allowances in force" className="mt-3 space-y-3">
          {allowances.map((allowance) => (
            <li key={allowance.id} className="text-sm">
              <span className="font-medium text-foreground">
                {allowance.scopeType} {allowance.scopeId}
              </span>
              <span className="block text-muted-foreground">
                {allowanceAmounts(allowance)} until{" "}
                {formatDateTime(allowance.expiresAt)}
              </span>
              <span className="block text-muted-foreground">
                {allowance.reason}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function EveModelPolicyLoadedView({
  data,
  draftError,
  draftText,
  mutation,
  overrideMinutes,
  overrideReason,
  overrideRequests,
  overrideScopeId,
  overrideScopeType,
  overrideUsd,
  onDraftTextChange,
  onOverrideMinutesChange,
  onOverrideReasonChange,
  onOverrideRequestsChange,
  onOverrideScopeIdChange,
  onOverrideScopeTypeChange,
  onOverrideUsdChange,
  onSubmitDraft,
  onSubmitOverride,
  refreshErrorMessage,
  onRefreshRetry,
  unconfirmed,
  unresolved,
}: {
  data: EveModelPolicyAdminView;
  unconfirmed: ReactNode;
  unresolved: GrantBody[];
  draftError?: string;
  draftText: string;
  mutation: {
    error: Error | null;
    isPending: boolean;
    mutate: (mutation: EveModelPolicyMutation) => void;
  };
  overrideMinutes: string;
  overrideReason: string;
  overrideRequests: string;
  overrideScopeId: string;
  overrideScopeType: "role" | "subagent";
  overrideUsd: string;
  onDraftTextChange: (value: string) => void;
  onOverrideMinutesChange: (value: string) => void;
  onOverrideReasonChange: (value: string) => void;
  onOverrideRequestsChange: (value: string) => void;
  onOverrideScopeIdChange: (value: string) => void;
  onOverrideScopeTypeChange: (value: "role" | "subagent") => void;
  onOverrideUsdChange: (value: string) => void;
  onSubmitDraft: () => void;
  onSubmitOverride: (resend: string | null) => boolean;
  refreshErrorMessage?: string;
  onRefreshRetry: () => void;
}) {
  return (
    <div className="space-y-6">
      <Card id="eve-model-policy">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle role="heading" aria-level={2}>
                <span className="flex items-center gap-2">
                  <BrainCircuit aria-hidden="true" className="size-5" />
                  Shared model policy
                </span>
              </CardTitle>
              <CardDescription className="mt-1">
                Gateway-primary role policy with immutable versions, independent
                judges, hard limits, eval gates, and rollback.
              </CardDescription>
            </div>
            <Badge variant={data.canManage ? "secondary" : "outline"}>
              {data.canManage ? "ai.settings.manage" : "Read only"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          {unconfirmed}
          {refreshErrorMessage ? (
            <Alert role="status" className="mb-4">
              <AlertTitle>Model policy may be out of date</AlertTitle>
              <AlertDescription>
                <div className="flex flex-wrap items-center gap-2">
                  <span>{refreshErrorMessage}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onRefreshRetry}
                  >
                    Retry
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          ) : null}
          {mutation.error || draftError ? (
            <Alert variant="destructive" className="mb-4">
              <AlertTriangle aria-hidden="true" className="size-4" />
              <AlertTitle>Model-policy update failed</AlertTitle>
              <AlertDescription>
                {draftError ?? mutation.error?.message}
              </AlertDescription>
            </Alert>
          ) : null}
          <EveModelPolicyActiveAlert activePolicy={data.activePolicy} />
          <EveModelPolicyReadiness data={data} />
          <EveModelPolicyAllowances
            allowances={data.budgetOverrides.filter(
              (allowance) => allowance.policyId === data.activePolicy?.id,
            )}
          />
          <EveModelPolicyVersions
            data={data}
            isPending={mutation.isPending}
            onMutate={(nextMutation) => mutation.mutate(nextMutation)}
          />
        </CardContent>
      </Card>

      {data.canManage ? (
        <EveModelPolicyDraftCard
          draftText={draftText}
          isPending={mutation.isPending}
          onDraftTextChange={onDraftTextChange}
          onSubmit={onSubmitDraft}
        />
      ) : null}

      {data.canManage && data.activePolicy ? (
        <EveModelPolicyOverrideCard
          isPending={mutation.isPending}
          overrideMinutes={overrideMinutes}
          overrideReason={overrideReason}
          overrideRequests={overrideRequests}
          overrideScopeId={overrideScopeId}
          overrideScopeType={overrideScopeType}
          overrideUsd={overrideUsd}
          onOverrideMinutesChange={onOverrideMinutesChange}
          onOverrideReasonChange={onOverrideReasonChange}
          onOverrideRequestsChange={onOverrideRequestsChange}
          onOverrideScopeIdChange={onOverrideScopeIdChange}
          onOverrideScopeTypeChange={onOverrideScopeTypeChange}
          onOverrideUsdChange={onOverrideUsdChange}
          onSubmit={onSubmitOverride}
          unresolved={unresolved}
        />
      ) : null}
    </div>
  );
}

export function EveModelPolicyPanel() {
  const queryClient = useQueryClient();

  const [draftText, setDraftText] = useState(() =>
    JSON.stringify(createDefaultEveModelPolicy(), null, 2),
  );

  const [draftError, setDraftError] = useState<string>();

  const [overrideScopeType, setOverrideScopeType] = useState<
    "role" | "subagent"
  >("role");

  const [overrideScopeId, setOverrideScopeId] = useState("agent");
  const [overrideUsd, setOverrideUsd] = useState("1");
  const [overrideRequests, setOverrideRequests] = useState("10");
  const [overrideMinutes, setOverrideMinutes] = useState("60");
  const [overrideReason, setOverrideReason] = useState("");

  const query = useQuery({
    ...useListLoadOptions(MODEL_POLICY_QUERY_KEY, 0),
    queryKey: MODEL_POLICY_QUERY_KEY,
    queryFn: loadEveModelPolicy,
    staleTime: 15_000,
    refetchInterval: 15_000,
  });

  const kept = readKeptLoad(query);
  const reread = useRereadAfterUnknown(MODEL_POLICY_QUERY_KEY, query);
  const unresolved = useUnresolvedGrants("model");

  const rereadOlder = () =>
    runDetached(
      queryClient.invalidateQueries({
        queryKey: OLDER_MODEL_POLICIES_QUERY_KEY,
      }),
    );

  const mutation = useMutation({
    mutationFn: mutateEveModelPolicy,
    onSuccess(data, variables) {
      setDraftError(undefined);
      queryClient.setQueryData(MODEL_POLICY_QUERY_KEY, data);
      rereadOlder();
      const allowance = allowanceOf(variables);

      if (allowance) {
        settleGrant("model", allowance);
      }
    },
    onError(error, variables) {
      reread.afterWriteError(error);
      rereadOlder();
      const allowance = allowanceOf(variables);

      if (allowance && error instanceof RefusedWrite) {
        refuseGrant("model", allowance);
      }
    },
  });

  useEffect(() => {
    settleShownGrants(
      "model",
      unresolved,
      query.data?.budgetOverrides.map((allowance) => allowance.id) ?? [],
    );
  }, [query.data, unresolved]);

  const sending = mutation.isPending
    ? allowanceOf(mutation.variables)?.overrideId
    : undefined;

  useEveSectionReady(kept.data !== undefined, MODEL_POLICY_SECTIONS);

  if (query.isLoading) {
    return (
      <EveUnavailableSections
        sections={MODEL_POLICY_SECTIONS}
        isLoading
        loadingLabel="Loading model policy"
      />
    );
  }

  const unconfirmed = (onReadAgain?: () => void) => (
    <UnconfirmedWriteAlert
      title="Model-policy update not confirmed"
      write={reread.write}
      readFailed={reread.readFailed}
      readLabel="Reload model policy"
      onReadAgain={onReadAgain}
    />
  );

  if (!kept.data) {
    return (
      <div className="space-y-6">
        {unconfirmed()}
        <EveModelPolicyLoadError
          message={kept.loadError?.message ?? query.error?.message}
          onRetry={reread.readAgain}
        />
        <EveUnavailableSections
          sections={MODEL_POLICY_SECTIONS}
          isLoading={false}
          loadingLabel="Loading model policy"
        />
      </div>
    );
  }

  const data = kept.data;

  const submitDraft = () => {
    try {
      const policy = eveModelPolicyDocumentSchema.parse(JSON.parse(draftText));
      setDraftError(undefined);
      mutation.mutate({ method: "POST", body: { policy } });
    } catch {
      setDraftError("Draft JSON must satisfy the versioned policy schema.");
    }
  };

  const submitOverride = (resend: string | null) => {
    if (!data.activePolicy) {
      return false;
    }

    const policyId = data.activePolicy.id;
    const minutes = Number(overrideMinutes);
    const scopeId = overrideScopeId.trim();
    const scope = { scopeType: overrideScopeType, scopeId };

    const body =
      resend === null
        ? pressGrant("model", scope, (overrideId): OverrideBody => ({
            action: "override_budget",
            overrideId,
            policyId,
            scopeType: overrideScopeType,
            scopeId,
            additionalUsdMicros: Math.round(Number(overrideUsd) * 1_000_000),
            additionalInputTokens: 0,
            additionalOutputTokens: 0,
            additionalRequests: Number(overrideRequests),
            expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
            reason: overrideReason,
          }))
        : resendGrant("model", scope, resend);

    if (!body) {
      return false;
    }

    mutation.mutate({ method: "PATCH", body });

    return true;
  };

  return (
    <EveModelPolicyLoadedView
      data={data}
      draftError={draftError}
      draftText={draftText}
      mutation={{
        error: reread.settledError(mutation.error),
        isPending: mutation.isPending || reread.unavailable,
        mutate: mutation.mutate,
      }}
      unconfirmed={unconfirmed(reread.readAgain)}
      refreshErrorMessage={kept.refreshError?.message}
      onRefreshRetry={reread.readAgain}
      overrideMinutes={overrideMinutes}
      overrideReason={overrideReason}
      overrideRequests={overrideRequests}
      overrideScopeId={overrideScopeId}
      overrideScopeType={overrideScopeType}
      overrideUsd={overrideUsd}
      onDraftTextChange={setDraftText}
      onOverrideMinutesChange={setOverrideMinutes}
      onOverrideReasonChange={setOverrideReason}
      onOverrideRequestsChange={setOverrideRequests}
      onOverrideScopeIdChange={setOverrideScopeId}
      onOverrideScopeTypeChange={setOverrideScopeType}
      onOverrideUsdChange={setOverrideUsd}
      onSubmitDraft={submitDraft}
      onSubmitOverride={submitOverride}
      unresolved={unresolved.filter((grant) => grant.overrideId !== sending)}
    />
  );
}
