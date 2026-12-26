"use client";

import { EVE_POLICY_ACTION_IDS } from "@asym/api/eve/approval-budget/types";
import {
  eveApprovalBudgetAnswerSchema,
  eveApprovalBudgetReceiptSchema,
} from "@asym/api/eve/approval-budget/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import type { DateInput } from "@asym/lib/hooks/use-locale-format";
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
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import { Gauge, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";

import { EveSectionEmpty } from "./section-states";

import type { EveApprovalBudgetAnswer } from "@asym/api/eve/approval-budget/answer";
import type {
  EveBudgetScopeType,
  EvePolicyActionId,
} from "@asym/api/eve/approval-budget/types";

import {
  grantReceipt,
  pressGrant,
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

const NUMBER_FORMATTER = new Intl.NumberFormat();

const USD_FORMATTER = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

type ResponseBody = EveApprovalBudgetAnswer;

type Approval = ResponseBody["approvals"][number];

type OverrideBody = {
  action: "override_budget";
  overrideId: string;
  scopeType: EveBudgetScopeType;
  scopeId: string;
  additionalRequests: number;
  additionalUsdMicros: number;
  additionalInputTokens: number;
  additionalOutputTokens: number;
  expiresAt: string;
  reason: string;
};

type MutationBody =
  | {
      action: "execute";
      actionId: EvePolicyActionId;
      approvalId?: string;
      targetKey: string;
    }
  | {
      action: "request_approval";
      actionId: EvePolicyActionId;
      targetKey: string;
    }
  | {
      action: "decide_approval";
      approvalId: string;
      approved: boolean;
      reason: string;
    }
  | GrantBody;

const QUERY_KEY = ["admin", "eve", "approval-budget"] as const;

const ACTION_LABELS: Record<EvePolicyActionId, string> = {
  "engineering.github_merge.execute": "Run strict GitHub auto-merge",
  "engineering.github_operation.write": "Run governed GitHub operation",
  "engineering.review_artifact.write": "Write engineering review artifact",
  "engineering.shared_context.resolve": "Resolve shared-context conflict",
  "engineering.shared_context.write": "Write shared run context",
  "engineering.subagent.delegate": "Delegate to specialist subagent",
  "engineering.dynamic_workflow.execute": "Execute governed dynamic workflow",
  "engineering.monitor.collect": "Collect engineering-health evidence",
  "engineering.notification.deliver": "Deliver an operator notification",
  "product.internal_status.write": "Write product/admin internal status",
  "memory.advisory.write": "Write advisory memory tracer",
  "product.donor.write": "Attempt stricter donor-data class",
};

const ACTION_LABELS_MAP = new Map<string, string>(
  Object.entries(ACTION_LABELS),
);

function operationalModeVariant(
  mode: string,
): "default" | "destructive" | "secondary" {
  if (mode === "allow") {
    return "default";
  }

  return mode === "deny" ? "destructive" : "secondary";
}

function policyDecisionVariant(
  decision: string,
): "default" | "secondary" | "destructive" {
  if (decision === "allow") {
    return "default";
  }

  return decision === "pause" ? "secondary" : "destructive";
}

const POLICY_PATH = "/api/admin/eve/approval-budget";

function loadPolicy(): Promise<ResponseBody> {
  return readRoute(
    () =>
      ownApiFetch(POLICY_PATH, {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      }),
    eveApprovalBudgetAnswerSchema,
    {
      refused: "Could not load Eve approval and budget policy.",
      unread: unreadAnswer("Eve approval and budget policy"),
    },
  );
}

function changePolicy(body: MutationBody): Promise<ResponseBody> {
  return writeRoute(
    () =>
      ownApiFetch(POLICY_PATH, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    eveApprovalBudgetReceiptSchema(
      "overrideId" in body ? grantReceipt(body) : body,
    ),
    { refused: "Could not apply Eve approval and budget policy." },
  );
}

const TARGET_KEY_PATTERN = /^[a-zA-Z0-9:_-]+$/;

function targetKeyError(targetKey: string) {
  let message: string | undefined;

  if (!targetKey) {
    message = "Enter a target key.";
  } else if (!TARGET_KEY_PATTERN.test(targetKey)) {
    message = "Use only letters, numbers, colons, underscores and hyphens.";
  }

  return message;
}

function approvalStatus(approval: Approval, now: number) {
  if (approval.status === "denied" || approval.status === "used") {
    return approval.status;
  }

  return Date.parse(approval.expiresAt) > now ? approval.status : "expired";
}

function ApprovalPolicySection({
  mutation,
  refused,
  unconfirmed,
  busy,
  actionId,
  setActionId,
  targetKey,
  setTargetKey,
  approvals,
}: {
  mutation: UseMutationResult<ResponseBody, Error, MutationBody>;
  refused: Error | null;
  unconfirmed: ReactNode;
  busy: boolean;
  actionId:
    | "engineering.review_artifact.write"
    | "engineering.github_operation.write"
    | "engineering.github_merge.execute"
    | "engineering.subagent.delegate"
    | "engineering.dynamic_workflow.execute"
    | "engineering.monitor.collect"
    | "engineering.notification.deliver"
    | "engineering.shared_context.write"
    | "engineering.shared_context.resolve"
    | "product.internal_status.write"
    | "memory.advisory.write"
    | "product.donor.write";
  setActionId: Dispatch<
    SetStateAction<
      | "engineering.review_artifact.write"
      | "engineering.github_operation.write"
      | "engineering.github_merge.execute"
      | "engineering.subagent.delegate"
      | "engineering.dynamic_workflow.execute"
      | "engineering.monitor.collect"
      | "engineering.notification.deliver"
      | "engineering.shared_context.write"
      | "engineering.shared_context.resolve"
      | "product.internal_status.write"
      | "memory.advisory.write"
      | "product.donor.write"
    >
  >;
  targetKey: string;
  setTargetKey: Dispatch<SetStateAction<string>>;
  approvals: ResponseBody["approvals"];
}) {
  const [showErrors, setShowErrors] = useState(false);
  const targetRef = useRef<HTMLInputElement>(null);
  const targetError = showErrors ? targetKeyError(targetKey) : undefined;

  const submit = (action: "execute" | "request_approval") => {
    if (busy) {
      return;
    }

    if (targetKeyError(targetKey)) {
      setShowErrors(true);
      targetRef.current?.focus();

      return;
    }

    if (action === "request_approval") {
      mutation.mutate({ action, actionId, targetKey });

      return;
    }

    const now = Date.now();

    const matchingApproval = approvals.find(
      (approval) =>
        approval.actionId === actionId &&
        approval.targetKey === targetKey &&
        approvalStatus(approval, now) === "approved",
    );

    mutation.mutate({
      action,
      actionId,
      targetKey,
      approvalId: matchingApproval?.id,
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2} id="approval-budget-title">
          <span className="flex items-center gap-2">
            <ShieldCheck aria-hidden="true" className="size-5" />
            Approval and budget policy
          </span>
        </CardTitle>
        <CardDescription>
          Executable tracer for separate trust zones, stricter business-data
          approval, and hard persisted budgets. It writes only a non-business
          tracer artifact and does not enable Eve.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {unconfirmed}
        {refused ? (
          <Alert variant="destructive">
            <AlertTitle>Policy mutation failed closed</AlertTitle>
            <AlertDescription>{refused.message}</AlertDescription>
          </Alert>
        ) : null}
        {mutation.data?.mutation ? (
          <Alert>
            <AlertTitle>Policy decision recorded</AlertTitle>
            <AlertDescription>
              {JSON.stringify(mutation.data.mutation.result)}
            </AlertDescription>
          </Alert>
        ) : null}
        <form
          noValidate
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            submit("execute");
          }}
        >
          <div className="flex flex-col gap-4 md:flex-row">
            <div className="min-w-0 md:flex-1">
              <Select<EvePolicyActionId>
                items={ACTION_LABELS}
                value={actionId}
                onValueChange={(value) => {
                  if (value !== null) {
                    setActionId(value);
                  }
                }}
              >
                <SelectControlLabel>Fixed app-owned action</SelectControlLabel>
                <SelectTrigger id="policy-action" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EVE_POLICY_ACTION_IDS.map((id) => (
                    <SelectItem key={id} value={id}>
                      {ACTION_LABELS[id]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="md:w-72 md:shrink-0">
              <Label htmlFor="policy-target">Non-sensitive target key</Label>
              <Input
                ref={targetRef}
                id="policy-target"
                value={targetKey}
                onChange={(event) => setTargetKey(event.target.value)}
                pattern="[a-zA-Z0-9:_-]+"
                aria-invalid={targetError ? true : undefined}
                aria-describedby={
                  targetError ? "policy-target-error" : undefined
                }
              />
              {targetError ? (
                <FieldError id="policy-target-error" className="mt-2">
                  {targetError}
                </FieldError>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {/* A disabled submit Button is natively disabled and drops focus, so
                it is a plain button while pending; both branches keep one DOM node. */}
            {busy ? (
              <Button
                type="button"
                focusableWhenDisabled={mutation.variables?.action === "execute"}
                disabled
              >
                Consult and execute tracer
              </Button>
            ) : (
              <Button type="submit">Consult and execute tracer</Button>
            )}
            <Button
              type="button"
              variant="outline"
              focusableWhenDisabled={
                busy && mutation.variables?.action === "request_approval"
              }
              disabled={busy}
              onClick={() => submit("request_approval")}
            >
              Request required approval
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            The server resolves zone, write class, domain, and cost from its
            catalog. The target key cannot contain spaces or payload data.
          </p>
        </form>
      </CardContent>
    </Card>
  );
}

function BudgetRow({
  budget,
  busy,
  mutation,
  earlier,
}: {
  budget: ResponseBody["budgets"][number];
  busy: boolean;
  mutation: UseMutationResult<ResponseBody, Error, MutationBody>;
  earlier: GrantBody | undefined;
}) {
  const scope = `${budget.scopeType}: ${budget.scopeId}`;

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">{scope}</p>
        <Badge
          variant={
            budget.usedRequests >=
            budget.maxRequests + budget.additionalRequests
              ? "destructive"
              : "outline"
          }
        >
          {NUMBER_FORMATTER.format(budget.usedRequests)} /{" "}
          {NUMBER_FORMATTER.format(
            budget.maxRequests + budget.additionalRequests,
          )}{" "}
          requests
        </Badge>
      </div>
      <p className="text-xs text-muted-foreground">
        Spend {USD_FORMATTER.format(budget.usedUsdMicros / 1_000_000)} /{" "}
        {USD_FORMATTER.format(
          (budget.maxUsdMicros + budget.additionalUsdMicros) / 1_000_000,
        )}{" "}
        · input tokens {NUMBER_FORMATTER.format(budget.usedInputTokens)} /{" "}
        {NUMBER_FORMATTER.format(
          budget.maxInputTokens + budget.additionalInputTokens,
        )}{" "}
        · output tokens {NUMBER_FORMATTER.format(budget.usedOutputTokens)} /{" "}
        {NUMBER_FORMATTER.format(
          budget.maxOutputTokens + budget.additionalOutputTokens,
        )}
      </p>
      {earlier ? (
        <Alert>
          <AlertTitle>Earlier allowance not confirmed</AlertTitle>
          <AlertDescription>
            <p>
              An allowance asked for {scope} may have been applied. Pressing
              “Add one request for 1 hour” again sends that same allowance, and
              it is applied at most once.
            </p>
            <Button
              variant="outline"
              size="sm"
              aria-label={`Start a new allowance instead for ${scope}`}
              disabled={busy}
              onClick={() => settleGrant("budget", earlier)}
            >
              Start a new allowance instead
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <Button
        size="sm"
        variant="outline"
        aria-label={`Add one request for 1 hour to ${scope}`}
        focusableWhenDisabled={
          busy &&
          mutation.variables?.action === "override_budget" &&
          mutation.variables.scopeType === budget.scopeType &&
          mutation.variables.scopeId === budget.scopeId
        }
        disabled={busy}
        onClick={() =>
          mutation.mutate(
            pressGrant("budget", budget, (overrideId): OverrideBody => ({
              action: "override_budget",
              overrideId,
              scopeType: budget.scopeType,
              scopeId: budget.scopeId,
              additionalRequests: 1,
              additionalUsdMicros: 0,
              additionalInputTokens: 0,
              additionalOutputTokens: 0,
              expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
              reason:
                "One-hour emergency tracer allowance requested by a verified operator.",
            })),
          )
        }
      >
        Add one request for 1 hour
      </Button>
    </div>
  );
}

function ApprovalBudgetSummary({
  query,
  mutation,
  busy,
  unresolved,
}: {
  query: UseQueryResult<ResponseBody>;
  mutation: UseMutationResult<ResponseBody, Error, MutationBody>;
  busy: boolean;
  unresolved: GrantBody[];
}) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle role="heading" aria-level={3}>
            Separate trust-zone rules
          </CardTitle>
          <CardDescription>
            An allowance never crosses into another zone.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {query.isLoading ? (
            <div role="status">
              <span className="sr-only">
                Loading approval and budget policy…
              </span>
              <Skeleton className="h-28 w-full" />
            </div>
          ) : (
            <ul className="space-y-3">
              {query.data?.policies.map((policy) => (
                <li
                  key={policy.trustZone}
                  className="flex items-center justify-between rounded-lg border p-3"
                >
                  <span className="text-sm font-medium">
                    {policy.trustZone.replace("_", " /")}
                  </span>
                  <Badge
                    variant={operationalModeVariant(policy.operationalMode)}
                  >
                    {policy.operationalMode.replace("_", " ")}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <Card id="eve-budgets">
        <CardHeader>
          <CardTitle role="heading" aria-level={3}>
            <span className="flex items-center gap-2">
              <Gauge aria-hidden="true" className="size-5" />
              Hard budgets
            </span>
          </CardTitle>
          <CardDescription>
            Active overrides are additive, bounded, permissioned, expiring, and
            audited.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {query.isLoading ? (
            <Skeleton
              className="h-28 w-full"
              aria-label="Loading hard budgets"
            />
          ) : null}
          {query.data?.budgets.map((budget) => (
            <BudgetRow
              key={budget.id}
              budget={budget}
              busy={busy}
              mutation={mutation}
              earlier={unresolved.find(
                (grant) =>
                  grant.scopeType === budget.scopeType &&
                  grant.scopeId === budget.scopeId,
              )}
            />
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function PendingApprovalsSection({
  query,
  formatDateTime,
  mutation,
  busy,
}: {
  query: UseQueryResult<ResponseBody>;
  formatDateTime: (
    value: DateInput,
    options?: Intl.DateTimeFormatOptions,
  ) => string;
  mutation: UseMutationResult<ResponseBody, Error, MutationBody>;
  busy: boolean;
}) {
  const [checkedAt, setCheckedAt] = useState(0);
  const now = Math.max(query.dataUpdatedAt, checkedAt);
  const approvals = query.data?.approvals;

  useEffect(() => {
    const nextExpiry = Math.min(
      ...(approvals ?? [])
        .filter(({ status }) => status === "pending" || status === "approved")
        .map(({ expiresAt }) => Date.parse(expiresAt))
        .filter((expiry) => expiry > now),
    );

    const timer = Number.isFinite(nextExpiry)
      ? window.setTimeout(
          () => setCheckedAt(Date.now()),
          Math.min(nextExpiry - Date.now(), 2_147_483_647),
        )
      : undefined;

    return () => window.clearTimeout(timer);
  }, [approvals, now]);

  function decide(approval: Approval, approved: boolean) {
    const at = Date.now();

    if (approvalStatus(approval, at) !== "pending") {
      setCheckedAt(at);

      return;
    }

    mutation.mutate({
      action: "decide_approval",
      approvalId: approval.id,
      approved,
      reason: approved
        ? "Verified operator approved this exact tracer action and target."
        : "Verified operator denied this tracer action.",
    });
  }

  return (
    <Card id="eve-approvals">
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          Approval queue
        </CardTitle>
        <CardDescription>
          Business-data actions require strict approval; zone approval cannot
          substitute. Each approval is target-bound, expiring, and single-use.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {query.isLoading ? (
          <Skeleton
            className="h-20 w-full"
            aria-label="Loading approval requests"
          />
        ) : null}
        {query.isSuccess && query.data.approvals.length === 0 ? (
          <EveSectionEmpty
            title="No approval requests."
            description="New approval requests will appear here."
          />
        ) : (
          <ul className="divide-y">
            {approvals?.map((approval) => {
              const status = approvalStatus(approval, now);

              const actionLabel =
                ACTION_LABELS_MAP.get(approval.actionId) ?? approval.actionId;

              return (
                <li
                  key={approval.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div>
                    <p className="text-sm font-medium">{actionLabel}</p>
                    <p className="text-xs text-muted-foreground">
                      {approval.targetKey} · {approval.trustZone} ·{" "}
                      {approval.approvalLevel} · expiry{" "}
                      {formatDateTime(approval.expiresAt)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge
                      variant={status === "denied" ? "destructive" : "outline"}
                    >
                      {status}
                    </Badge>
                    {status === "pending" ? (
                      <>
                        <Button
                          size="sm"
                          aria-label={`Approve: ${actionLabel} on ${approval.targetKey}`}
                          focusableWhenDisabled={
                            busy &&
                            mutation.variables?.action === "decide_approval" &&
                            "approved" in mutation.variables &&
                            mutation.variables.approvalId === approval.id &&
                            mutation.variables.approved
                          }
                          disabled={busy}
                          onClick={() => decide(approval, true)}
                        >
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          aria-label={`Deny: ${actionLabel} on ${approval.targetKey}`}
                          focusableWhenDisabled={
                            busy &&
                            mutation.variables?.action === "decide_approval" &&
                            "approved" in mutation.variables &&
                            mutation.variables.approvalId === approval.id &&
                            !mutation.variables.approved
                          }
                          disabled={busy}
                          onClick={() => decide(approval, false)}
                        >
                          Deny
                        </Button>
                      </>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function RecentApprovalActions({
  query,
}: {
  query: UseQueryResult<ResponseBody>;
}) {
  return (
    <Card id="eve-recent-actions">
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          Recent policy decisions
        </CardTitle>
        <CardDescription>
          Every allow, deny, and pause is saved with a matching audit event.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {query.isLoading ? (
          <Skeleton
            className="h-20 w-full"
            aria-label="Loading policy decisions"
          />
        ) : null}
        {query.isSuccess && query.data.decisions.length === 0 ? (
          <EveSectionEmpty
            title="No policy decisions yet."
            description="Policy decisions will appear after an action is evaluated."
          />
        ) : (
          <ul className="divide-y">
            {query.data?.decisions.map((decision) => (
              <li
                key={decision.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div>
                  <p className="text-sm font-medium">{decision.actionId}</p>
                  <p className="text-xs text-muted-foreground">
                    {decision.targetKey} · {decision.trustZone} ·{" "}
                    {decision.writeClass} · {decision.reason}
                  </p>
                </div>
                <Badge variant={policyDecisionVariant(decision.decision)}>
                  {decision.decision}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function EveApprovalBudgetPanel() {
  const client = useQueryClient();
  const { formatDateTime } = useLocaleFormat();

  const [actionId, setActionId] = useState<EvePolicyActionId>(
    "engineering.review_artifact.write",
  );

  const [targetKey, setTargetKey] = useState("review:tracer");

  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: loadPolicy,
    staleTime: 15_000,
    refetchInterval: 15_000,
    retry: false,
  });

  const reread = useRereadAfterUnknown(QUERY_KEY, query);
  const unresolved = useUnresolvedGrants("budget");

  const mutation = useMutation({
    mutationFn: changePolicy,
    onSuccess(data, body) {
      client.setQueryData(QUERY_KEY, data);

      if (body.action === "override_budget") {
        settleGrant("budget", body);
      }
    },
    onError(error, body) {
      reread.afterWriteError(error);

      if (body.action === "override_budget" && error instanceof RefusedWrite) {
        refuseGrant("budget", body);
      }
    },
  });

  useEffect(() => {
    settleShownGrants(
      "budget",
      unresolved,
      query.data?.budgets.flatMap((budget) => budget.overrideIds) ?? [],
    );
  }, [query.data, unresolved]);
  const busy = mutation.isPending || reread.unavailable;

  const sending =
    mutation.isPending && mutation.variables.action === "override_budget"
      ? mutation.variables.overrideId
      : undefined;

  return (
    <section className="space-y-6" aria-labelledby="approval-budget-title">
      {query.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Approval and budget policy unavailable</AlertTitle>
          <AlertDescription>
            <p>{query.error.message}</p>
            {query.data ? <p>The lists below may be out of date.</p> : null}
            <Button variant="outline" size="sm" onClick={reread.readAgain}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <ApprovalPolicySection
        mutation={mutation}
        refused={reread.settledError(mutation.error)}
        unconfirmed={
          <UnconfirmedWriteAlert
            title="Policy change not confirmed"
            write={reread.write}
            readFailed={reread.readFailed}
            readLabel="Reload policy and budget"
            onReadAgain={query.isError ? undefined : reread.readAgain}
          />
        }
        busy={busy}
        actionId={actionId}
        setActionId={setActionId}
        targetKey={targetKey}
        setTargetKey={setTargetKey}
        approvals={query.data?.approvals ?? []}
      />

      <ApprovalBudgetSummary
        query={query}
        mutation={mutation}
        busy={busy}
        unresolved={unresolved.filter((grant) => grant.overrideId !== sending)}
      />

      <PendingApprovalsSection
        query={query}
        formatDateTime={formatDateTime}
        mutation={mutation}
        busy={busy}
      />

      <RecentApprovalActions query={query} />
    </section>
  );
}
