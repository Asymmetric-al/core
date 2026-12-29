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
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import type {
  InboundProcessingIssue,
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

type Receipt =
  | { kind: "refused" | "answered" }
  | { kind: "unknown"; checked: boolean }
  | { kind: "active"; retryAfter: number };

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

async function requestRetry(
  issue: InboundProcessingIssue,
): Promise<{ receipt: Receipt; message: string }> {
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
  readRuns,
  onRead,
}: {
  recovery: WorkflowSummariesAnswer["inboundRecovery"];
  readRuns: () => Promise<WorkflowSummariesAnswer>;
  onRead: (answer: WorkflowSummariesAnswer) => void;
}) {
  const [feedback, setFeedback] = useState({ busy: false, message: "" });
  const [receipts, setReceipts] = useState(() => new Map<string, Receipt>());
  const pending = useRef<HTMLButtonElement | null>(null);
  const mounted = useRef(true);
  const result = useRef<HTMLParagraphElement>(null);
  const announce = useStatusAnnouncer();

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (!feedback.busy && pending.current) {
      if (
        document.activeElement === pending.current ||
        document.activeElement === document.body
      ) {
        result.current?.focus();
      } else {
        announce(feedback.message);
      }

      pending.current = null;
    }
  }, [announce, feedback]);

  async function readCurrentTenant() {
    const answer = await readRuns().catch(() => null);
    const current = answer?.inboundRecovery;

    if (!answer || !current || current.tenantId !== recovery?.tenantId) {
      return null;
    }

    return { answer, keys: new Set(current.issues.map(retryKey)) };
  }

  async function retry(
    issue: InboundProcessingIssue,
    button: HTMLButtonElement,
    action: "request" | { check: Receipt },
  ) {
    if (pending.current) {
      return;
    }

    pending.current = button;
    setFeedback({ busy: true, message: "Checking the latest workflow runs…" });
    const key = retryKey(issue);
    const next = new Map(receipts);
    const checkedAt = Date.now();
    let latest = await readCurrentTenant();
    let message: string;

    if (!mounted.current) {
      return;
    }

    if (action !== "request") {
      const previous = action.check;

      if (previous.kind === "unknown") {
        next.set(key, {
          kind: "unknown",
          checked: latest?.keys.has(key) ?? false,
        });
      }

      message = latest
        ? checkMessage(previous, latest.keys.has(key), checkedAt)
        : "Couldn’t refresh the workflow runs.";
    } else if (latest?.keys.has(key)) {
      setFeedback({ busy: true, message: "Requesting a retry…" });
      const outcome = await requestRetry(issue);
      next.set(key, outcome.receipt);
      latest = await readCurrentTenant();

      if (!mounted.current) {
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
      message = latest
        ? "The selection changed. No retry was sent."
        : "Couldn’t check the latest runs. No retry was sent.";
    }

    if (latest) {
      for (const [id, receipt] of next) {
        if (!latest.keys.has(id) || canRequestAgain(receipt, checkedAt)) {
          next.delete(id);
        }
      }

      onRead(latest.answer);
    }

    setReceipts(next);
    setFeedback({ busy: false, message });
  }

  const issues = recovery?.issues ?? [];

  if (issues.length === 0 && !feedback.message) {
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
                </ItemContent>
                <ItemActions className="flex-wrap">
                  {receipt ? actionButton({ check: receipt }) : null}
                  {!receipt || (receipt.kind === "unknown" && receipt.checked)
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
