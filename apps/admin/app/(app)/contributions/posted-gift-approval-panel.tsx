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
import { useId, useRef, useState } from "react";

import {
  postedChangeAnswer,
  postedChangesAnswer,
} from "./posted-change-answers";

import type {
  PostedChangeAction,
  PostedChangesView,
  PostedChangeView,
} from "@asym/api/admin/contribution-operations/types";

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
  approved: "Request approved. Gift unchanged.",
  refused: "Request refused. Gift unchanged.",
};
async function send(
  body: object,
  method: "POST" | "PATCH",
): Promise<Pick<PostedChangeView, "id" | "status">> {
  const response = await ownApiFetch(endpoint, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(
      typeof data?.error === "string"
        ? data.error
        : "Could not save the request.",
    );
  const result = postedChangeAnswer.safeParse(data);
  if (!result.success)
    throw new Error("Could not confirm whether the request was saved.");
  return result.data;
}

function ReasonFields({
  reason,
  setReason,
  confirmed,
  setConfirmed,
  decision = false,
  disabled,
}: {
  reason: string;
  setReason: (v: string) => void;
  confirmed: boolean;
  setConfirmed: (v: boolean) => void;
  decision?: boolean;
  disabled: boolean;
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
          disabled={disabled}
          value={reason}
          required
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <Field orientation="horizontal">
        <Checkbox
          id={id + "-confirm"}
          disabled={disabled}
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
  const sending = useRef(false);
  const decide = useMutation({
    mutationFn: (decision: "approve" | "reject") =>
      send({ requestId: request.id, decision, reason, confirmed }, "PATCH"),
    onSuccess: onSaved,
    onSettled: () => {
      sending.current = false;
    },
  });
  const submitDecision = (decision: "approve" | "reject") => {
    if (sending.current) return;
    sending.current = true;
    decide.mutate(decision);
  };
  const { proposal } = request;
  const proposed =
    proposal.amountCents !== undefined
      ? new Intl.NumberFormat(undefined, {
          style: "currency",
          currency: gift.currency ?? "USD",
        }).format(proposal.amountCents / 100)
      : (proposal.designation ??
        (proposal.fundId
          ? (gift.funds?.find((f) => f.id === proposal.fundId)?.name ??
            "Selected fund")
          : proposal.anonymous === undefined
            ? null
            : proposal.anonymous
              ? "Anonymous"
              : "Named"));
  const status = decide.data?.status ?? request.status;
  const pendingLabel =
    decide.variables === "approve" ? "Approving request…" : "Refusing request…";
  return (
    <li className="flex flex-col gap-2 rounded-md border p-3">
      <p className="font-medium">
        {titles[request.action]}
        {proposed && <> · {proposed}</>}
      </p>
      <p>{request.reason}</p>
      <p role="status">
        {decide.isPending ? pendingLabel : statusText[status]}
      </p>
      {request.decisionReason && (
        <p className="text-muted-foreground">{request.decisionReason}</p>
      )}
      {status === "pending" && request.canDecide && (
        <>
          <ReasonFields
            reason={reason}
            setReason={setReason}
            confirmed={confirmed}
            setConfirmed={setConfirmed}
            decision
            disabled={decide.isPending}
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
                onClick={() => submitDecision(d)}
              >
                {decide.isPending && decide.variables === d
                  ? pendingLabel
                  : d === "approve"
                    ? "Approve request"
                    : "Refuse request"}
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
  refreshRequests,
}: {
  gift: PostedChangesView;
  refreshRequests: () => Promise<void>;
}) {
  const id = useId();
  const [action, setAction] = useState<PostedChangeAction>("amount_correction");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const key = useRef<string | null>(null);
  const sending = useRef(false);
  const numeric = action === "refund" || action === "amount_correction";
  const choices = Object.entries(titles).filter(
    ([k]) =>
      (k !== "refund" || gift.canRefund) &&
      (k !== "imported_void" || gift.imported),
  );
  const proposal = numeric
    ? { amountCents: Number(value) }
    : action === "fund_correction"
      ? { fundId: value }
      : action === "designation_correction"
        ? { designation: value }
        : action === "anonymity_correction"
          ? { anonymous: value === "anonymous" }
          : {};
  const valid = numeric
    ? /^[1-9][0-9]{0,14}$/.test(value)
    : action === "imported_void" || Boolean(value.trim());
  const make = useMutation({
    mutationFn: (submittedKey: string) =>
      send(
        {
          giftId: gift.giftId,
          action,
          proposal,
          key: submittedKey,
          reason,
          confirmed,
        },
        "POST",
      ),
    onSettled: refreshRequests,
  });
  const submit = () => {
    if (
      sending.current ||
      make.isPending ||
      !valid ||
      !confirmed ||
      !validReason(reason)
    )
      return;
    sending.current = true;
    key.current ??= crypto.randomUUID();
    make.mutate(key.current, {
      onSuccess: (_answer, submittedKey) => {
        if (key.current !== submittedKey) return;
        key.current = null;
        setReason("");
        setValue("");
        setConfirmed(false);
      },
      onSettled: () => {
        sending.current = false;
      },
    });
  };
  const edit = (update: () => void) => {
    if (sending.current || make.isPending) return;
    update();
    key.current = null;
    setConfirmed(false);
    make.reset();
  };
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
            disabled={make.isPending}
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
                disabled={make.isPending}
                inputMode={numeric ? "numeric" : "text"}
                value={value}
                onChange={(e) => edit(() => setValue(e.target.value))}
              />
            )}
          </Field>
        )}
        <ReasonFields
          reason={reason}
          disabled={make.isPending}
          setReason={(v) => edit(() => setReason(v))}
          confirmed={confirmed}
          setConfirmed={setConfirmed}
        />
        <Button
          type="submit"
          disabled={
            !valid || !confirmed || !validReason(reason) || make.isPending
          }
        >
          {make.isPending ? "Submitting request…" : "Submit for approval"}
        </Button>
      </fieldset>
      <p role="status">
        {make.isPending
          ? "Submitting request…"
          : make.isSuccess
            ? "Request recorded."
            : null}
      </p>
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
  const queryClient = useQueryClient();
  const queryKey = [
    "posted-gift-requests",
    scope?.tenantId,
    scope?.userId,
    scope?.assignmentId,
    donationId,
  ];
  const invalidateRequests = () => queryClient.invalidateQueries({ queryKey });
  const query = useQuery({
    queryKey,
    retry: false,
    queryFn: async ({ signal }): Promise<PostedChangesView | null> => {
      const response = await ownApiFetch(
        endpoint + "?donationId=" + encodeURIComponent(donationId),
        { signal },
      );
      if (response.status === 403 || response.status === 404) return null;
      if (!response.ok) throw new Error("Could not load gift requests.");
      return postedChangesAnswer.parse(await response.json());
    },
  });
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
                  onSaved={() => void invalidateRequests()}
                />
              ))}
            </ul>
          )}
          {gift.canRequest && (
            <RequestForm
              key={gift.giftId}
              gift={gift}
              refreshRequests={invalidateRequests}
            />
          )}
        </>
      )}
    </section>
  );
}
