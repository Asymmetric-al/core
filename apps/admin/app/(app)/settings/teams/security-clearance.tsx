"use client";

import {
  CLEARANCE_ROLES,
  clearanceAnswerSchema,
  clearanceRoleAnswerSchema,
  clearanceRoleBodySchema,
  IDENTITY_TEXT_LIMIT,
} from "@asym/api/admin/worker-clearance/contract";
import type { SecurityClearance } from "@asym/api/admin/worker-clearance/contract";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ownApiFetch } from "@asym/database/own-api";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { Label } from "@asym/ui/components/shadcn/label";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { RefObject, SubmitEvent } from "react";

import { runDetached } from "../../_lib/route-guards";

import { writeFailure } from "./member-write";
import { routeErrorText } from "./staff-directory";

import {
  isUnknownOutcome,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";

type Role = SecurityClearance["roles"][number];

const labels: Record<Role["role"], string> = {
  tenant_admin: "Administrators",
  "staff:finance": "Finance",
  "staff:development": "Development",
  "staff:member_care": "Member care",
  "staff:mobilizer": "Mobilizer",
  "staff:hr": "HR",
};

const path = "/api/admin/worker-clearance";

const missing =
  "Couldn’t confirm the current roles. Reload security clearance before making a change.";

const currentRoles = clearanceAnswerSchema.refine(
  ({ roles }) =>
    roles.length === CLEARANCE_ROLES.length &&
    new Set(roles.map(({ role }) => role)).size === CLEARANCE_ROLES.length,
);

function action(row: Role) {
  return `${row.holds ? "Remove clearance from" : "Give clearance to"} ${labels[row.role]}`;
}

function countMembers(members: number) {
  return `${members} ${members === 1 ? "member" : "members"}`;
}

function ChangeClearance({
  row,
  close,
  focusAfterRefresh,
  refresh,
}: {
  row: Role;
  close: () => void;
  focusAfterRefresh: RefObject<HTMLElement | null>;
  refresh: (message: string) => void;
}) {
  const id = useId();
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const refreshed = useRef(false);
  const holds = !row.holds;
  const confirm = holds ? "Give clearance" : "Remove clearance";

  const command = clearanceRoleBodySchema.safeParse({
    role: row.role,
    holds,
    reason: reason.trim(),
  });

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending || !command.success) {
      return;
    }

    setPending(true);
    setProblem(null);

    const finish = (message: string) => {
      refreshed.current = true;
      refresh(message);
    };

    try {
      const answer = await writeRoute(
        () =>
          ownApiFetch(`${path}/roles`, {
            method: "PUT",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify(command.data),
          }),
        clearanceRoleAnswerSchema.refine(
          (receipt) => receipt.role === row.role && receipt.holds === holds,
        ),
        { refused: "Couldn’t change security clearance." },
        routeErrorText,
      );

      finish(
        answer.changed
          ? `Security clearance ${holds ? "given to" : "removed from"} ${labels[row.role]}.`
          : "That role already had this setting.",
      );
    } catch (error) {
      if (isUnknownOutcome(error)) {
        finish(
          "The change could not be confirmed. Check the current roles before trying again.",
        );

        return;
      }

      setProblem(
        writeFailure(error, "Couldn’t change security clearance.").message,
      );
      setPending(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) {
          close();
        }
      }}
    >
      <DialogContent
        scrollable
        finalFocus={() =>
          refreshed.current ? focusAfterRefresh.current : true
        }
      >
        <DialogHeader>
          <DialogTitle>{action(row)}</DialogTitle>
          <DialogDescription>
            {labels[row.role]} has {countMembers(row.members)}. This change
            applies to everyone in the role now and in the future. Other roles
            and individual grants can still give access.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => runDetached(submit(event))}
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor={id}>Reason for this change</Label>
            <Textarea
              id={id}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={pending}
              maxLength={IDENTITY_TEXT_LIMIT}
              required
              aria-describedby={`${id}-hint`}
            />
            <p id={`${id}-hint`} className="text-sm text-muted-foreground">
              The audit log keeps this reason. Leave out private names and
              locations.
            </p>
          </div>
          {problem ? (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={close}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !command.success}>
              {pending ? "Saving…" : confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Load =
  | { state: "loading" | "failed" }
  | { state: "ready"; value: SecurityClearance };

async function loadRoles(): Promise<Load> {
  try {
    const value = await readRoute(
      () => ownApiFetch(path, { cache: "no-store" }),
      currentRoles,
      { refused: missing, unread: missing },
    );

    return { state: "ready", value };
  } catch {
    return { state: "failed" };
  }
}

export function SecurityClearanceSection() {
  const heading = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [editing, setEditing] = useState<Role | null>(null);
  const [notice, setNotice] = useState("");

  const read = () => loadRoles().then((answer) => setLoad(answer));

  async function reload(message: string) {
    setEditing(null);
    setNotice(message);
    setLoad({ state: "loading" });
    await read();
  }

  const begin = useEffectEvent(() => runDetached(read()));

  useEffect(() => begin(), []);

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <h2
        ref={headingRef}
        id={heading}
        tabIndex={-1}
        className="text-lg font-semibold"
      >
        Security clearance
      </h2>
      <p className="max-w-prose text-sm text-muted-foreground">
        Clearance lets staff see a protected worker’s legal name and precise
        location. Each read needs a reason and goes in the audit log. Member
        Care records have separate permissions.
      </p>
      <div role="status" className="text-sm">
        {notice ? <p>{notice}</p> : null}
        {load.state === "loading" ? <p>Checking roles…</p> : null}
        {load.state === "ready" ? (
          <p>{countMembers(load.value.people)} with clearance through a role</p>
        ) : null}
      </div>
      {load.state === "failed" ? (
        <p role="alert" className="text-sm text-destructive">
          {missing}
        </p>
      ) : null}
      {load.state === "ready" ? (
        <ul className="divide-y rounded-lg border px-4">
          {load.value.roles.map((row) => (
            <li
              key={row.role}
              className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
            >
              <div>
                <p className="font-medium">{labels[row.role]}</p>
                <p className="text-muted-foreground">
                  {countMembers(row.members)} ·{" "}
                  {row.holds
                    ? "Has clearance"
                    : "No clearance through this role"}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={action(row)}
                onClick={() => setEditing(row)}
              >
                {row.holds ? "Remove clearance" : "Give clearance"}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={load.state === "loading"}
          onClick={() => runDetached(reload(""))}
        >
          Reload security clearance
        </Button>
        <ButtonLink
          variant="outline"
          render={<Link href="/settings/security" />}
        >
          Open security queue
        </ButtonLink>
      </div>
      {editing ? (
        <ChangeClearance
          row={editing}
          close={() => setEditing(null)}
          focusAfterRefresh={headingRef}
          refresh={(message) => runDetached(reload(message))}
        />
      ) : null}
    </section>
  );
}
