"use client";

import {
  formatMoney,
  isSupportedCurrency,
  parseMoneyToMinorUnits,
} from "@asym/api/money";
import { useDocumentScope } from "@asym/database/document-scope";
import { ownApiFetch } from "@asym/database/own-api";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";
import { useId, useState } from "react";
import { z } from "zod";

import { invalidateContributionOperationQueries } from "./contribution-detail-query";
import { newAllocation, ParkedAllocations } from "./parked-allocations";
import type { AllocationDraft } from "./parked-allocations";
import { useSingleFlight } from "./single-flight";
import { runDetached } from "../_lib/route-guards";

import type {
  ParkedProviderWorkItem,
  ParkedProviderWorkPage,
} from "@asym/database/types";

const endpoint = "/api/admin/contribution-operations/parked";

type Action = "adopt" | "retry" | "abandon";

function actionLabel(action: Action, kind: ParkedProviderWorkItem["kind"]) {
  if (action === "retry") {
    return kind === "event" ? "Retry event" : "Retry operation";
  }

  return action === "adopt"
    ? "Record verified payment as a gift"
    : "Abandon operation";
}

function decisionLabel(action: Action, item: ParkedProviderWorkItem) {
  if (action === "abandon" && item.kind === "event_case") {
    return "Dismiss case";
  }

  return action === "adopt" && item.requestKind === "cancel_payment"
    ? "Confirm cancellation"
    : actionLabel(action, item.kind);
}

const adoptableCaseKinds = new Set([
  "unmatched_payment",
  "paid_after_abandon",
  "paid_while_parked",
  "amount_mismatch",
  "operation_contradiction",
  "effect_missing_in_core",
]);

function caseCanBeDismissed(item: ParkedProviderWorkItem): boolean {
  return (
    item.kind === "event_case" &&
    !item.decisionOperationId &&
    (item.provenance === "reconciliation" ||
      item.state === "payment_contradiction" ||
      item.canDismiss === true)
  );
}

const stateLabel = new Map<string, string>([
  ["linked", "Provider refund"],
  ["parked", "Parked"],
  ["dead_letter", "Attempts exhausted"],
  ["unmatched_payment", "Unmatched payment"],
  ["operation_contradiction", "Payment after abandonment"],
  ["paid_while_parked", "Paid while parked"],
  ["paid_after_abandon", "Paid after abandonment"],
  ["amount_mismatch", "Amount mismatch"],
  ["effect_missing_in_core", "Payment missing in Core"],
  ["effect_missing_at_provider", "Payment missing at the provider"],
  ["payment_contradiction", "Contradicting payment evidence"],
  ["refund_missing_in_core", "Refund missing in Core"],
  ["refund_mismatch", "Refund mismatch"],
  ["dispute_missing_in_core", "Dispute missing in Core"],
  ["dispute_mismatch", "Dispute mismatch"],
]);

const parkedProviderWorkItemSchema = z.looseObject({
  id: z.string(),
  kind: z.enum(["operation", "event_case", "event"]),
  provenance: z.enum(["event", "reconciliation"]).optional(),
  state: z.string(),
  generation: z.number(),
  attempt: z.number().optional(),
  createdAt: z.string(),
  eventType: z.string().optional(),
  requestKind: z
    .enum(["create_payment", "cancel_payment", "refund"])
    .optional(),
  refundCanRetry: z.boolean().optional(),
  refundCanAbandon: z.boolean().optional(),
  canDismiss: z.boolean().optional(),
  refundCheck: z
    .enum([
      "scheduled",
      "checking",
      "retry",
      "absent",
      "adopted",
      "pending",
      "failed",
      "restricted",
      "disconnected",
      "exhausted",
      "conflict",
    ])
    .optional(),
  donationId: z.string().optional(),
  decisionOperationId: z.string().optional(),
  evidenceEventId: z.string().optional(),
  evidenceStatus: z.enum(["succeeded", "canceled"]).optional(),
  requiresLines: z.boolean().optional(),
  amount: z.number().optional(),
  currency: z.string().optional(),
  collectedAmount: z.number().optional(),
  collectedCurrency: z.string().optional(),
  account: z.string().optional(),
  paymentObject: z.string().optional(),
});

const parkedProviderWorkPageSchema = z.object({
  items: z.array(parkedProviderWorkItemSchema),
  next: z
    .object({
      createdAt: z.string(),
      id: z.string(),
    })
    .nullish()
    .transform((value) => value ?? null),
});

const parkedErrorResponseSchema = z.object({
  code: z.string().optional(),
  error: z.string().optional(),
});

const eventLabel = new Map<string, string>([
  ["v2.core.account.closed", "Account closed"],
  ["account", "Account update"],
  ["invoice.created", "Invoice created"],
  ["invoice.finalized", "Invoice finalized"],
  ["invoice.paid", "Invoice paid"],
  ["invoice.payment_failed", "Invoice payment failed"],
  ["invoice.voided", "Invoice voided"],
  ["customer.subscription.updated", "Subscription updated"],
  ["customer.subscription.deleted", "Subscription ended"],
  ["payment_method.updated", "Payment method updated"],
  ["payment_method.automatically_updated", "Card updated automatically"],
  ["dispute", "Dispute event"],
  ["refund", "Refund event"],
  ["payment", "Payment event"],
]);

function requestKindLabel(
  requestKind: NonNullable<ParkedProviderWorkItem["requestKind"]>,
): string {
  if (requestKind === "create_payment") {
    return "Create payment";
  }

  if (requestKind === "refund") {
    return "Refund payment";
  }

  return "Cancel payment";
}

function parkedWaitingMessage(item: ParkedProviderWorkItem): string {
  if (item.decisionOperationId) {
    return "Resolve this case on its linked payment operation.";
  }

  if (item.requestKind === "refund") {
    return "Waiting for signed refund evidence.";
  }

  return "Waiting for verified payment evidence.";
}

const refundStatus: Record<
  NonNullable<ParkedProviderWorkItem["refundCheck"]>,
  string
> = {
  scheduled: "Waiting to check with the provider.",
  checking: "Asking the provider",
  retry: "We could not check with the provider. We’ll try again.",
  absent: "The provider has no record of this refund. You may abandon it.",
  adopted: "Refund adopted and recorded.",
  pending: "The provider has the refund. Waiting for confirmation.",
  failed: "The provider reported that the refund failed or was canceled.",
  restricted:
    "The payment account is restricted. We’ll check when access returns.",
  disconnected:
    "The original payment account is disconnected. The refund remains reserved.",
  exhausted: "We could not verify this refund. Automatic checks have stopped.",
  conflict: "Refund evidence needs review. The refund remains reserved.",
};

function money(amount: number | undefined, currency: string | undefined) {
  if (amount === undefined || !currency) {
    return null;
  }

  return isSupportedCurrency(currency)
    ? formatMoney(amount, currency, "en-US")
    : `${amount} minor units (${currency.toUpperCase()})`;
}

async function pageOf(
  cursor: ParkedProviderWorkPage["next"],
  signal: AbortSignal,
): Promise<ParkedProviderWorkPage> {
  const query = new URLSearchParams({ limit: "20" });

  if (cursor) {
    query.set("before", cursor.createdAt);
    query.set("id", cursor.id);
  }

  const response = await ownApiFetch(`${endpoint}?${query}`, {
    signal,
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error("Could not load parked payments.");
  }

  return parkedProviderWorkPageSchema.parse(await response.json());
}

function allocations(rows: AllocationDraft[], item: ParkedProviderWorkItem) {
  const collectedCurrency = item.collectedCurrency;

  if (!collectedCurrency || item.collectedAmount === undefined) {
    return null;
  }

  try {
    const lines = rows.map((row) => ({
      [row.kind === "fund" ? "fund_id" : "missionary_id"]: row.target,
      amount: parseMoneyToMinorUnits(row.amount, collectedCurrency),
    }));

    if (
      rows.some((row) => !row.target) ||
      lines.some((row) => row.amount <= 0) ||
      lines.reduce((sum, line) => sum + line.amount, 0) !== item.collectedAmount
    ) {
      return null;
    }

    return lines;
  } catch {
    return null;
  }
}

function DecisionForm({
  item,
  action,
  cancel,
  saved,
  stale,
  waiting,
}: {
  item: ParkedProviderWorkItem;
  action: Action;
  cancel: () => void;
  saved: (action: Action) => void;
  stale: () => void;
  waiting: (message: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  const [rows, setRows] = useState(() => [newAllocation("initial")]);
  const id = useId();
  const held = action === "adopt" && item.requiresLines;
  const lines = held ? allocations(rows, item) : undefined;

  const flight = useSingleFlight();

  const send = useMutation({
    mutationFn: async () => {
      const eventId =
        action === "adopt" ||
        (action === "abandon" &&
          item.kind === "operation" &&
          (item.evidenceStatus === "canceled" ||
            item.requestKind === "cancel_payment"))
          ? item.evidenceEventId
          : undefined;

      const response = await ownApiFetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: item.kind,
          id: item.id,
          generation: item.generation,
          action,
          reason,
          confirmed,
          eventId,
          lines,
        }),
      });

      if (!response.ok) {
        const raw: unknown = await response.json().catch(() => null);
        const parsedError = parkedErrorResponseSchema.safeParse(raw);
        const result = parsedError.success ? parsedError.data : null;

        if (
          response.status === 409 &&
          result?.code === "PARKED_GENERATION_CHANGED"
        ) {
          stale();
        }

        if (
          response.status === 409 &&
          result?.code === "PARKED_PAYMENT_AWAITS_INVOICE" &&
          result.error
        ) {
          waiting(result.error);
        }

        throw new Error(result?.error ?? "Could not save the decision.");
      }
    },
    onSuccess: () => saved(action),
    onSettled: flight.settle,
  });

  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();

        if (
          !send.isPending &&
          confirmed &&
          reason.trim().length >= 3 &&
          lines !== null
        ) {
          flight.start(() => send.mutate());
        }
      }}
    >
      <fieldset disabled={send.isPending} className="grid gap-3">
        <legend className="font-medium">{decisionLabel(action, item)}</legend>
        {held && item.collectedCurrency && (
          <ParkedAllocations
            decision={item}
            lines={rows}
            update={setRows}
            currency={item.collectedCurrency}
          />
        )}
        {action === "abandon" &&
          (item.kind === "event_case" ? (
            <p>
              Dismiss this case only after checking the payment with the
              provider. Nothing is posted or reversed.
            </p>
          ) : (
            <p>
              Close this operation only after verifying it did not complete.
            </p>
          ))}
        <Field>
          <FieldLabel htmlFor={id}>Decision reason</FieldLabel>
          <Textarea
            id={id}
            value={reason}
            minLength={3}
            maxLength={500}
            required
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <Field orientation="horizontal">
          <Checkbox
            id={`${id}-confirm`}
            checked={confirmed}
            onCheckedChange={setConfirmed}
          />
          <FieldLabel htmlFor={`${id}-confirm`}>
            Confirm this decision
          </FieldLabel>
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            size="sm"
            disabled={
              !confirmed ||
              reason.trim().length < 3 ||
              lines === null ||
              send.isPending
            }
          >
            Save decision
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={cancel}>
            Cancel
          </Button>
        </div>
      </fieldset>
      {send.isError && <p role="alert">{send.error.message}</p>}
    </form>
  );
}

function ParkedItem({
  item,
  saved,
  stale,
  waiting,
}: {
  item: ParkedProviderWorkItem;
  saved: (action: Action, kind: ParkedProviderWorkItem["kind"]) => void;
  stale: () => void;
  waiting: (message: string) => void;
}) {
  const [action, setAction] = useState<Action | null>(null);
  const [changed, setChanged] = useState(false);
  const actions: Action[] = item.kind === "event" ? ["retry"] : [];

  if (item.requestKind === "refund") {
    if (item.refundCanRetry) {
      actions.push("retry");
    }

    if (item.refundCanAbandon) {
      actions.push("abandon");
    }
  } else if (
    item.kind === "operation" &&
    item.requestKind === "cancel_payment" &&
    item.evidenceEventId &&
    item.evidenceStatus
  ) {
    actions.push(item.evidenceStatus === "canceled" ? "adopt" : "abandon");
  } else if (
    item.kind !== "event" &&
    !item.decisionOperationId &&
    item.evidenceStatus === "succeeded" &&
    (item.kind === "operation"
      ? Boolean(item.evidenceEventId)
      : adoptableCaseKinds.has(item.state))
  ) {
    actions.push("adopt");
  } else if (item.kind === "operation") {
    actions.push("retry", "abandon");
  }

  if (caseCanBeDismissed(item)) {
    actions.push("abandon");
  }

  const activeAction = action && actions.includes(action) ? action : null;

  if (action !== null && activeAction === null) {
    setAction(null);
  }

  const requested = money(item.amount, item.currency);
  const actual = money(item.collectedAmount, item.collectedCurrency);

  return (
    <li className="grid gap-2 rounded-md border p-3">
      <p className="font-medium">
        {stateLabel.get(item.state) ?? "Payment review"} ·{" "}
        {new Date(item.createdAt).toLocaleString()}
      </p>
      {item.kind === "event" && (
        <p className="break-all">
          {eventLabel.get(item.eventType ?? "") ?? "Provider event"} · Attempt{" "}
          {item.generation}
          <span className="block text-muted-foreground">
            Event ID {item.id}
          </span>
        </p>
      )}
      {item.requestKind && (
        <p>
          {requestKindLabel(item.requestKind)} · Attempt{" "}
          {item.attempt ?? item.generation}
        </p>
      )}
      {requested && item.kind === "operation" && <p>Requested {requested}</p>}
      {actual && <p>Verified collection {actual}</p>}
      {item.account && <p className="break-all">Account {item.account}</p>}
      {item.paymentObject && (
        <p className="break-all">Payment {item.paymentObject}</p>
      )}
      {item.refundCheck && (
        <p role="status">{refundStatus[item.refundCheck]}</p>
      )}
      {actions.length === 0 && !item.refundCheck && (
        <p>{parkedWaitingMessage(item)}</p>
      )}
      {activeAction ? (
        <DecisionForm
          key={activeAction}
          item={item}
          action={activeAction}
          cancel={() => setAction(null)}
          stale={() => {
            setChanged(true);
            setAction(null);
            stale();
          }}
          waiting={(message) => {
            setAction(null);
            waiting(message);
          }}
          saved={(choice) => {
            setAction(null);
            saved(choice, item.kind);
          }}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          {actions.map((choice) => (
            <Button
              key={choice}
              type="button"
              variant="outline"
              size="sm"
              disabled={changed}
              onClick={() => setAction(choice)}
            >
              {decisionLabel(choice, item)}
            </Button>
          ))}
        </div>
      )}
    </li>
  );
}

export function ParkedWorkQueue() {
  const scope = useDocumentScope();
  const client = useQueryClient();

  const key = [
    "parked-provider-work",
    scope?.tenantId,
    scope?.userId,
    scope?.assignmentId,
  ];

  const [notice, setNotice] = useState("");

  const queue = useInfiniteQuery({
    queryKey: key,
    initialPageParam: null,
    queryFn: ({
      pageParam,
      signal,
    }: QueryFunctionContext<QueryKey, ParkedProviderWorkPage["next"]>) =>
      pageOf(pageParam, signal),
    getNextPageParam: (page) => page.next ?? undefined,
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) =>
        page.items.some(
          (item) =>
            Boolean(item.refundCheck) &&
            (item.state === "parked" ||
              (item.state === "linked" && item.refundCheck === "pending")),
        ),
      )
        ? 30_000
        : false,
    retry: false,
  });

  const items = queue.data?.pages.flatMap((page) => page.items) ?? [];

  const saved = (action: Action, kind: ParkedProviderWorkItem["kind"]) => {
    setNotice(
      {
        retry: "Operation queued for retry.",
        abandon:
          kind === "event_case" ? "Case dismissed." : "Operation abandoned.",
        adopt: "Verified outcome recorded.",
      }[action],
    );
    runDetached(client.invalidateQueries({ queryKey: key }));

    if (action === "adopt") {
      runDetached(invalidateContributionOperationQueries(client));
    }
  };

  return (
    <div className="grid gap-3">
      {queue.isPending && <p role="status">Loading parked payments…</p>}
      {notice && <p role="status">{notice}</p>}
      {queue.isError && (
        <p role="alert">
          Could not load parked payments.{" "}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              runDetached(queue.refetch());
            }}
          >
            Try again
          </Button>
        </p>
      )}
      {queue.isSuccess && items.length === 0 && <p>No parked payments.</p>}
      {items.length > 0 && (
        <ul className="grid gap-3">
          {items.map((item) => (
            <ParkedItem
              key={[
                scope?.tenantId,
                scope?.assignmentId,
                item.kind,
                item.id,
                item.generation,
                item.evidenceEventId,
                item.decisionOperationId,
              ].join("/")}
              item={item}
              saved={saved}
              stale={() => {
                setNotice(
                  "This payment changed. Review its latest details before deciding.",
                );
                runDetached(client.invalidateQueries({ queryKey: key }));
              }}
              waiting={(message) => {
                setNotice(message);
                runDetached(client.invalidateQueries({ queryKey: key }));
              }}
            />
          ))}
        </ul>
      )}
      {queue.hasNextPage && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={queue.isFetchingNextPage}
          onClick={() => {
            runDetached(queue.fetchNextPage());
          }}
        >
          Load more parked payments
        </Button>
      )}
    </div>
  );
}
