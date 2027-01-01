import { readRefusalKind } from "@asym/database/load-failure";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import type {
  InboundProcessingIssue,
  UnreadMailReason,
  WorkflowSummariesAnswer,
} from "@asym/api/admin/workflows/summaries-answers";

import { RefusedWrite } from "@/features/mission-control/route-answer";
import { supportApiWrite } from "@/features/support-hub/lib/api-client";

const notNeeded = z.object({
  status: z.literal("not_needed"),
  dispatch: z.null(),
});

const routingAnswer = z.union([
  notNeeded,
  z.object({
    status: z.literal("queued_for_recovery"),
    dispatch: z.literal("queued_for_recovery"),
  }),
]);

const bodyAnswer = z.union([
  notNeeded,
  z.object({
    status: z.literal("active_retry_in_progress"),
    dispatch: z.null(),
  }),
  z.object({
    status: z.literal("retry_dispatched"),
    dispatch: z.enum([
      "dispatched",
      "already_dispatched",
      "queued_for_recovery",
    ]),
  }),
]);

const stopped = z.object({ status: z.literal("dead_letter") });

interface RecoveryRead {
  answer: WorkflowSummariesAnswer | null;
  isCurrent: () => boolean;
  accept: () => boolean;
}

interface RecoveryWrite {
  isCurrent: () => boolean;
  refuse: (cause: Error | null) => boolean;
}

type Receipt =
  | { kind: "sending" | "refused" | "answered" }
  | { kind: "unknown"; checked: boolean }
  | { kind: "active"; retryAfter: number };

const UNREAD_MAIL_WORDS: Record<UnreadMailReason, string> = {
  inbound_receiving_message_too_large:
    "Its text or its HTML is over 2 MiB, more than Asym can read. A retry won’t help. Open the email at Resend.",
  inbound_receiving_message_missing:
    "Resend doesn’t have this email any more. It keeps received mail for 30 days.",
  inbound_receiving_key_gone:
    "The Resend account it came in through is no longer connected, and Asym has no key for it any more.",
};

const BODY_RETRY_CLAIM_MS = 15 * 60_000;

function canRequestAgain(receipt: Receipt, checkedAt: number) {
  return (
    receipt.kind === "refused" ||
    (receipt.kind === "active" && checkedAt >= receipt.retryAfter)
  );
}

function retryKey(issue: InboundProcessingIssue) {
  return `${issue.inboundEmailRowId}/${issue.failedDispatchRequestId}/${issue.kind}`;
}

function reconcileReceipts(
  receipts: Map<string, Receipt>,
  keys: Set<string>,
  checkedAt: number,
) {
  const next = new Map(receipts);

  for (const [key, receipt] of next) {
    if (
      receipt.kind !== "sending" &&
      (!keys.has(key) || canRequestAgain(receipt, checkedAt))
    ) {
      next.delete(key);
    }
  }

  return next;
}

async function requestRetry(
  issue: InboundProcessingIssue,
): Promise<{ receipt: Receipt; message: string; accessRefusal?: Error }> {
  const { kind } = issue;

  try {
    const answer = await supportApiWrite(
      "/api/admin/support-hub/inbound/retry",
      "POST",
      issue,
      kind === "routing" ? routingAnswer : bodyAnswer,
    );

    if (answer.status === "not_needed") {
      return {
        receipt: { kind: "answered" },
        message: "This retry is no longer needed.",
      };
    }

    if (answer.status === "active_retry_in_progress") {
      return {
        receipt: {
          kind: "active",
          retryAfter: Date.now() + BODY_RETRY_CLAIM_MS,
        },
        message: "A body retrieval retry is already in progress.",
      };
    }

    if (answer.dispatch === "already_dispatched") {
      return {
        receipt: { kind: "answered" },
        message: "A body retrieval retry was already requested.",
      };
    }

    if (answer.dispatch === "queued_for_recovery") {
      return {
        receipt: { kind: "answered" },
        message:
          kind === "routing"
            ? "Routing retry queued for recovery."
            : "Body retrieval retry queued for recovery.",
      };
    }

    return {
      receipt: { kind: "answered" },
      message: "Body retrieval retry requested.",
    };
  } catch (error) {
    if (!(error instanceof RefusedWrite)) {
      return {
        receipt: { kind: "unknown", checked: false },
        message:
          "Couldn’t confirm the retry. Check its status before trying again.",
      };
    }

    return error.status === 409 && stopped.safeParse(error.payload).success
      ? {
          receipt: { kind: "answered" },
          message: "The retry stopped. Ask an operator for help.",
        }
      : {
          receipt: { kind: "refused" },
          message: "The retry request was refused.",
          accessRefusal:
            readRefusalKind(error) === "forbidden" ? error : undefined,
        };
  }
}

function checkMessage(
  receipt: Receipt,
  stillEligible: boolean,
  checkedAt: number,
) {
  if (!stillEligible) {
    return "Workflow runs refreshed. This failure is no longer listed.";
  }

  if (canRequestAgain(receipt, checkedAt)) {
    return "The same failure is still listed. You can request a retry.";
  }

  return receipt.kind === "unknown"
    ? "The same failure is still listed. The retry outcome is unconfirmed. You can check again or request a retry."
    : "The same failure is still listed. Check again later.";
}

export function InboundRecovery({
  recovery,
  beginWrite,
  readRuns,
  onRead,
}: {
  recovery: WorkflowSummariesAnswer["inboundRecovery"];
  beginWrite: () => RecoveryWrite;
  readRuns: () => Promise<RecoveryRead>;
  onRead: (answer: WorkflowSummariesAnswer) => void;
}) {
  const [feedback, setFeedback] = useState({ busy: false, message: "" });
  const [receipts, setReceipts] = useState(() => new Map<string, Receipt>());
  const pending = useRef<{ button: HTMLButtonElement } | null>(null);
  const visible = useRef(false);
  const result = useRef<HTMLParagraphElement>(null);
  const announce = useStatusAnnouncer();
  const available = recovery !== undefined;

  useLayoutEffect(() => {
    visible.current = available;

    return () => {
      visible.current = false;

      if (pending.current) {
        pending.current = null;
        setFeedback({ busy: false, message: "" });
      }
    };
  }, [available]);

  useLayoutEffect(() => {
    if (!feedback.busy && pending.current) {
      if (
        document.activeElement === pending.current.button ||
        document.activeElement === document.body
      ) {
        result.current?.focus();
      } else {
        announce(feedback.message);
      }

      pending.current = null;
    }
  }, [announce, feedback]);

  function currentTenantRead({ answer, accept }: RecoveryRead) {
    const current = answer?.inboundRecovery;

    if (
      !answer ||
      !current ||
      current.tenantId !== recovery?.tenantId ||
      !accept()
    ) {
      return null;
    }

    return { answer, keys: new Set(current.issues.map(retryKey)) };
  }

  async function retry(
    issue: InboundProcessingIssue,
    button: HTMLButtonElement,
    action: "request" | { check: Receipt },
  ) {
    if (!visible.current || pending.current) {
      return;
    }

    const operation = { button };
    pending.current = operation;
    setFeedback({ busy: true, message: "Checking the latest workflow runs…" });
    const key = retryKey(issue);
    const checkedAt = Date.now();
    const check = await readRuns();

    if (pending.current !== operation) {
      return;
    }

    function record(receipt: Receipt) {
      setReceipts((current) => new Map(current).set(key, receipt));
    }

    let latest = currentTenantRead(check);
    let message: string;

    if (action !== "request") {
      const previous = action.check;

      if (previous.kind === "unknown" && check.isCurrent()) {
        record({
          kind: "unknown",
          checked: latest?.keys.has(key) ?? false,
        });
      }

      message = latest
        ? checkMessage(previous, latest.keys.has(key), checkedAt)
        : "Couldn’t refresh the workflow runs.";
    } else if (latest?.keys.has(key)) {
      setFeedback({ busy: true, message: "Requesting a retry…" });
      record({ kind: "sending" });
      const write = beginWrite();
      const outcome = await requestRetry(issue);
      record(outcome.receipt);

      latest =
        pending.current === operation && write.isCurrent()
          ? currentTenantRead(await readRuns())
          : null;

      if (!latest) {
        write.refuse(outcome.accessRefusal ?? null);
      }

      if (pending.current !== operation) {
        return;
      }

      if (!latest) {
        message = `${outcome.message} Couldn’t refresh the workflow runs.`;
      } else if (outcome.receipt.kind === "unknown" && !latest.keys.has(key)) {
        message =
          "Couldn’t confirm the retry. This failure is no longer listed.";
      } else {
        message = outcome.message;
      }
    } else {
      message =
        latest || !check.isCurrent()
          ? "The selection changed. No retry was sent."
          : "Couldn’t check the latest runs. No retry was sent.";
    }

    if (latest) {
      const { keys } = latest;
      setReceipts((current) => reconcileReceipts(current, keys, checkedAt));
      onRead(latest.answer);
    }

    setFeedback({ busy: false, message });
  }

  const issues = recovery?.issues ?? [];

  if (!available || (issues.length === 0 && !feedback.message)) {
    return null;
  }

  return (
    <section
      aria-label="Inbound email recovery"
      className="flex flex-col gap-3"
    >
      <h2 className="text-sm font-medium">Inbound email recovery</h2>
      {feedback.message ? (
        <p ref={result} tabIndex={-1} className="text-sm">
          {feedback.message}
        </p>
      ) : null}
      {issues.length > 0 ? (
        <ItemGroup className="gap-2">
          {issues.map((issue) => {
            const key = retryKey(issue);
            const routing = issue.kind === "routing";
            const label = routing ? "Retry routing" : "Retry body retrieval";
            const receipt = receipts.get(key);

            const actionButton = (action: "request" | { check: Receipt }) => (
              <Button
                type="button"
                variant="outline"
                size="multiline"
                aria-description={`Inbound email ${issue.inboundEmailRowId}`}
                disabled={feedback.busy}
                focusableWhenDisabled
                onClick={(event) => {
                  retry(issue, event.currentTarget, action).catch(
                    globalThis.reportError,
                  );
                }}
              >
                {action === "request" ? label : "Check retry status"}
              </Button>
            );

            return (
              <Item key={key} variant="outline" size="sm">
                <ItemContent className="min-w-0 basis-48">
                  <ItemTitle>
                    {routing ? "Routing failed" : "Body retrieval failed"}
                  </ItemTitle>
                  <ItemDescription>
                    Inbound email{" "}
                    <span className="wrap-anywhere">
                      {issue.inboundEmailRowId}
                    </span>
                  </ItemDescription>
                  {issue.reason ? (
                    <p className="text-sm">{UNREAD_MAIL_WORDS[issue.reason]}</p>
                  ) : null}
                </ItemContent>
                <ItemActions className="flex-wrap">
                  {actionButton(receipt ? { check: receipt } : "request")}
                  {receipt?.kind === "unknown" && receipt.checked
                    ? actionButton("request")
                    : null}
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
      ) : null}
    </section>
  );
}
