"use client";

import { parseMoneyToMinorUnits } from "@asym/api/money";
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
import { parkedMoney } from "./parked-money";
import { useSingleFlight } from "./single-flight";
import { StoppedMessage } from "./stopped-message";
import { runDetached } from "../_lib/route-guards";

import type {
  ParkedProviderMessage,
  ParkedProviderWorkItem,
  ParkedProviderWorkPage,
} from "@asym/database/types";

const endpoint = "/api/admin/contribution-operations/parked";

type Action = "adopt" | "retry" | "abandon" | "identify";

const messageActionLabels: Record<Exclude<Action, "adopt">, string> = {
  retry: "Try message again",
  abandon: "Settle without a change",
  identify: "This is that refund",
};

function focusOnMount(node: HTMLElement | null) {
  node?.focus();
}

function actionLabel(action: Action, kind: ParkedProviderWorkItem["kind"]) {
  if (action === "retry") {
    return kind === "event" ? "Retry event" : "Retry operation";
  }

  return action === "adopt"
    ? "Record verified payment as a gift"
    : "Abandon operation";
}

function decisionLabel(action: Action, item: ParkedProviderWorkItem) {
  if (item.message && action !== "adopt") {
    return messageActionLabels[action];
  }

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

const knownRefundsSchema = z.array(
  z.object({
    amount: z.number().optional(),
    on: z.string().optional(),
    state: z.string(),
  }),
);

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
  message: z
    .looseObject({
      what: z.enum(["refund", "refund_total", "dispute"]),
      told: z
        .enum([
          "pending",
          "succeeded",
          "failed",
          "warning",
          "open",
          "lost",
          "won",
          "closed",
        ])
        .optional(),
      toldAt: z.string(),
      testMode: z.boolean(),
      cause: z.string(),
      settle: z
        .enum([
          "already_recorded",
          "refunds_fit",
          "outside_core",
          "no_money_moved",
          "superseded",
        ])
        .optional()
        .catch(undefined),
      canRetry: z.boolean(),
      canIdentify: z.boolean(),
      requestOpen: z.boolean().optional(),
      amount: z.number().optional(),
      currency: z.string().optional(),
      core: z
        .looseObject({
          state: z.string(),
          amount: z.number().optional(),
          currency: z.string().optional(),
          sameGift: z.boolean().optional(),
        })
        .optional(),
      giftAmount: z.number().optional(),
      giftCurrency: z.string().optional(),
      giftLowered: z.boolean().optional(),
      countedRefunds: knownRefundsSchema.optional(),
      otherRefunds: knownRefundsSchema.optional(),
      returnedBy: z
        .object({
          amount: z.number().optional(),
          failedAt: z.string().optional(),
        })
        .optional(),
      contributionId: z.string().optional(),
      seen: z.string(),
    })
    .optional(),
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

function messageChoice(action: Action, message: ParkedProviderMessage) {
  if (action === "abandon") {
    return { seen: message.seen, as: message.settle };
  }

  return action === "identify"
    ? { seen: message.seen, identify: true }
    : { seen: message.seen };
}

function messageActions(message: ParkedProviderMessage): Action[] {
  const actions: Action[] = [];

  if (message.canIdentify) {
    actions.push("identify");
  }

  if (message.settle) {
    actions.push("abandon");
  }

  if (message.canRetry) {
    actions.push("retry");
  }

  return actions;
}

function confirmationLabel(action: Action, item: ParkedProviderWorkItem) {
  if (action === "abandon" && item.message?.settle === "outside_core") {
    return "I checked that this payment was taken outside Core";
  }

  if (action === "abandon" && item.message?.settle === "refunds_fit") {
    return "I checked in Stripe that each refund matches and found no refund besides the ones named here";
  }

  return action === "identify"
    ? "I checked that this is the refund the gift shows"
    : "Confirm this decision";
}

function abandonNote(item: ParkedProviderWorkItem) {
  if (item.message) {
    return "The message ends here. Nothing is posted or reversed.";
  }

  return item.kind === "event_case"
    ? "Dismiss this case only after checking the payment with the provider. Nothing is posted or reversed."
    : "Close this operation only after verifying it did not complete.";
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
  stale: (code: string) => void;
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
          action: action === "identify" ? "retry" : action,
          reason,
          confirmed,
          eventId,
          lines,
          message: item.message && messageChoice(action, item.message),
        }),
      });

      if (!response.ok) {
        const raw: unknown = await response.json().catch(() => null);
        const parsedError = parkedErrorResponseSchema.safeParse(raw);
        const result = parsedError.success ? parsedError.data : null;

        if (
          response.status === 409 &&
          (result?.code === "PARKED_GENERATION_CHANGED" ||
            result?.code === "PARKED_ALREADY_DECIDED")
        ) {
          stale(result.code);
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
        {action === "abandon" && <p>{abandonNote(item)}</p>}
        <Field>
          <FieldLabel htmlFor={id}>Decision reason</FieldLabel>
          <Textarea
            id={id}
            ref={focusOnMount}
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
            {confirmationLabel(action, item)}
          </FieldLabel>
        </Field>
        <div className="flex flex-wrap gap-2 *:h-auto *:min-h-8 *:max-w-full *:whitespace-normal">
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
  saved: (action: Action, item: ParkedProviderWorkItem) => void;
  stale: (code: string) => void;
  waiting: (message: string) => void;
}) {
  const [action, setAction] = useState<Action | null>(null);
  const [left, setLeft] = useState<Action | null>(null);
  const titleId = useId();
  const [changed, setChanged] = useState(false);
  const actions: Action[] = [];

  if (item.message) {
    actions.push(...messageActions(item.message));
  } else if (item.kind === "event") {
    actions.push("retry");
  }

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

  const requested = parkedMoney(item.amount, item.currency);
  const actual = parkedMoney(item.collectedAmount, item.collectedCurrency);

  return (
    <li className="grid gap-2 rounded-md border p-3">
      {item.message ? (
        <StoppedMessage message={item.message} titleId={titleId} />
      ) : (
        <p className="font-medium">
          {stateLabel.get(item.state) ?? "Payment review"} ·{" "}
          {new Date(item.createdAt).toLocaleString()}
        </p>
      )}
      {item.kind === "event" && !item.message && (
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
      {actions.length === 0 && !item.refundCheck && !item.message && (
        <p>{parkedWaitingMessage(item)}</p>
      )}
      {activeAction ? (
        <DecisionForm
          key={activeAction}
          item={item}
          action={activeAction}
          cancel={() => {
            setLeft(activeAction);
            setAction(null);
          }}
          stale={(code) => {
            setChanged(true);
            setAction(null);
            stale(code);
          }}
          waiting={(message) => {
            setAction(null);
            waiting(message);
          }}
          saved={(choice) => {
            setAction(null);
            saved(choice, item);
          }}
        />
      ) : (
        <div className="flex flex-wrap gap-2 *:h-auto *:min-h-8 *:max-w-full *:whitespace-normal">
          {actions.map((choice) => (
            <Button
              key={choice}
              ref={choice === left ? focusOnMount : undefined}
              aria-describedby={item.message ? titleId : undefined}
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

const versionOf = (item: ParkedProviderWorkItem) =>
  [item.kind, item.id, item.generation].join("/");

function savedNotice(action: Action, item: ParkedProviderWorkItem) {
  if (item.message) {
    return action === "abandon"
      ? "Message settled. No gift was changed."
      : "Giving tries this message again in the background. If it stops again, it comes back here with its reason.";
  }

  if (action === "abandon") {
    return item.kind === "event_case"
      ? "Case dismissed."
      : "Operation abandoned.";
  }

  return action === "adopt"
    ? "Verified outcome recorded."
    : "Operation queued for retry.";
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

  const [notice, setNotice] = useState({ text: "", number: 0 });
  const [decided, setDecided] = useState<readonly string[]>([]);

  const tell = (text: string) =>
    setNotice((last) => ({ text, number: last.number + 1 }));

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

  const items = (queue.data?.pages.flatMap((page) => page.items) ?? []).filter(
    (item) => !decided.includes(versionOf(item)),
  );

  const saved = (action: Action, item: ParkedProviderWorkItem) => {
    tell(savedNotice(action, item));

    if (item.message) {
      setDecided((before) => [...before, versionOf(item)]);
    }

    runDetached(client.invalidateQueries({ queryKey: key }));

    if (action === "adopt") {
      runDetached(invalidateContributionOperationQueries(client));
    }
  };

  return (
    <div className="grid gap-3">
      {queue.isPending && <p role="status">Loading parked payments…</p>}
      {notice.text && (
        <p
          key={notice.number}
          ref={focusOnMount}
          role="status"
          tabIndex={-1}
          className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {notice.text}
        </p>
      )}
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
                item.message?.seen,
              ].join("/")}
              item={item}
              saved={saved}
              stale={(code) => {
                tell(
                  code === "PARKED_ALREADY_DECIDED"
                    ? "Someone already decided on this message. The list shows its latest state."
                    : "This payment changed. Review its latest details before deciding.",
                );
                runDetached(client.invalidateQueries({ queryKey: key }));
              }}
              waiting={(message) => {
                tell(message);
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
