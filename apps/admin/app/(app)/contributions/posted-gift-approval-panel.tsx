import {
  POSTED_CHANGE_ACTIONS,
  postedChangesViewSchema,
  postedDecisionResult,
  postedExecutionResult,
  type PostedChangeAction,
  type PostedChangesView,
  type PostedChangeView,
} from "@asym/api/admin/contribution-operations/types";
import { useDocumentScope } from "@asym/database/document-scope";
import { ownApiFetch } from "@asym/database/own-api";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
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
import { useId, useState } from "react";

import { invalidateContributionOperationQueries } from "./contribution-detail-query";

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
class IndeterminatePostedChange extends Error {}
class PostedDecisionConflict extends Error {}
class PostedRequestConflict extends Error {}
async function send(body: object, method: "POST" | "PATCH") {
  const response = await ownApiFetch(endpoint, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new IndeterminatePostedChange(
      "Could not confirm whether the change was saved. Retry the same decision.",
    );
  });
  const data = await response.json().catch(() => null);
  if (!response.ok && response.status >= 500)
    throw new IndeterminatePostedChange(
      (typeof data?.error === "string"
        ? data.error
        : "Could not save the request.") +
        " Could not confirm the result. Retry the same decision.",
    );
  if (response.status === 409) {
    if (method === "PATCH")
      throw new PostedDecisionConflict(
        "The request changed. Review its current decision.",
      );
    throw new PostedRequestConflict(
      typeof data?.error === "string" && data.error.trim()
        ? data.error
        : "The gift changed. Review it before submitting again.",
    );
  }
  if (!response.ok)
    throw new Error(
      typeof data?.error === "string"
        ? data.error
        : "Could not save the request.",
    );
  const parsed =
    method === "PATCH"
      ? postedDecisionResult.safeParse(data)
      : postedExecutionResult.safeParse(data);
  if (!parsed.success)
    throw new IndeterminatePostedChange(
      "Could not confirm whether the change was saved. Retry this same decision.",
    );
  return parsed.data;
}

function ReasonFields({
  reason,
  setReason,
  confirmed,
  setConfirmed,
  decision = false,
}: {
  reason: string;
  setReason: (v: string) => void;
  confirmed: boolean;
  setConfirmed: (v: boolean) => void;
  decision?: boolean;
}) {
  const id = useId();
  return (
    <>
      <Field>
        <FieldLabel htmlFor={id}>
          {decision ? "Decision reason" : "Request reason"}
        </FieldLabel>
        <Textarea
          id={id}
          value={reason}
          required
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <Field orientation="horizontal">
        <Checkbox
          id={id + "-confirm"}
          checked={confirmed}
          onCheckedChange={setConfirmed}
        />
        <FieldLabel htmlFor={id + "-confirm"}>
          {decision ? "Confirm this decision" : "Confirm this request"}
        </FieldLabel>
      </Field>
    </>
  );
}

function validReason(reason: string) {
  const length = Array.from(
    reason.replace(/^[\s\u0085]+|[\s\u0085]+$/gu, ""),
  ).length;
  return length >= 3 && length <= 500;
}

function proposalLabel(request: PostedChangeView, gift: PostedChangesView) {
  switch (request.action) {
    case "amount_correction":
    case "refund":
      return new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: gift.currency,
      }).format(request.proposal.amountCents / 100);
    case "fund_correction":
      return (
        gift.funds.find((f) => f.id === request.proposal.fundId)?.name ??
        "Selected fund"
      );
    case "designation_correction":
      return request.proposal.designation;
    case "anonymity_correction":
      return request.proposal.anonymous ? "Anonymous" : "Named";
    case "imported_void":
      return null;
  }
}
function ChangeRow({
  request,
  gift,
  onSaved,
}: {
  request: PostedChangeView;
  gift: PostedChangesView;
  onSaved: () => void;
}) {
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const decide = useMutation({
    mutationFn: (decision: "approve" | "reject") =>
      send({ requestId: request.id, decision, reason, confirmed }, "PATCH"),
    onSuccess: onSaved,
    onError: (error) => {
      if (error instanceof PostedDecisionConflict) onSaved();
    },
  });
  const proposed = proposalLabel(request, gift);
  const status = postedDecisionResult.safeParse(decide.data);
  const shown = status.success ? status.data.status : request.status;
  return (
    <li className="flex flex-col gap-2 rounded-md border p-3">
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
      <p role="status">{statusText[shown]}</p>
      {request.decisionReason && (
        <p className="text-muted-foreground">{request.decisionReason}</p>
      )}
      {shown === "pending" && request.canDecide && (
        <>
          <ReasonFields
            reason={reason}
            setReason={setReason}
            confirmed={confirmed}
            setConfirmed={setConfirmed}
            decision
          />
          <div className="flex flex-wrap gap-2">
            {(["approve", "reject"] as const).map((d) => (
              <Button
                key={d}
                type="button"
                variant={d === "approve" ? "default" : "outline"}
                disabled={
                  !confirmed || !validReason(reason) || decide.isPending
                }
                onClick={() => decide.mutate(d)}
              >
                {d === "approve" ? "Approve request" : "Refuse request"}
              </Button>
            ))}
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
  onSaved,
}: {
  gift: PostedChangesView;
  onSaved: () => void;
}) {
  const id = useId();
  const choices = POSTED_CHANGE_ACTIONS.filter(
    (k) =>
      (gift.canRequest || gift.directActions.includes(k)) &&
      (k !== "refund" || gift.canRefund) &&
      (k !== "imported_void" || gift.imported),
  ).map((k) => [k, titles[k]] as const);
  const firstAction = choices[0]?.[0] ?? "amount_correction";
  const [action, setAction] = useState<PostedChangeAction>(firstAction);
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [reviewedRevision, setReviewedRevision] = useState<number | null>(null);
  const [lineId, setLineId] = useState("");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const direct = gift.directActions.includes(action);
  const lineAction =
    action === "fund_correction" || action === "designation_correction";
  const allocation =
    lineId || (gift.lines.length === 1 ? gift.lines[0]!.id : undefined);
  const numeric = action === "refund" || action === "amount_correction";
  const proposal = numeric
    ? { amountCents: Number(value) }
    : action === "fund_correction"
      ? { fundId: value, lineId: allocation }
      : action === "designation_correction"
        ? { designation: value, lineId: allocation }
        : action === "anonymity_correction"
          ? { anonymous: value === "anonymous" }
          : {};
  const valid =
    (!lineAction || Boolean(allocation) || gift.lines.length === 0) &&
    (numeric
      ? /^[1-9][0-9]{0,14}$/.test(value)
      : action === "imported_void" || Boolean(value.trim()));
  const make = useMutation({
    mutationFn: (body: Record<string, unknown>) => send(body, "POST"),
    onError: (error) => {
      if (error instanceof PostedRequestConflict) {
        setReviewedRevision(null);
        onSaved();
      }
    },
    onSuccess: () => {
      setKey(crypto.randomUUID());
      setReason("");
      setValue("");
      setReviewedRevision(null);
      onSaved();
    },
  });
  const retryBody =
    make.error instanceof IndeterminatePostedChange ? make.variables : null;
  const confirmed =
    reviewedRevision !== null && reviewedRevision === gift.revision;
  if (!confirmed && reviewedRevision !== null) setReviewedRevision(null);
  const edit = (update: () => void) => {
    if (make.isPending || make.error instanceof IndeterminatePostedChange)
      return;
    update();
    setKey(crypto.randomUUID());
    setReviewedRevision(null);
    make.reset();
  };
  if (choices.length === 0) return null;
  if (
    !retryBody &&
    !make.isPending &&
    !choices.some(([allowed]) => allowed === action)
  ) {
    setAction(firstAction);
    setReviewedRevision(null);
    setLineId("");
    setValue("");
    setKey(() => crypto.randomUUID());
  }
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (make.isPending) return;
        if (retryBody) {
          make.mutate(retryBody);
        } else if (valid && confirmed && validReason(reason)) {
          make.mutate({
            giftId: gift.giftId,
            action,
            proposal,
            key,
            reason,
            confirmed,
            revision: reviewedRevision,
            ...(direct ? { execute: true } : {}),
          });
        }
      }}
    >
      <fieldset
        disabled={make.isPending}
        className="flex min-w-0 flex-col gap-3"
      >
        <Field>
          <FieldLabel htmlFor={id}>Proposed change</FieldLabel>
          <Select
            value={action}
            items={Object.fromEntries(choices)}
            onValueChange={(next) => {
              if (next)
                edit(() => {
                  setAction(next);
                  setValue("");
                });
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
        {action !== "imported_void" && (
          <Field>
            <FieldLabel htmlFor={id + "-value"}>
              {numeric
                ? "Amount in cents"
                : action === "designation_correction"
                  ? "Proposed designation"
                  : action === "anonymity_correction"
                    ? "Donor visibility"
                    : "Destination fund"}
            </FieldLabel>
            {action === "fund_correction" ||
            action === "anonymity_correction" ? (
              <Select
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
                <SelectTrigger id={id + "-value"}>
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
                id={id + "-value"}
                inputMode={numeric ? "numeric" : "text"}
                value={value}
                onChange={(e) => edit(() => setValue(e.target.value))}
              />
            )}
          </Field>
        )}
        {lineAction && gift.lines.length > 1 && (
          <Field>
            <FieldLabel htmlFor={id + "-line"}>Allocation</FieldLabel>
            <Select
              value={lineId || null}
              onValueChange={(v) => edit(() => setLineId(v ?? ""))}
            >
              <SelectTrigger id={id + "-line"}>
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
        <ReasonFields
          reason={reason}
          setReason={(v) => edit(() => setReason(v))}
          confirmed={confirmed}
          setConfirmed={(checked) => {
            if (!retryBody)
              setReviewedRevision(checked ? (gift.revision ?? null) : null);
          }}
        />
        <Button
          type="submit"
          disabled={
            make.isPending ||
            (!retryBody && (!valid || !confirmed || !validReason(reason)))
          }
        >
          {direct
            ? action === "refund"
              ? "Queue refund"
              : "Apply correction"
            : "Submit for approval"}
        </Button>
      </fieldset>
      {make.isSuccess && (
        <p role="status">
          {make.data.status === "applied"
            ? "Correction applied."
            : make.data.status === "queued"
              ? "Refund queued."
              : "Request recorded."}
        </p>
      )}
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
}: {
  donationId: string;
}) {
  const scope = useDocumentScope();
  const heading = useId();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: [
      "posted-gift-requests",
      scope?.tenantId,
      scope?.userId,
      scope?.assignmentId,
      donationId,
    ],
    retry: false,
    queryFn: async ({ signal }): Promise<PostedChangesView | null> => {
      const response = await ownApiFetch(
        endpoint + "?donationId=" + encodeURIComponent(donationId),
        { signal },
      );
      if (response.status === 403 || response.status === 404) return null;
      if (!response.ok) throw new Error("Could not load gift requests.");
      return postedChangesViewSchema.parse(await response.json());
    },
  });
  const refreshGift = () => {
    void query.refetch();
    void invalidateContributionOperationQueries(client);
  };
  const gift = query.data;
  if (gift === null) return null;
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <h3 id={heading} className="font-medium">
        Posted gift requests
      </h3>
      {query.isPending && <p role="status">Loading requests…</p>}
      {query.isError && (
        <Alert role="alert">
          <AlertDescription>
            Could not load gift requests.{" "}
            <Button variant="link" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {query.isSuccess && gift && (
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
                  onSaved={refreshGift}
                />
              ))}
            </ul>
          )}
          {(gift.canRequest || gift.directActions.length > 0) && (
            <RequestForm gift={gift} onSaved={refreshGift} />
          )}
        </>
      )}
    </section>
  );
}
