"use client";

import { ownMemberCareReceiptSchema } from "@asym/api/admin/members/command-answers";
import {
  buildTenantPrefix,
  nameAddressPrefix,
  parseTenantAddress,
} from "@asym/auth/tenant-address";
import { withAppBasePath } from "@asym/database/document-reload";
import { useDocumentScope } from "@asym/database/document-scope";
import { ownApiFetch } from "@asym/database/own-api";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import { useId, useState } from "react";
import type { SubmitEvent } from "react";

import { runDetached } from "../../_lib/route-guards";

import { ReadAfterWriteFailed, writeFailure } from "./member-write";
import type { AfterUnknownWrite } from "./member-write";
import { routeErrorText, staffName } from "./staff-directory";
import type { StaffAccount, StaffSubroleValue } from "./staff-directory";

import {
  isUnknownOutcome,
  writeRoute,
} from "@/features/mission-control/route-answer";

export const MEMBER_CARE_EXPLANATION =
  "Member Care holds private records about your workers: contact history, care notes, goals and schedules. They are kept apart from running the organization, so being an administrator does not open them. Only the Member care role does.";

export const OWN_MEMBER_CARE = "own-member-care";

const ROLE_CHOICE_LABELS: Record<StaffSubroleValue, string> = {
  development: "Development",
  finance: "Finance",
  hr: "HR",
  member_care: "Member care",
  mobilizer: "Mobilizer",
};

export type MemberCareStep = "give" | "give-up";

export function isAdministrator(account: StaffAccount): boolean {
  return Boolean(account.is_tenant_admin) || account.role === "admin";
}

export function isStaffRow(account: StaffAccount): boolean {
  return account.role === "staff" || account.role === "admin";
}

export function opensMemberCare(account: StaffAccount): boolean {
  return isStaffRow(account) && account.staff_role === "member_care";
}

export function canGiveUpMemberCare(
  account: StaffAccount,
  self: boolean,
): boolean {
  return self && opensMemberCare(account) && !isAdministrator(account);
}

function peopleWithMemberCare(accounts: readonly StaffAccount[]) {
  const people = new Map<string, StaffAccount>();

  for (const account of accounts) {
    if (opensMemberCare(account)) {
      people.set(account.user_id ?? account.id, account);
    }
  }

  return [...people.values()];
}

export function ownRolePrefix(
  currentPrefix: string,
  subRole: StaffSubroleValue,
  ownStaffRoles: number,
): string {
  const named = ownStaffRoles > 1 ? subRole : null;
  const address = parseTenantAddress(currentPrefix);

  return address
    ? buildTenantPrefix(address.tenantId, named)
    : nameAddressPrefix(named);
}

export function MemberCareRoleHint({
  id,
  staffRole,
}: {
  id: string;
  staffRole: StaffSubroleValue;
}) {
  return staffRole === "member_care" ? (
    <p id={id} className="text-sm text-muted-foreground">
      {MEMBER_CARE_EXPLANATION}
    </p>
  ) : null;
}

function breadth(count: number): string {
  if (count === 0) {
    return "Nobody has Member Care access";
  }

  return count === 1
    ? "1 person has Member Care access"
    : `${count} people have Member Care access`;
}

function breadthText(
  accounts: readonly StaffAccount[] | undefined,
  { failed, held }: { failed: boolean; held: boolean },
): string {
  if (failed) {
    return "Who has Member Care access couldn’t be read.";
  }

  if (!accounts) {
    return "Checking who has Member Care access…";
  }

  return held
    ? "A member change is not confirmed yet, so who has Member Care access may have changed."
    : breadth(peopleWithMemberCare(accounts).length);
}

export function MemberCareAccessSection({
  accounts,
  failed,
  held,
  isOwnRow,
  onGive,
}: {
  accounts: readonly StaffAccount[] | undefined;
  failed: boolean;
  held: boolean;
  isOwnRow: (account: StaffAccount) => boolean;
  onGive: () => void;
}) {
  const headingId = useId();
  const scope = useDocumentScope();
  const known = accounts && !failed && !held ? accounts : null;
  const holders = known ? peopleWithMemberCare(known) : [];

  const ownStaff = (known ?? []).filter(
    (account) => isOwnRow(account) && isStaffRow(account),
  );

  const hasAccess = ownStaff.some(opensMemberCare);

  const hasColleague = (known ?? []).some(
    (account) => isAdministrator(account) && !isOwnRow(account),
  );

  const careAddress =
    hasAccess && scope
      ? withAppBasePath(
          `${ownRolePrefix(scope.addressPrefix, "member_care", ownStaff.length)}/care`,
        )
      : null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-lg font-semibold">
        Member Care access
      </h2>
      <p className="max-w-prose text-sm text-muted-foreground">
        {MEMBER_CARE_EXPLANATION} A private note can be read only by the person
        who wrote it.
      </p>
      <div className="flex flex-col gap-1 text-sm">
        <p role="status" className="font-medium">
          {breadthText(accounts, { failed, held })}
        </p>
        {holders.length > 0 ? (
          <ul
            aria-label="People with Member Care access"
            className="flex flex-wrap gap-x-4 gap-y-1"
          >
            {holders.map((account) => (
              <li key={account.user_id ?? account.id} className="wrap-anywhere">
                {staffName(account)}
                {isOwnRow(account) ? " (you)" : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {known && !hasAccess && hasColleague ? (
        <p className="max-w-prose text-sm text-muted-foreground">
          Your organization has another administrator. If you serve in Member
          Care, ask them to invite you with the Member care role. Changing the
          role you have now would replace it.
        </p>
      ) : null}
      {known && !hasAccess && !hasColleague ? (
        <div>
          <Button type="button" variant="outline" onClick={onGive}>
            Give me Member Care access
          </Button>
        </div>
      ) : null}
      {careAddress === null ? null : (
        <div>
          <ButtonLink href={careAddress} variant="outline">
            Open Member Care
          </ButtonLink>
        </div>
      )}
    </section>
  );
}

const STEP_WORDS = {
  give: {
    title: "Give yourself Member Care access",
    placeholder: "Why do you need Member Care access?",
    submit: "Give me access",
    refused: "Could not give you Member Care access.",
  },
  "give-up": {
    title: "Give up Member Care",
    placeholder: "Why give up Member Care?",
    submit: "Give up Member Care",
    refused: "Could not give up Member Care.",
  },
} as const;

export function MemberCareAccessDialog({
  step,
  administratorRole,
  onClose,
  onChanged,
  held,
  readFailed,
  readLabel,
  onReadAgain,
  onUnknown,
}: {
  step: MemberCareStep;
  administratorRole: StaffSubroleValue;
  onClose: () => void;
  onChanged: (enabled: boolean) => void;
} & AfterUnknownWrite) {
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const words = STEP_WORDS[step];
  const enabled = step === "give";

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      await writeRoute(
        () =>
          ownApiFetch("/api/admin/members/member-care", {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({ enabled, reason }),
          }),
        ownMemberCareReceiptSchema(enabled),
        { refused: words.refused },
        routeErrorText,
      );
      onClose();
      onChanged(enabled);
    } catch (error_) {
      const failure = writeFailure(error_, words.refused);

      if (isUnknownOutcome(failure)) {
        onUnknown(failure);
      } else {
        setError(failure.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent scrollable>
        <DialogHeader>
          <div className="pr-9 text-start">
            <DialogTitle>{words.title}</DialogTitle>
          </div>
          <DialogDescription>
            {enabled
              ? MEMBER_CARE_EXPLANATION
              : "Member Care closes for you. Your administrator role stays as it is, and the records are kept."}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => runDetached(handleSubmit(event))}
          className="flex flex-col gap-4"
        >
          {error || held ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription>
                <p>{error ?? held?.message}</p>
                {error ? null : (
                  <ReadAfterWriteFailed
                    readFailed={readFailed}
                    readLabel={readLabel}
                    onReadAgain={onReadAgain}
                  />
                )}
              </AlertDescription>
            </Alert>
          ) : null}
          {enabled ? (
            <p className="text-sm">
              You get a second role beside your administrator role. When you
              open Mission Control, Core then asks which one to use:{" "}
              <strong>{ROLE_CHOICE_LABELS[administratorRole]}</strong>
              {administratorRole === "development"
                ? " (Fundraising in the members list)"
                : null}{" "}
              is your administrator role, and{" "}
              <strong>{ROLE_CHOICE_LABELS.member_care}</strong> opens Member
              Care.
            </p>
          ) : null}
          <p className="text-sm">
            Core records this change with your name, the time and your reason.
          </p>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId}>Reason</Label>
            <Input
              id={reasonId}
              required
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={words.placeholder}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant={enabled ? "default" : "destructive"}
              disabled={submitting || Boolean(held)}
            >
              {submitting ? "Saving…" : words.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
