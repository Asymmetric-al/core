import {
  POSTED_CHANGE_ACTIONS,
  onlinePaymentText,
  postedChangesViewSchema,
  postedDecisionResult,
  postedExecutionResult,
} from "@asym/api/admin/contribution-operations/types";
import type {
  ContributionSourceSurface,
  PostedChange,
  PostedChangeAction,
  PostedChangesView,
  PostedChangeView,
} from "@asym/api/admin/contribution-operations/types";
import {
  isSupportedCurrency,
  minorUnitExponent,
  parseMoneyToMinorUnits,
} from "@asym/api/money";
import { useDocumentScope } from "@asym/database/document-scope";
import { readKeptLoad, useListLoadOptions } from "@asym/database/load-failure";
import { ownApiFetch } from "@asym/database/own-api";
import { formatCents } from "@asym/missionary/components/money-units";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { z } from "zod";

import { GiftApprovalRule, asksSecondApprover } from "./gift-approval-rule";
import { invalidateContributionOperationQueries } from "./contribution-detail-query";
import {
  PostedChangeEffectNotice,
  usePostedChangeEffect,
} from "./posted-change-effect";
import { PostedGiftChangeHistory } from "./posted-gift-change-history";
import { runDetached } from "../_lib/route-guards";

const endpoint = "/api/admin/contribution-operations/posted-changes";

const titles: Record<PostedChangeAction, string> = {
  amount_correction: "Change amount",
  fund_correction: "Change fund",
  designation_correction: "Change designation",
  anonymity_correction: "Change anonymity",
  imported_void: "Void imported gift",
  refund: "Request refund",
};

const statusText = {
  pending: "Awaiting a decision.",
  approved: "Request approved.",
  refused: "Request refused. Gift unchanged.",
};

type PostedChangeErrorKind =
  | "indeterminate"
  | "decision_conflict"
  | "request_conflict";

class PostedChangeRequestError extends Error {
  override name = "PostedChangeRequestError";
  readonly kind: PostedChangeErrorKind;

  constructor(kind: PostedChangeErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

function isPostedChangeError(
  cause: unknown,
  kind: PostedChangeErrorKind,
): boolean {
  return cause instanceof PostedChangeRequestError && cause.kind === kind;
}

type PostedDecision =
  | { decision: "approve"; reviewedVersion: string }
  | { decision: "reject" };

type PostedDecisionRequestBody = PostedDecision & {
  requestId: string;
  reason: string;
  confirmed: boolean;
};

type PostedChangeCreateBody = PostedChange & {
  giftId: string;
  key: string;
  reason: string;
  confirmed: boolean;
  revision: number;
  reviewedVersion: string;
  execute?: true;
};

type PostedChangeRequestBody =
  | PostedDecisionRequestBody
  | PostedChangeCreateBody;

const postedErrorPayloadSchema = z.object({
  error: z.string().optional(),
});

function parseProposalAmount(value: string, currency: string): number | null {
  if (!isSupportedCurrency(currency)) {
    return null;
  }

  try {
    const units = parseMoneyToMinorUnits(value, currency);

    return units > 0 ? units : null;
  } catch {
    return null;
  }
}

const MAX_POSTED_CHANGE_MINOR_UNITS = 999_999_999_999_999;

function amountInputProblem(
  value: string,
  currency: string,
  amountCents: number | null,
): string | null {
  const code = currency.toUpperCase();

  if (!isSupportedCurrency(currency)) {
    return `Amount changes are not available for ${code} gifts.`;
  }

  if (amountCents !== null && amountCents > MAX_POSTED_CHANGE_MINOR_UNITS) {
    return `Enter an amount of ${formatCents(MAX_POSTED_CHANGE_MINOR_UNITS, currency)} or less.`;
  }

  if (amountCents !== null || !value.trim()) {
    return null;
  }

  const exponent = minorUnitExponent(currency);
  const example = exponent === 0 ? "1250" : `12.${"5".padEnd(exponent, "0")}`;

  return `Enter an amount above zero in ${code}, like ${example}.`;
}

function buildPostedChange(
  action: PostedChangeAction,
  value: string,
  allocation: string | undefined,
  amountCents: number | null,
): PostedChange | null {
  if (action === "imported_void") {
    return { action, proposal: {} };
  }

  if (!value.trim()) {
    return null;
  }

  switch (action) {
    case "refund":
    case "amount_correction": {
      return amountCents === null
        ? null
        : { action, proposal: { amountCents } };
    }

    case "fund_correction": {
      return { action, proposal: { fundId: value, lineId: allocation } };
    }

    case "designation_correction": {
      return { action, proposal: { designation: value, lineId: allocation } };
    }

    case "anonymity_correction": {
      return { action, proposal: { anonymous: value === "anonymous" } };
    }

    default: {
      return action satisfies never;
    }
  }
}

interface PostedChangeActionLabels {
  idleLabel: string;
  pendingLabel: string;
  reasonLabel: string;
  confirmLabel: string;
}

function postedChangeActionLabels(
  direct: boolean,
  action: PostedChangeAction,
): PostedChangeActionLabels {
  if (!direct) {
    return {
      idleLabel: "Submit for approval",
      pendingLabel: "Submitting request…",
      reasonLabel: "Request reason",
      confirmLabel: "Confirm this request",
    };
  }

  if (action === "refund") {
    return {
      idleLabel: "Queue refund",
      pendingLabel: "Queueing refund…",
      reasonLabel: "Reason",
      confirmLabel: "Confirm this refund",
    };
  }

  return {
    idleLabel: "Apply correction",
    pendingLabel: "Applying correction…",
    reasonLabel: "Reason",
    confirmLabel: "Confirm this correction",
  };
}

function proposedChangeTitle(
  direct: boolean,
  action: PostedChangeAction,
): string {
  return direct && action === "refund" ? "Refund gift" : titles[action];
}

function proposalValueFieldLabel(
  action: PostedChangeAction,
  numeric: boolean,
  currency: string,
): string {
  if (numeric) {
    return `Amount (${currency.toUpperCase()})`;
  }

  if (action === "designation_correction") {
    return "Proposed designation";
  }

  if (action === "anonymity_correction") {
    return "Donor visibility";
  }

  return "Destination fund";
}

function postedChangeStatusMessage(
  status: "applied" | "queued" | "pending" | "approved" | "refused",
): string {
  if (status === "applied") {
    return "Correction applied.";
  }

  if (status === "queued") {
    return "Refund queued.";
  }

  return "Request recorded.";
}

async function send(body: PostedChangeRequestBody, method: "POST" | "PATCH") {
  const response = await ownApiFetch(endpoint, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new PostedChangeRequestError(
      "indeterminate",
      "Could not confirm whether the change was saved. Retry the same decision.",
    );
  });

  const data: unknown = await response.json().catch(() => null);
  const parsedError = postedErrorPayloadSchema.safeParse(data);
  const errorText = parsedError.success ? parsedError.data.error : undefined;

  if (!response.ok && response.status >= 500) {
    throw new PostedChangeRequestError(
      "indeterminate",
      `${
        errorText ?? "Could not save the request."
      } Could not confirm the result. Retry the same decision.`,
    );
  }

  if (response.status === 409) {
    if (method === "PATCH") {
      throw new PostedChangeRequestError(
        "decision_conflict",
        errorText?.trim()
          ? errorText
          : "The request changed. Review its current decision.",
      );
    }

    throw new PostedChangeRequestError(
      "request_conflict",
      errorText?.trim()
        ? errorText
        : "The gift changed. Review it before submitting again.",
    );
  }

  if (!response.ok) {
    throw new Error(errorText ?? "Could not save the request.");
  }

  const parsed =
    method === "PATCH"
      ? postedDecisionResult.safeParse(data)
      : postedExecutionResult.safeParse(data);

  if (!parsed.success) {
    throw new PostedChangeRequestError(
      "indeterminate",
      "Could not confirm whether the request was saved. Retry this same decision.",
    );
  }

  return parsed.data;
}

function ReasonFields({
  reason,
  setReason,
  confirmed,
  setConfirmed,
  reasonLabel,
  confirmLabel,
  confirmDescribedBy,
  confirmDisabled,
  disabled,
}: {
  reason: string;
  setReason: (v: string) => void;
  confirmed: boolean;
  setConfirmed: (v: boolean) => void;
  reasonLabel: string;
  confirmLabel: string;
  confirmDescribedBy: string;
  confirmDisabled: boolean;
  disabled: boolean;
}) {
  const id = useId();

  return (
    <>
      <Field>
        <FieldLabel htmlFor={id}>{reasonLabel}</FieldLabel>
        <Textarea
          id={id}
          disabled={disabled}
          value={reason}
          required
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <Field orientation="horizontal">
        <Checkbox
          id={`${id}-confirm`}
          disabled={disabled || confirmDisabled}
          aria-describedby={confirmDescribedBy}
          checked={confirmed}
          onCheckedChange={setConfirmed}
        />
        <FieldLabel htmlFor={`${id}-confirm`}>{confirmLabel}</FieldLabel>
      </Field>
    </>
  );
}

function validReason(reason: string) {
  const trimmed = reason.replaceAll(/^[\s\u0085]+|[\s\u0085]+$/gu, "");
  let length = 0;

  for (let index = 0; index < trimmed.length; index += 1) {
    const codePoint = trimmed.codePointAt(index);

    if (codePoint !== undefined && codePoint > 0xff_ff) {
      index += 1;
    }

    length += 1;
  }

  return length >= 3 && length <= 500;
}

function closedGiftReason(gift: PostedChangesView): string | null {
  if (gift.approval?.giftCents !== 0) {
    return null;
  }

  return gift.imported
    ? "This gift was voided, so it can’t be changed."
    : "This gift was refunded or reversed in full, so it can’t be changed.";
}

function staleRequestNotice(request: PostedChangeView): string {
  const nextStep = request.canDecide
    ? "Refuse it, and ask for a new request if the change is still needed."
    : "Send a new request if the change is still needed.";

  return `This gift changed after this request was made, so this request can’t be approved. ${nextStep}`;
}

function proposalLabel(request: PostedChangeView, gift: PostedChangesView) {
  switch (request.action) {
    case "amount_correction":
    case "refund": {
      return formatCents(request.proposal.amountCents, gift.currency);
    }

    case "fund_correction": {
      return (
        gift.funds.find((f) => f.id === request.proposal.fundId)?.name ??
        "Selected fund"
      );
    }

    case "designation_correction": {
      return request.proposal.designation;
    }

    case "anonymity_correction": {
      return request.proposal.anonymous ? "Anonymous" : "Named";
    }

    case "imported_void": {
      return null;
    }

    default: {
      return null;
    }
  }
}

const REFUSAL_BASIS = "refusal";
const REFUSAL_NOTE = "If you refuse, nothing changes for the donor.";

function ChangeRow({
  request,
  gift,
  sourceSurface,
  onSaved,
}: {
  request: PostedChangeView;
  gift: PostedChangesView;
  sourceSurface: ContributionSourceSurface | undefined;
  onSaved: () => void;
}) {
  const effectId = useId();
  const [reason, setReason] = useState("");
  const [confirmedBasis, setConfirmedBasis] = useState<string | null>(null);
  const sending = useRef(false);

  const decide = useMutation({
    mutationFn: (body: PostedDecisionRequestBody) => send(body, "PATCH"),
    onSuccess: onSaved,
    onError: (error) => {
      if (!isPostedChangeError(error, "indeterminate")) {
        onSaved();
      }
    },
    onSettled: () => {
      sending.current = false;
    },
  });

  const proposed = proposalLabel(request, gift);
  const status = postedDecisionResult.safeParse(decide.data);
  const shown = status.success ? status.data.status : request.status;

  const pendingLabel =
    decide.variables?.decision === "approve"
      ? "Approving request…"
      : "Refusing request…";

  const closed = closedGiftReason(gift) !== null;
  const outdated = closed || request.giftChanged === true;
  const deciding = shown === "pending" && request.canDecide;

  const effect = usePostedChangeEffect(
    deciding && !outdated
      ? {
          giftId: gift.giftId,
          revision: gift.revision,
          requestId: request.id,
        }
      : null,
  );

  const onlyRefusal = outdated || effect.state === "refused";
  const shownEffect = effect.state === "ready" ? effect.version : null;
  const basis = onlyRefusal ? REFUSAL_BASIS : shownEffect;
  const confirmed = confirmedBasis !== null && confirmedBasis === basis;

  if (confirmedBasis !== null && !confirmed) {
    setConfirmedBasis(null);
  }

  const reviewedDecision = (
    decision: PostedDecision["decision"],
  ): PostedDecision | null => {
    if (decision === "reject") {
      return { decision };
    }

    return shownEffect === null
      ? null
      : { decision, reviewedVersion: shownEffect };
  };

  const submitDecision = (choice: PostedDecision["decision"]) => {
    const decision = reviewedDecision(choice);

    if (sending.current || !decision) {
      return;
    }

    sending.current = true;
    decide.mutate(
      {
        ...decision,
        requestId: request.id,
        reason,
        confirmed: true,
      },
      {
        onError: (error) => {
          if (!isPostedChangeError(error, "indeterminate")) {
            setConfirmedBasis(null);
            effect.renew();
          }
        },
      },
    );
  };

  const decisions = onlyRefusal
    ? (["reject"] as const)
    : (["approve", "reject"] as const);

  return (
    <li className="flex flex-col gap-2 rounded-md border p-3 @max-2xs/gift-sheet:px-1">
      <p className="font-medium">
        {titles[request.action]}
        {proposed && <> · {proposed}</>}
      </p>
      {(request.action === "fund_correction" ||
        request.action === "designation_correction") &&
        request.proposal.lineId && (
          <p>
            Allocation{" "}
            {gift.lines.find((l) => l.id === request.proposal.lineId)?.number ??
              request.proposal.lineId}
          </p>
        )}
      <p>{request.reason}</p>
      <p role="status">{decide.isPending ? pendingLabel : statusText[shown]}</p>
      {request.decisionReason && (
        <p className="text-muted-foreground">{request.decisionReason}</p>
      )}
      {shown === "pending" && request.giftChanged && !closed && (
        <p role="status">{staleRequestNotice(request)}</p>
      )}
      {deciding && (
        <>
          <PostedChangeEffectNotice
            id={effectId}
            answer={effect}
            title="What the donor will see if you approve"
            note={REFUSAL_NOTE}
            refusedNote={REFUSAL_NOTE}
            idleText={outdated ? REFUSAL_NOTE : undefined}
            sourceSurface={sourceSurface}
            onRetry={onSaved}
          />
          <ReasonFields
            reason={reason}
            setReason={setReason}
            confirmed={confirmed}
            setConfirmed={(checked) =>
              setConfirmedBasis(checked ? basis : null)
            }
            reasonLabel="Decision reason"
            confirmLabel="Confirm this decision"
            confirmDescribedBy={effectId}
            confirmDisabled={basis === null}
            disabled={decide.isPending}
          />
          <div className="flex flex-wrap gap-2">
            {decisions.map((d) => {
              const idleDecisionLabel =
                d === "approve" ? "Approve request" : "Refuse request";

              const label =
                decide.isPending && decide.variables.decision === d
                  ? pendingLabel
                  : idleDecisionLabel;

              return (
                <Button
                  key={d}
                  type="button"
                  size="multiline"
                  variant={d === "approve" ? "default" : "outline"}
                  disabled={
                    !confirmed || !validReason(reason) || decide.isPending
                  }
                  onClick={() => submitDecision(d)}
                >
                  {label}
                </Button>
              );
            })}
          </div>
        </>
      )}
      {decide.isError && (
        <Alert role="alert">
          <AlertDescription>{decide.error.message}</AlertDescription>
        </Alert>
      )}
    </li>
  );
}

function RequestForm({
  gift,
  sourceSurface,
  refreshRequests,
}: {
  gift: PostedChangesView;
  sourceSurface: ContributionSourceSurface | undefined;
  refreshRequests: () => Promise<void>;
}) {
  const id = useId();

  const allowedActions = POSTED_CHANGE_ACTIONS.filter(
    (k) =>
      (gift.canRequest || gift.directActions.includes(k)) &&
      (k !== "refund" || gift.canRefund) &&
      (k !== "imported_void" || gift.imported),
  );

  const firstAction = allowedActions[0] ?? "amount_correction";
  const [action, setAction] = useState<PostedChangeAction>(firstAction);
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");

  const [confirmation, setConfirmation] = useState<{
    checked: boolean;
    revision: number | undefined;
    direct?: boolean;
    effect?: string;
  }>({ checked: false, revision: undefined });

  const [lineId, setLineId] = useState("");

  const key = useRef<{ action: PostedChangeAction; value: string } | null>(
    null,
  );

  const sending = useRef(false);

  const lineAction =
    action === "fund_correction" || action === "designation_correction";

  const singleLine = gift.lines.length === 1 ? gift.lines[0] : undefined;
  const allocation = lineId || singleLine?.id;

  const numeric = action === "refund" || action === "amount_correction";

  const amountCents = numeric
    ? parseProposalAmount(value, gift.currency)
    : null;

  const direct =
    gift.directActions.includes(action) &&
    !asksSecondApprover(gift, action, amountCents);

  const payment = action === "amount_correction" ? gift.onlinePayment : null;
  const paymentText = payment ? onlinePaymentText(payment) : null;

  const amountProblem = numeric
    ? (amountInputProblem(value, gift.currency, amountCents) ??
      (payment &&
      paymentText &&
      amountCents !== null &&
      amountCents > payment.maximumCents
        ? paymentText.refusal
        : null))
    : null;

  let amountDescription: string | undefined;

  if (numeric) {
    amountDescription = amountProblem
      ? `${id}-value-error`
      : `${id}-value-preview`;

    if (paymentText && amountProblem !== paymentText.refusal) {
      amountDescription += ` ${id}-payment`;
    }
  }

  const allowed =
    (direct || gift.canRequest) &&
    (!lineAction || Boolean(allocation) || gift.lines.length === 0) &&
    amountProblem === null;

  const change = allowed
    ? buildPostedChange(action, value, allocation, amountCents)
    : null;

  const make = useMutation({
    mutationFn: (body: PostedChangeCreateBody) => send(body, "POST"),
    onError: (error) => {
      if (isPostedChangeError(error, "request_conflict")) {
        setConfirmation({ checked: false, revision: undefined });
      }
    },
    onSettled: refreshRequests,
  });

  const retryBody = isPostedChangeError(make.error, "indeterminate")
    ? make.variables
    : null;

  const effect = usePostedChangeEffect(
    change && !retryBody
      ? { giftId: gift.giftId, revision: gift.revision, ...change }
      : null,
  );

  const shownEffect = effect.state === "ready" ? effect.version : undefined;

  const confirmed =
    confirmation.checked &&
    confirmation.revision === gift.revision &&
    confirmation.direct === direct &&
    (retryBody !== null || confirmation.effect === shownEffect);

  if (confirmation.checked && !confirmed) {
    setConfirmation({ checked: false, revision: undefined });
  }

  const submit = () => {
    if (sending.current || make.isPending) {
      return;
    }

    let body: PostedChangeCreateBody;

    if (retryBody) {
      body = retryBody;
    } else {
      const { revision, effect: reviewedVersion } = confirmation;

      if (
        !change ||
        !confirmed ||
        revision === undefined ||
        reviewedVersion === undefined ||
        !validReason(reason)
      ) {
        return;
      }

      if (key.current?.action !== action) {
        key.current = { action, value: crypto.randomUUID() };
      }

      body = {
        ...change,
        giftId: gift.giftId,
        key: key.current.value,
        reason,
        confirmed,
        revision,
        reviewedVersion,
        ...(direct && { execute: true }),
      };
    }

    sending.current = true;
    make.mutate(body, {
      onSuccess: (_answer, submitted) => {
        if (key.current?.value !== submitted.key) {
          return;
        }

        key.current = null;
        setReason("");
        setValue("");
        setLineId("");
        setConfirmation({ checked: false, revision: undefined });
      },
      onError: (error) => {
        if (isPostedChangeError(error, "request_conflict")) {
          effect.renew();
        }
      },
      onSettled: () => {
        sending.current = false;
      },
    });
  };

  const edit = (update: () => void) => {
    if (
      sending.current ||
      make.isPending ||
      isPostedChangeError(make.error, "indeterminate")
    ) {
      return;
    }

    update();
    key.current = null;
    setConfirmation({ checked: false, revision: undefined });
    make.reset();
  };

  if (allowedActions.length === 0) {
    return null;
  }

  if (!retryBody && !make.isPending && !allowedActions.includes(action)) {
    setAction(firstAction);
    setConfirmation({ checked: false, revision: undefined });
    setLineId("");
    setValue("");
  }

  const activeCommand = make.isPending ? make.variables : retryBody;

  const displayDirect = activeCommand ? activeCommand.execute === true : direct;

  const displayTitle = proposedChangeTitle(displayDirect, action);

  const choices = allowedActions.map(
    (k) =>
      [
        k,
        k === action
          ? displayTitle
          : proposedChangeTitle(gift.directActions.includes(k), k),
      ] as const,
  );

  const { idleLabel, pendingLabel, reasonLabel, confirmLabel } =
    postedChangeActionLabels(displayDirect, action);

  let requestStatus: string | null = null;

  if (make.isPending) {
    requestStatus = pendingLabel;
  } else if (make.isSuccess) {
    requestStatus = postedChangeStatusMessage(make.data.status);
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <fieldset
        disabled={make.isPending}
        className="flex min-w-0 flex-col gap-3"
      >
        <Field>
          <FieldLabel htmlFor={id}>Proposed change</FieldLabel>
          <Select
            wrapLabels
            disabled={make.isPending}
            value={action}
            items={Object.fromEntries(choices)}
            onValueChange={(next) => {
              if (next) {
                edit(() => {
                  setAction(next);
                  setValue("");
                });
              }
            }}
          >
            <SelectTrigger id={id}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {choices.map(([k, label]) => (
                <SelectItem key={k} value={k}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <GiftApprovalRule
          gift={gift}
          action={action}
          blocked={!direct && !gift.canRequest}
        />
        {action !== "imported_void" && (
          <Field data-invalid={Boolean(amountProblem)}>
            <FieldLabel htmlFor={`${id}-value`}>
              {proposalValueFieldLabel(action, numeric, gift.currency)}
            </FieldLabel>
            {action === "fund_correction" ||
            action === "anonymity_correction" ? (
              <Select
                wrapLabels
                disabled={make.isPending}
                value={value || null}
                items={Object.fromEntries(
                  action === "fund_correction"
                    ? gift.funds.map((f) => [f.id, f.name])
                    : [
                        ["anonymous", "Anonymous"],
                        ["named", "Named"],
                      ],
                )}
                onValueChange={(v) => edit(() => setValue(v ?? ""))}
              >
                <SelectTrigger id={`${id}-value`}>
                  <SelectValue placeholder="Choose an option" />
                </SelectTrigger>
                <SelectContent>
                  {(action === "fund_correction"
                    ? gift.funds
                    : [
                        { id: "anonymous", name: "Anonymous" },
                        { id: "named", name: "Named" },
                      ]
                  ).map((o) => (
                    <SelectItem key={o.id} value={o.id}>
                      {o.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                id={`${id}-value`}
                disabled={make.isPending}
                inputMode={numeric ? "decimal" : "text"}
                aria-invalid={Boolean(amountProblem)}
                aria-describedby={amountDescription}
                value={value}
                onChange={(e) => edit(() => setValue(e.target.value))}
              />
            )}
            {paymentText && amountProblem !== paymentText.refusal && (
              <FieldDescription id={`${id}-payment`}>
                {paymentText.notice}
              </FieldDescription>
            )}
            {numeric && !amountProblem && (
              <FieldDescription id={`${id}-value-preview`} aria-live="polite">
                {amountCents === null
                  ? `Enter the amount in ${gift.currency.toUpperCase()}.`
                  : `${displayTitle}: ${formatCents(amountCents, gift.currency)}`}
              </FieldDescription>
            )}
            {numeric && (
              <FieldError
                id={`${id}-value-error`}
                errors={amountProblem ? [{ message: amountProblem }] : []}
              />
            )}
          </Field>
        )}
        {lineAction && gift.lines.length > 1 && (
          <Field>
            <FieldLabel htmlFor={`${id}-line`}>Allocation</FieldLabel>
            <Select
              wrapLabels
              disabled={make.isPending}
              value={lineId || null}
              onValueChange={(v) => edit(() => setLineId(v ?? ""))}
            >
              <SelectTrigger id={`${id}-line`}>
                <SelectValue placeholder="Choose an allocation" />
              </SelectTrigger>
              <SelectContent>
                {gift.lines.map((l) => (
                  <SelectItem key={l.id} value={l.id}>
                    Allocation {l.number}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        {!retryBody && (
          <PostedChangeEffectNotice
            id={`${id}-effect`}
            answer={effect}
            title={
              displayDirect
                ? "What the donor will see"
                : "What the donor will see if this is approved"
            }
            note={
              displayDirect
                ? undefined
                : "Nothing changes for the donor until then."
            }
            idleText="Complete the change to check what the donor will see."
            sourceSurface={sourceSurface}
            onRetry={() => {
              runDetached(refreshRequests());
            }}
          />
        )}
        <ReasonFields
          reason={reason}
          reasonLabel={reasonLabel}
          confirmLabel={confirmLabel}
          confirmDescribedBy={`${id}-effect`}
          confirmDisabled={!retryBody && shownEffect === undefined}
          disabled={make.isPending}
          setReason={(v) => edit(() => setReason(v))}
          confirmed={confirmed}
          setConfirmed={(checked) => {
            if (!retryBody) {
              setConfirmation(
                checked
                  ? {
                      checked: true,
                      revision: gift.revision,
                      direct,
                      effect: shownEffect,
                    }
                  : { checked: false, revision: undefined },
              );
            }
          }}
        />
        <Button
          type="submit"
          size="multiline"
          disabled={
            make.isPending ||
            (!retryBody && (!change || !confirmed || !validReason(reason)))
          }
        >
          {make.isPending ? pendingLabel : idleLabel}
        </Button>
      </fieldset>
      <p role="status">{requestStatus}</p>
      {make.isError && (
        <Alert role="alert">
          <AlertDescription>{make.error.message}</AlertDescription>
        </Alert>
      )}
    </form>
  );
}

export function PostedGiftApprovalPanel({
  donationId,
  postedOnly = false,
  sourceSurface,
}: {
  donationId: string;
  postedOnly?: boolean;
  sourceSurface?: ContributionSourceSurface;
}) {
  const scope = useDocumentScope();
  const heading = useId();
  const queryClient = useQueryClient();

  const queryKey = [
    "posted-gift-requests",
    scope?.tenantId,
    scope?.userId,
    scope?.assignmentId,
    donationId,
    postedOnly,
  ];

  const refreshGift = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey }),
      invalidateContributionOperationQueries(queryClient),
    ]);
  };

  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }): Promise<PostedChangesView | null> => {
      const response = await ownApiFetch(
        `${endpoint}?${postedOnly ? "giftId" : "donationId"}=${encodeURIComponent(donationId)}`,
        { signal },
      );

      if (response.status === 403 || response.status === 404) {
        return null;
      }

      if (!response.ok) {
        const failure = new Error("Could not load gift requests.") as Error & {
          status?: number;
        };

        failure.status = response.status;

        throw failure;
      }

      try {
        return postedChangesViewSchema.parse(await response.json());
      } catch (error) {
        throw new Error("Could not read the gift requests.", { cause: error });
      }
    },
    ...useListLoadOptions(queryKey, 0),
  });

  const kept = readKeptLoad(query);
  const gift = kept.data;

  if (gift === null) {
    return null;
  }

  const closedReason = gift ? closedGiftReason(gift) : null;

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <h3 id={heading} className="font-medium">
        Posted gift requests
      </h3>
      {query.isPending && <p role="status">Loading requests…</p>}
      {kept.loadError && (
        <Alert role="alert">
          <AlertDescription>
            Could not load gift requests.{" "}
            <Button
              variant="link"
              onClick={() => {
                runDetached(query.refetch());
              }}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {kept.refreshError ? (
        <DataGridRefreshNotice
          className="px-0"
          error={{
            title: "Couldn't refresh gift requests",
            message: "This is the last loaded list. It may be out of date.",
            onRetry: () => {
              runDetached(query.refetch());
            },
          }}
        />
      ) : null}
      {gift && (
        <>
          {gift.requests.length === 0 ? (
            <p>No change requests.</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {gift.requests.map((r) => (
                <ChangeRow
                  key={r.id}
                  request={r}
                  gift={gift}
                  sourceSurface={sourceSurface}
                  onSaved={() => {
                    runDetached(refreshGift());
                  }}
                />
              ))}
            </ul>
          )}
          <PostedGiftChangeHistory gift={gift} />
          {closedReason && <p role="status">{closedReason}</p>}
          {!closedReason &&
            (gift.canRequest || gift.directActions.length > 0) && (
              <RequestForm
                key={gift.giftId}
                gift={gift}
                sourceSurface={sourceSurface}
                refreshRequests={refreshGift}
              />
            )}
        </>
      )}
    </section>
  );
}
