"use client";

import {
  invitationRevokeReceiptSchema,
  memberRoleChangeReceiptSchema,
  membershipRevokeReceiptSchema,
} from "@asym/api/admin/members/command-answers";
import { readableCreatedMembershipInvitationSchema } from "@asym/api/admin/members/invitation-answer";
import type { InvitationAnswerReason } from "@asym/api/admin/members/invitation-answer";
import { useRoutePathname } from "@asym/auth/tenant-navigation";
import { loadDocument, withAppBasePath } from "@asym/database/document-reload";
import { useDocumentScope } from "@asym/database/document-scope";
import { readKeptLoad, useListLoadOptions } from "@asym/database/load-failure";
import { ownApiFetch } from "@asym/database/own-api";
import { useMC } from "@asym/lib/mission-control/context";
import { foldForSearch } from "@asym/lib/search-text";
import {
  DataGridPanel,
  DataGridRefreshNotice,
  DataGridSearch,
  DataGridSortSelect,
  dataGridFeatures,
  useTable,
} from "@asym/ui/components/data-grid-panel";
import type {
  DataGridColumnDef,
  PaginationState,
  SortingState,
} from "@asym/ui/components/data-grid-panel";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { DataGridColumnHeader } from "@asym/ui/components/reui/data-grid/data-grid-column-header";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode, SubmitEvent } from "react";
import { toast } from "sonner";

import { runDetached } from "../../_lib/route-guards";

import {
  InviteMissionaryFields,
  InviteMissionarySubmit,
} from "./invite-missionary-fields";
import {
  MemberCareAccessDialog,
  MemberCareAccessSection,
  MemberCareRoleHint,
  OWN_MEMBER_CARE,
  canGiveUpMemberCare,
  isStaffRow,
  opensMemberCare,
  ownRolePrefix,
} from "./member-care-access";
import type { MemberCareStep } from "./member-care-access";
import { ReadAfterWriteFailed, writeFailure } from "./member-write";
import type { AfterUnknownWrite } from "./member-write";
import { SecurityClearanceSection } from "./security-clearance";
import {
  STAFF_SUBROLE_OPTIONS,
  loadPendingInvitations,
  loadStaffAccounts,
  memberRowKey,
  readRouteRefusal,
  routeErrorText,
  staffName,
  staffRoleLabel,
  staffSubroleLabel,
} from "./staff-directory";
import type {
  PendingInvitation,
  StaffAccount,
  StaffSubroleValue,
} from "./staff-directory";

import {
  notMailedLine,
  notMailedSentence,
  notMailedTitle,
} from "@/features/mission-control/invitation-not-mailed";
import {
  isUnknownOutcome,
  RefusedWrite,
  UnknownOutcomeError,
  writeRoute,
} from "@/features/mission-control/route-answer";
import {
  NOT_CONFIRMED,
  UnconfirmedWriteAlert,
} from "@/features/mission-control/unconfirmed-write-alert";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";
import type { UnconfirmedWrite } from "@/features/mission-control/use-reread-after-unknown";
import {
  useInviteWorker,
  WorkerRequestError,
} from "@/features/mission-control/workers/workers-api";

const MEMBERS_QUERY_KEY = ["admin", "members-directory"] as const;
const INVITATIONS_QUERY_KEY = ["admin", "member-invitations"] as const;

function isStaffSubrole(
  value: string | null | undefined,
): value is StaffSubroleValue {
  return STAFF_SUBROLE_OPTIONS.some((option) => option.value === value);
}

const INVITATION_CONFLICT_GUIDANCE =
  "A private link is unavailable while an earlier invitation email is pending or unconfirmed, even after revocation. In that case, invite again when your email sender is ready.";

const REISSUE =
  "Revoke this invitation and invite again if a new invitation is needed.";

const REISSUE_BY_EMAIL =
  "To send a replacement by email, revoke this invitation and invite again when your email sender is ready.";

const mailDeliveryText: Record<
  NonNullable<PendingInvitation["mail_delivery"]>,
  string
> = {
  waiting: "Waiting to send.",
  sent: "Email sent.",
  bounced: `This address bounced. Check the email address before reissuing. ${REISSUE}`,
  spam: `This address reported mail as spam. Check with the recipient before reissuing. ${REISSUE}`,
  sender_unready: `Email not sent. Check the organization’s email settings. ${REISSUE}`,
  suppressed: `Email not sent. This address bounced or was blocked. ${REISSUE}`,
  do_not_contact: `Email not sent. This person asked not to be contacted. Wait for their permission before reissuing. ${REISSUE}`,
  uncertain: `Delivery could not be confirmed. A private link is unavailable even after revocation. ${REISSUE_BY_EMAIL}`,
  not_sent: `Email not sent. ${REISSUE_BY_EMAIL}`,
};

function isPendingInvitationLive(invitation: PendingInvitation): boolean {
  if (invitation.status !== "issued") {
    return false;
  }

  const expiresMs = Date.parse(invitation.expires_at);

  return Number.isNaN(expiresMs) ? true : expiresMs > Date.now();
}

function formatExpiry(iso: string): string {
  const date = new Date(iso);

  if (Number.isNaN(date.getTime())) {
    return iso;
  }

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

type CreatedInviteBanner = {
  email: string;
  role: "staff" | "missionary";
  staffRole: string | null;
  isTenantAdmin: boolean;
  delivery: "mailed" | "not-mailed" | "handoff" | "queued" | "already_issued";
  handoffUrl?: string;
  reason?: InvitationAnswerReason;
  expiresAt: string;
};

const ANSWER_UNREAD =
  "The invitation may have been created, but its answer couldn’t be read. Pending invitations are being read again: check them before you invite again.";

const HANDOFF_NEW_ACCOUNT =
  "If the person needs an account, revoke this invitation and invite them again once your email sender is ready.";

function invitationRoleLabel(invitation: PendingInvitation): string {
  if (invitation.role === "missionary") {
    return "Missionary";
  }

  return invitation.is_tenant_admin
    ? `Administrator · ${staffSubroleLabel(invitation.staff_role)}`
    : staffSubroleLabel(invitation.staff_role);
}

function inviteDialogTitle(created: CreatedInviteBanner | null): string {
  if (!created) {
    return "Invite member";
  }

  switch (created.delivery) {
    case "queued": {
      return "Invitation queued";
    }

    case "handoff": {
      return "This link requires an existing account";
    }

    case "already_issued": {
      return "Invitation already issued";
    }

    case "mailed": {
      return "Invitation sent";
    }

    case "not-mailed": {
      return notMailedTitle(created.reason);
    }

    default: {
      return "Invite member";
    }
  }
}

function inviteDialogDescription(created: CreatedInviteBanner | null): string {
  if (!created) {
    return "Invite a staff member or missionary to your organization.";
  }

  switch (created.delivery) {
    case "queued": {
      return "The invitation is queued for email delivery.";
    }

    case "handoff": {
      return `Your organization’s email sender isn’t ready. If the person can sign in with the invited email address, share this one-time link privately with them. It’s shown only here. ${HANDOFF_NEW_ACCOUNT}`;
    }

    case "already_issued": {
      return "Check pending invitations. To get another link, revoke the original invitation and invite again.";
    }

    case "mailed": {
      return "The invited person accepts from the email, on the organization’s own address.";
    }

    case "not-mailed": {
      return notMailedLine(created.reason);
    }

    default: {
      return "Invite a staff member or missionary to your organization.";
    }
  }
}

function inviteStatusMessage(
  created: CreatedInviteBanner | null,
  copyStatus: string,
): string {
  if (created?.delivery === "mailed") {
    return `We’ve emailed ${created.email} a link to accept the invitation. It works once, until the invitation expires.`;
  }

  if (created?.delivery === "queued") {
    return `Invitation email queued for ${created.email}.`;
  }

  return copyStatus;
}

function roleSubmitLabel(submitting: boolean, isSelf: boolean): string {
  if (submitting) {
    return "Saving…";
  }

  return isSelf ? "Give up administrator role" : "Save role";
}

function MemberName({
  account,
  self,
}: {
  account: StaffAccount;
  self: boolean;
}) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className="wrap-anywhere whitespace-normal">
        {staffName(account)}
      </span>
      {self ? <Badge variant="outline">You</Badge> : null}
    </span>
  );
}

function OwnMembershipNotice() {
  return (
    <span className="text-sm whitespace-normal text-muted-foreground">
      You can’t revoke your own membership.
    </span>
  );
}

function memberColumns({
  canManage,
  isOwnRow,
  isCurrentRow,
  memberHolds,
  membersHeld,
  onChangeRole,
  onRevoke,
  onGiveUpCare,
}: {
  canManage: boolean;
  isOwnRow: (account: StaffAccount) => boolean;
  isCurrentRow: (account: StaffAccount) => boolean;
  memberHolds: Readonly<Record<string, UnconfirmedWrite>>;
  membersHeld: boolean;
  onChangeRole: (key: string) => void;
  onRevoke: (key: string) => void;
  onGiveUpCare: () => void;
}): DataGridColumnDef<StaffAccount>[] {
  const base: DataGridColumnDef<StaffAccount>[] = [
    {
      id: "name",
      accessorFn: staffName,
      header: ({ column }) => (
        <DataGridColumnHeader column={column} title="Name" />
      ),
      cell: ({ row }) => (
        <MemberName account={row.original} self={isOwnRow(row.original)} />
      ),
      meta: { headerTitle: "Name" },
    },
    {
      accessorKey: "email",
      header: ({ column }) => (
        <DataGridColumnHeader column={column} title="Email" />
      ),
      cell: ({ row }) => (
        <span className="wrap-anywhere whitespace-normal">
          {row.original.email || "No email on file"}
        </span>
      ),
      meta: { headerTitle: "Email" },
    },
    {
      id: "role",
      accessorFn: (account) => {
        const baseLabel = staffRoleLabel(account);

        if (
          (account.is_tenant_admin || account.role === "admin") &&
          account.staff_role
        ) {
          return `${baseLabel} ${staffSubroleLabel(account.staff_role)}`;
        }

        return baseLabel;
      },
      header: ({ column }) => (
        <DataGridColumnHeader column={column} title="Role" />
      ),
      cell: ({ row }) => {
        const account = row.original;

        const isAdmin =
          Boolean(account.is_tenant_admin) || account.role === "admin";

        if (Object.hasOwn(memberHolds, account.membership_id ?? "")) {
          return <Badge variant="outline">{NOT_CONFIRMED}</Badge>;
        }

        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <span>{staffRoleLabel(account)}</span>
            {isAdmin && account.staff_role ? (
              <Badge variant="outline">
                {staffSubroleLabel(account.staff_role)}
              </Badge>
            ) : null}
          </div>
        );
      },
      meta: { headerTitle: "Role" },
    },
  ];

  if (!canManage) {
    return base;
  }

  return [
    ...base,
    {
      id: "actions",
      enableSorting: false,
      header: () => <span className="sr-only">Actions</span>,
      cell: ({ row }) => {
        const account = row.original;
        const self = isOwnRow(account);
        const isStaff = account.role === "staff" || account.role === "admin";

        const isAdmin =
          Boolean(account.is_tenant_admin) || account.role === "admin";

        const canGiveUpAdmin = isStaff && isCurrentRow(account) && isAdmin;
        const canGiveUpCare = canGiveUpMemberCare(account, self);
        const name = staffName(account);

        return (
          <div className="flex flex-wrap justify-end gap-2">
            {isStaff && !self ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Change role for ${name}`}
                disabled={membersHeld}
                onClick={() => onChangeRole(memberRowKey(account))}
              >
                Change role
              </Button>
            ) : null}
            {canGiveUpAdmin ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={membersHeld}
                onClick={() => onChangeRole(memberRowKey(account))}
              >
                Give up admin
              </Button>
            ) : null}
            {canGiveUpCare ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={membersHeld}
                onClick={onGiveUpCare}
              >
                Give up Member Care
              </Button>
            ) : null}
            {self && !canGiveUpAdmin && !canGiveUpCare ? (
              <OwnMembershipNotice />
            ) : null}
            {self ? null : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Revoke ${name}`}
                disabled={membersHeld}
                onClick={() => onRevoke(memberRowKey(account))}
              >
                Revoke
              </Button>
            )}
          </div>
        );
      },
      meta: { headerTitle: "Actions" },
    },
  ];
}

function InviteMemberDialog({
  open,
  onOpenChange,
  onInvited,
  held,
  readFailed,
  readLabel,
  onReadAgain,
  onUnknown,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInvited: () => void;
} & AfterUnknownWrite) {
  const emailId = useId();
  const roleId = useId();
  const subroleId = useId();
  const subroleHintId = useId();
  const adminId = useId();
  const reasonId = useId();

  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"staff" | "missionary">("staff");
  const [assignmentId, setAssignmentId] = useState<string | null>(null);

  const { mutateAsync: inviteWorker, reset: detachPendingInvite } =
    useInviteWorker(assignmentId ?? "");

  const [staffRole, setStaffRole] = useState<StaffSubroleValue>("development");
  const [isTenantAdmin, setIsTenantAdmin] = useState(false);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedInviteBanner | null>(null);
  const pathname = useRoutePathname();
  const initialPathnameRef = useRef(pathname);
  const requestIdRef = useRef(0);
  const issuance = useRef<{ draft: string; key: string } | null>(null);
  const handoffInput = useRef<HTMLInputElement>(null);
  const [copyStatus, setCopyStatus] = useState("");

  const clearWorker = useCallback(() => {
    detachPendingInvite();
    setAssignmentId(null);
  }, [detachPendingInvite]);

  const resetForm = useCallback(() => {
    requestIdRef.current += 1;
    issuance.current = null;
    setCopyStatus("");
    setEmail("");
    setRole("staff");
    clearWorker();
    setStaffRole("development");
    setIsTenantAdmin(false);
    setReason("");
    setSubmitting(false);
    setError(null);
    setCreated(null);
  }, [clearWorker]);

  useEffect(() => {
    if (!open) {
      requestIdRef.current += 1;
    }
  }, [open]);

  useEffect(() => {
    if (initialPathnameRef.current !== pathname) {
      initialPathnameRef.current = pathname;
      resetForm();
      onOpenChange(false);
    }
  }, [onOpenChange, pathname, resetForm]);

  useEffect(
    () => () => {
      requestIdRef.current += 1;
      setCreated(null);
    },
    [],
  );

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      resetForm();
    }

    onOpenChange(next);
  };

  const inviteStaff = async (): Promise<CreatedInviteBanner> => {
    const proposal = {
      email: email.trim(),
      role: "staff",
      staffRole,
      isTenantAdmin,
      reason: reason.trim(),
    };

    const draft = JSON.stringify(proposal);

    if (issuance.current?.draft !== draft) {
      issuance.current = { draft, key: crypto.randomUUID() };
    }

    const body = JSON.stringify({
      ...proposal,
      issuanceKey: issuance.current.key,
    });

    const answer = await writeRoute(
      () =>
        ownApiFetch("/api/admin/members/invitations", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body,
        }),
      readableCreatedMembershipInvitationSchema,
      { refused: "Could not create invitation.", unknown: ANSWER_UNREAD },
      routeErrorText,
    );

    return {
      email: proposal.email,
      role: answer.invitation.role,
      staffRole: answer.invitation.staff_role,
      isTenantAdmin: answer.invitation.is_tenant_admin,
      delivery: answer.delivery,
      reason: "reason" in answer ? answer.reason : undefined,
      handoffUrl: answer.delivery === "handoff" ? answer.handoffUrl : undefined,
      expiresAt: answer.invitation.expires_at,
    };
  };

  const inviteMissionary = async (): Promise<CreatedInviteBanner> => {
    if (assignmentId === null) {
      throw new Error("Choose the worker this invitation is for.");
    }

    const answer = await inviteWorker({
      email: email.trim(),
      reason: reason.trim(),
    });

    return {
      email: answer.invitation.email,
      role: "missionary",
      staffRole: null,
      isTenantAdmin: false,
      delivery: answer.delivery,
      reason: answer.reason,
      expiresAt: answer.invitation.expiresAt,
    };
  };

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const requestId = ++requestIdRef.current;
    setError(null);
    setSubmitting(true);

    try {
      const invited = await (role === "staff"
        ? inviteStaff()
        : inviteMissionary());

      if (requestIdRef.current !== requestId) {
        return;
      }

      setCreated(invited);
      onInvited();
    } catch (error_) {
      const failure = writeFailure(error_, "Could not create invitation.");

      if (isUnknownOutcome(failure)) {
        onUnknown(new UnknownOutcomeError(ANSWER_UNREAD, { cause: failure }));
      } else if (requestIdRef.current === requestId) {
        if (
          failure instanceof WorkerRequestError &&
          failure.code === "HAS_LOGIN"
        ) {
          clearWorker();
        }

        setError(
          failure instanceof RefusedWrite && failure.status === 409
            ? `${failure.message} ${INVITATION_CONFLICT_GUIDANCE}`
            : failure.message,
        );
      }
    } finally {
      if (requestIdRef.current === requestId) {
        setSubmitting(false);
      }
    }
  };

  const title = inviteDialogTitle(created);
  const description = inviteDialogDescription(created);

  const handoffUrl =
    created?.delivery === "handoff" && created.handoffUrl
      ? created.handoffUrl
      : null;

  const copyHandoffLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopyStatus("Invitation link copied.");
    } catch {
      handoffInput.current?.select();
      setCopyStatus("Select and copy the invitation link.");
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <p
          role="status"
          className={
            created?.delivery === "mailed" || created?.delivery === "queued"
              ? "text-sm"
              : "sr-only"
          }
        >
          {inviteStatusMessage(created, copyStatus)}
        </p>
        {created ? (
          <div className="flex flex-col gap-4">
            {handoffUrl === null ? null : (
              <div
                className="flex flex-col gap-2"
                data-sentry-block
                data-sentry-mask
              >
                <Label htmlFor={emailId}>Private invitation link</Label>
                <Input
                  ref={handoffInput}
                  id={emailId}
                  readOnly
                  value={handoffUrl}
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => runDetached(copyHandoffLink(handoffUrl))}
                >
                  Copy invitation link
                </Button>
              </div>
            )}
            {created.delivery === "not-mailed" ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>
                  {notMailedSentence(created.reason)}
                </AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <Button type="button" onClick={() => handleOpenChange(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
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

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={emailId}>Email address</Label>
              <Input
                id={emailId}
                type="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="person@organization.org"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={roleId}>Membership class</Label>
              <Select
                items={[
                  { value: "staff", label: "Staff" },
                  { value: "missionary", label: "Missionary" },
                ]}
                value={role}
                onValueChange={(value) => {
                  if (value === "staff" || value === "missionary") {
                    setRole(value);
                    clearWorker();

                    if (value === "missionary") {
                      setIsTenantAdmin(false);
                    }
                  }
                }}
              >
                <SelectTrigger id={roleId} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="staff">Staff</SelectItem>
                  <SelectItem value="missionary">Missionary</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {role === "staff" ? (
              <>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={subroleId}>Staff sub-role</Label>
                  <Select
                    items={STAFF_SUBROLE_OPTIONS}
                    value={staffRole}
                    onValueChange={(value) => {
                      if (isStaffSubrole(value)) {
                        setStaffRole(value);
                      }
                    }}
                  >
                    <SelectTrigger
                      id={subroleId}
                      aria-describedby={
                        staffRole === "member_care" ? subroleHintId : undefined
                      }
                      className="w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {STAFF_SUBROLE_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <MemberCareRoleHint
                    id={subroleHintId}
                    staffRole={staffRole}
                  />
                </div>

                <div className="flex items-center gap-2">
                  <Checkbox
                    id={adminId}
                    checked={isTenantAdmin}
                    onCheckedChange={(checked) => setIsTenantAdmin(checked)}
                  />
                  <Label htmlFor={adminId}>Organization administrator</Label>
                </div>
              </>
            ) : (
              <InviteMissionaryFields
                assignmentId={assignmentId}
                onAssignmentIdChange={setAssignmentId}
                disabled={submitting}
              />
            )}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={reasonId}>Reason</Label>
              <Input
                id={reasonId}
                required
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Why invite this person?"
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleOpenChange(false)}
              >
                Cancel
              </Button>
              {role === "staff" ? (
                <Button type="submit" disabled={submitting || Boolean(held)}>
                  {submitting ? "Creating…" : "Create invitation"}
                </Button>
              ) : (
                <InviteMissionarySubmit disabled={submitting || Boolean(held)}>
                  {submitting ? "Creating…" : "Create invitation"}
                </InviteMissionarySubmit>
              )}
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ChangeRoleDialog({
  target,
  isSelf,
  onClose,
  onChanged,
  held,
  readFailed,
  readLabel,
  onReadAgain,
  onUnknown,
}: {
  target: StaffAccount | null;
  isSelf: boolean;
  onClose: () => void;
  onChanged: () => void;
} & AfterUnknownWrite) {
  const subroleId = useId();
  const subroleHintId = useId();
  const adminId = useId();
  const reasonId = useId();

  const initialSubrole: StaffSubroleValue = isStaffSubrole(target?.staff_role)
    ? target.staff_role
    : "development";

  const initialAdmin = Boolean(
    target && (target.is_tenant_admin || target.role === "admin"),
  );

  const [staffRole, setStaffRole] = useState<StaffSubroleValue>(initialSubrole);

  const [isTenantAdmin, setIsTenantAdmin] = useState(
    isSelf ? false : initialAdmin,
  );

  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [staleConflict, setStaleConflict] = useState(false);
  const [lastTargetKey, setLastTargetKey] = useState<string | null>(null);

  const currentKey = target
    ? `${memberRowKey(target)}@${target.updated_at ?? ""}`
    : null;

  if (currentKey !== lastTargetKey) {
    setLastTargetKey(currentKey);
    setStaffRole(initialSubrole);
    setIsTenantAdmin(isSelf ? false : initialAdmin);
    setReason("");
    setError(null);
    setStaleConflict(false);
  }

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!target?.membership_id || !target.updated_at) {
      setError("Reload the member list before changing this role.");

      return;
    }

    setError(null);
    setStaleConflict(false);
    setSubmitting(true);

    try {
      await writeRoute(
        () =>
          ownApiFetch("/api/admin/members/role", {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              membershipId: target.membership_id,
              role: "staff",
              staffRole: isSelf ? initialSubrole : staffRole,
              isTenantAdmin: isSelf ? false : isTenantAdmin,
              reason,
              expectedUpdatedAt: target.updated_at,
            }),
          }),
        memberRoleChangeReceiptSchema(target.membership_id),
        { refused: "Could not update member role." },
        routeErrorText,
      );
      onChanged();
      onClose();
      toast.success(
        isSelf
          ? "You gave up your administrator role."
          : `${staffName(target)}’s role was saved.`,
      );
    } catch (error_) {
      const failure = writeFailure(error_, "Could not update member role.");

      if (isUnknownOutcome(failure)) {
        onUnknown(failure, target.membership_id);

        return;
      }

      if (
        failure instanceof RefusedWrite &&
        failure.status === 409 &&
        readRouteRefusal(failure.payload).code === "CONCURRENT_MODIFICATION"
      ) {
        setStaleConflict(true);
      }

      setError(failure.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent scrollable>
        <DialogHeader>
          <div className="pr-9 text-start wrap-anywhere">
            <DialogTitle>
              {isSelf
                ? "Give up administrator role"
                : `Change role for ${target ? staffName(target) : ""}`}
            </DialogTitle>
          </div>
          <DialogDescription>
            {isSelf
              ? "You’ll lose administrator access for this membership and keep your staff sub-role. Another administrator must remain active. If you have no other administrator role here, pending member invitations you issued will be revoked."
              : "Change the staff sub-role or administrator access for this membership."}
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
                {staleConflict ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      onChanged();
                      onClose();
                    }}
                  >
                    Reload members
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}

          {isSelf ? null : (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={subroleId}>Staff sub-role</Label>
                <Select
                  items={STAFF_SUBROLE_OPTIONS}
                  value={staffRole}
                  onValueChange={(value) => {
                    if (isStaffSubrole(value)) {
                      setStaffRole(value);
                    }
                  }}
                >
                  <SelectTrigger
                    id={subroleId}
                    aria-describedby={
                      staffRole === "member_care" ? subroleHintId : undefined
                    }
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STAFF_SUBROLE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <MemberCareRoleHint id={subroleHintId} staffRole={staffRole} />
              </div>

              <div className="flex items-center gap-2">
                <Checkbox
                  id={adminId}
                  checked={isTenantAdmin}
                  onCheckedChange={(checked) => setIsTenantAdmin(checked)}
                />
                <Label htmlFor={adminId}>Organization administrator</Label>
              </div>
            </>
          )}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId}>Reason</Label>
            <Input
              id={reasonId}
              required
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={
                isSelf ? "Why give up this role?" : "Why change this role?"
              }
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant={isSelf ? "destructive" : "default"}
              disabled={submitting || Boolean(held)}
            >
              {roleSubmitLabel(submitting, isSelf)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RevokeMembershipDialog({
  target,
  onClose,
  onRevoked,
  held,
  readFailed,
  readLabel,
  onReadAgain,
  onUnknown,
}: {
  target: StaffAccount | null;
  onClose: () => void;
  onRevoked: () => void;
} & AfterUnknownWrite) {
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastKey, setLastKey] = useState<string | null>(null);

  const currentKey = target ? memberRowKey(target) : null;

  if (currentKey !== lastKey) {
    setLastKey(currentKey);
    setReason("");
    setError(null);
  }

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!target?.membership_id) {
      return;
    }

    setError(null);
    setSubmitting(true);

    try {
      await writeRoute(
        () =>
          ownApiFetch("/api/admin/members/revoke", {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              membershipId: target.membership_id,
              reason,
            }),
          }),
        membershipRevokeReceiptSchema(target.membership_id),
        { refused: "Could not revoke membership." },
        routeErrorText,
      );
      onRevoked();
      onClose();
      toast.success(`${staffName(target)}’s membership was revoked.`);
    } catch (error_) {
      const failure = writeFailure(error_, "Could not revoke membership.");

      if (isUnknownOutcome(failure)) {
        onUnknown(failure, target.membership_id);
      } else {
        setError(failure.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent scrollable>
        <DialogHeader>
          <div className="pr-9 text-start wrap-anywhere">
            <DialogTitle>
              Revoke {target ? staffName(target) : "membership"}
            </DialogTitle>
          </div>
          <DialogDescription>
            This immediately ends access for this membership in this
            organization.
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
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId}>Reason</Label>
            <Input
              id={reasonId}
              required
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Why revoke access?"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={submitting || Boolean(held)}
            >
              {submitting ? "Revoking…" : "Revoke membership"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RevokeInvitationDialog({
  target,
  onClose,
  onRevoked,
  held,
  readFailed,
  readLabel,
  onReadAgain,
  onUnknown,
}: {
  target: PendingInvitation | null;
  onClose: () => void;
  onRevoked: () => void;
} & AfterUnknownWrite) {
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastId, setLastId] = useState<string | null>(null);

  const currentId = target?.id ?? null;

  if (currentId !== lastId) {
    setLastId(currentId);
    setReason("");
    setError(null);
  }

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!target) {
      return;
    }

    setError(null);
    setSubmitting(true);

    try {
      await writeRoute(
        () =>
          ownApiFetch(`/api/admin/members/invitations/${target.id}/revoke`, {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({ reason }),
          }),
        invitationRevokeReceiptSchema(target.id),
        { refused: "Could not revoke invitation." },
        routeErrorText,
      );
      onRevoked();
      onClose();
      toast.success(`The invitation for ${target.email} was revoked.`);
    } catch (error_) {
      const failure = writeFailure(error_, "Could not revoke invitation.");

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
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>Revoke invitation</DialogTitle>
          <DialogDescription>
            Withdraw the pending invitation for{" "}
            <span className="wrap-anywhere">{target?.email}</span>. The
            invitation link will stop working immediately.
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
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId}>Reason</Label>
            <Input
              id={reasonId}
              required
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Why cancel this invite?"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={submitting || Boolean(held)}
            >
              {submitting ? "Revoking…" : "Revoke invitation"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MembersDirectory({
  canManage,
  currentMembershipId,
  currentUserId,
}: {
  canManage: boolean;
  currentMembershipId: string | null;
  currentUserId: string | null;
}) {
  const queryClient = useQueryClient();

  const people = useQuery({
    ...useListLoadOptions(MEMBERS_QUERY_KEY, 0),
    queryKey: MEMBERS_QUERY_KEY,
    queryFn: ({ signal }) => loadStaffAccounts(signal),
    staleTime: 60_000,
  });

  const peopleKept = readKeptLoad(people);

  const invitations = useQuery({
    ...useListLoadOptions(INVITATIONS_QUERY_KEY, 0),
    queryKey: INVITATIONS_QUERY_KEY,
    enabled: canManage,
    queryFn: ({ signal }) => loadPendingInvitations(signal),
    refetchInterval: (query) =>
      query.state.data?.some(
        (item) =>
          isPendingInvitationLive(item) && item.mail_delivery === "waiting",
      )
        ? 10_000
        : false,
    staleTime: 30_000,
  });

  const invitationsKept = readKeptLoad(invitations);

  const [careStep, setCareStep] = useState<MemberCareStep | null>(null);
  const documentPrefix = useDocumentScope()?.addressPrefix;

  const isOwnRow = useCallback(
    (account: StaffAccount): boolean =>
      Boolean(
        (currentMembershipId &&
          account.membership_id === currentMembershipId) ||
        (currentUserId &&
          (account.user_id === currentUserId || account.id === currentUserId)),
      ),
    [currentMembershipId, currentUserId],
  );

  const isCurrentRow = useCallback(
    (account: StaffAccount): boolean =>
      currentMembershipId
        ? account.membership_id === currentMembershipId
        : isOwnRow(account),
    [currentMembershipId, isOwnRow],
  );

  const isOwnStaffRow = (account: StaffAccount) =>
    isOwnRow(account) && isStaffRow(account);

  const ownStaffRows = (peopleKept.data ?? []).filter(isOwnStaffRow);
  const currentStaffRole = ownStaffRows.find(isCurrentRow)?.staff_role;

  const administratorRole = isStaffSubrole(currentStaffRole)
    ? currentStaffRole
    : "development";

  const openOwnAddress = (ownStaffRoles: number): boolean => {
    if (documentPrefix === undefined) {
      return false;
    }

    const prefix = ownRolePrefix(
      documentPrefix,
      administratorRole,
      ownStaffRoles,
    );

    if (prefix === documentPrefix) {
      return false;
    }

    loadDocument(withAppBasePath(`${prefix}/settings/teams`));

    return true;
  };

  const peopleReread = useRereadAfterUnknown(
    MEMBERS_QUERY_KEY,
    people,
    (things, accounts) => {
      if (!things.includes(OWN_MEMBER_CARE) || !accounts) {
        return;
      }

      const own = accounts.filter(isOwnStaffRow);
      const done = own.some(opensMemberCare) === (careStep === "give");

      if (openOwnAddress(own.length) || done) {
        setCareStep(null);
      }
    },
  );

  const invitationsReread = useRereadAfterUnknown(
    INVITATIONS_QUERY_KEY,
    invitations,
  );

  const afterMembersWrite: AfterUnknownWrite = {
    held: peopleReread.write,
    readFailed: peopleReread.readFailed,
    readLabel: "Reload members",
    onReadAgain: peopleReread.readAgain,
    onUnknown: peopleReread.afterWriteError,
  };

  const afterInvitationsWrite: AfterUnknownWrite = {
    held: invitationsReread.write,
    readFailed: invitationsReread.readFailed,
    readLabel: "Reload invitations",
    onReadAgain: invitationsReread.readAgain,
    onUnknown: invitationsReread.afterWriteError,
  };

  const memberHolds = peopleReread.holds;
  const membersHeld = peopleReread.unavailable;

  const [search, setSearch] = useState("");

  const [sorting, setSorting] = useState<SortingState>([
    { id: "name", desc: false },
  ]);

  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 10,
  });

  const [inviteOpen, setInviteOpen] = useState(false);
  const [roleTargetKey, setRoleTargetKey] = useState<string | null>(null);
  const [revokeTargetKey, setRevokeTargetKey] = useState<string | null>(null);

  const [revokeInviteTargetId, setRevokeInviteTargetId] = useState<
    string | null
  >(null);

  const roleTarget =
    (people.data ?? []).find(
      (account) => memberRowKey(account) === roleTargetKey,
    ) ?? null;

  const revokeTarget =
    (people.data ?? []).find(
      (account) => memberRowKey(account) === revokeTargetKey,
    ) ?? null;

  const pendingInvitations = (invitations.data ?? []).filter(
    isPendingInvitationLive,
  );

  const revokedInvitations = (invitations.data ?? []).filter(
    (invitation) => invitation.status === "revoked",
  );

  const revokeInviteTarget =
    pendingInvitations.find(
      (invitation) => invitation.id === revokeInviteTargetId,
    ) ?? null;

  const memberDialogOpen =
    roleTarget !== null || revokeTarget !== null || careStep !== null;

  const invitationDialogOpen = inviteOpen || revokeInviteTarget !== null;

  const headingId = useId();
  const invitationsHeadingId = useId();
  const revokedInvitationsHeadingId = useId();

  const refreshAll = async () => {
    await queryClient.invalidateQueries({ queryKey: MEMBERS_QUERY_KEY });

    if (canManage) {
      await queryClient.invalidateQueries({ queryKey: INVITATIONS_QUERY_KEY });
    }
  };

  const memberCareChanged = (enabled: boolean) => {
    const others = ownStaffRows.filter((account) => !opensMemberCare(account));

    if (!openOwnAddress(others.length + (enabled ? 1 : 0))) {
      runDetached(refreshAll());
    }
  };

  const columns = useMemo(
    () =>
      memberColumns({
        canManage,
        isOwnRow,
        isCurrentRow,
        memberHolds,
        membersHeld,
        onChangeRole: setRoleTargetKey,
        onRevoke: setRevokeTargetKey,
        onGiveUpCare: () => setCareStep("give-up"),
      }),
    [canManage, isCurrentRow, isOwnRow, memberHolds, membersHeld],
  );

  const term = foldForSearch(search);

  const rows = (peopleKept.data ?? []).filter((account) =>
    foldForSearch(
      `${staffName(account)} ${account.email ?? ""} ${staffRoleLabel(account)} ${account.staff_role ? staffSubroleLabel(account.staff_role) : ""}`,
    ).includes(term),
  );

  const table = useTable({
    features: dataGridFeatures,
    data: rows,
    columns,
    getRowId: memberRowKey,
    state: { sorting, pagination },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
  });

  const noPendingInvitations =
    invitationsKept.data !== undefined &&
    !invitationsReread.unavailable &&
    pendingInvitations.length === 0;

  let pendingInvitationsContent: ReactNode;

  if (invitationsKept.loadError) {
    pendingInvitationsContent = (
      <Alert variant="destructive">
        <AlertTitle>Could not load invitations</AlertTitle>
        <AlertDescription>
          <Button
            variant="outline"
            size="sm"
            onClick={invitationsReread.readAgain}
          >
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  } else if (pendingInvitations.length === 0) {
    pendingInvitationsContent = (
      <p role="status" className="text-sm text-muted-foreground">
        {noPendingInvitations
          ? "No pending invitations."
          : "Checking invitations…"}
      </p>
    );
  } else {
    pendingInvitationsContent = (
      <ul className="flex flex-col gap-2">
        {pendingInvitations.map((invitation) => (
          <li key={invitation.id} className="wrap-anywhere">
            <Item variant="outline" render={<div />}>
              <ItemContent className="min-w-0 basis-48">
                <ItemTitle className="max-w-full">{invitation.email}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {invitationRoleLabel(invitation)}
                  {` · Expires ${formatExpiry(invitation.expires_at)}`}
                </ItemDescription>
                {invitation.delivery_mode === "member_handoff" && (
                  <ItemDescription className="line-clamp-none">
                    Private link for existing accounts only.{" "}
                    {HANDOFF_NEW_ACCOUNT}
                  </ItemDescription>
                )}
                {invitation.mail_delivery && (
                  <ItemDescription className="line-clamp-none">
                    {mailDeliveryText[invitation.mail_delivery]}
                  </ItemDescription>
                )}
              </ItemContent>
              <ItemActions>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Revoke invitation for ${invitation.email}`}
                  disabled={invitationsReread.unavailable}
                  onClick={() => setRevokeInviteTargetId(invitation.id)}
                >
                  Revoke invitation
                </Button>
              </ItemActions>
            </Item>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <PageShell
      title="Members"
      description="Staff and missionaries in this organization, their roles and invitations."
      density="compact"
      actions={
        canManage ? (
          <Button type="button" onClick={() => setInviteOpen(true)}>
            <UserPlus aria-hidden="true" className="size-4" />
            Invite member
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-6">
        <section aria-labelledby={headingId} className="flex flex-col gap-3">
          <h2 id={headingId} className="text-lg font-semibold">
            Active memberships
          </h2>
          <p className="text-sm text-muted-foreground">
            Each person appears once per active staff or missionary membership.
            {canManage
              ? null
              : " Only administrators can invite members or change roles."}
          </p>
          {memberDialogOpen ? null : (
            <UnconfirmedWriteAlert
              title="Member change not confirmed"
              write={peopleReread.write}
              readFailed={peopleReread.readFailed}
              readLabel={afterMembersWrite.readLabel}
              onReadAgain={people.isError ? undefined : peopleReread.readAgain}
            />
          )}
          {peopleKept.loadError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not load members</AlertTitle>
              <AlertDescription>
                <p>
                  The member directory is unavailable. Try again in a moment.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={people.isFetching}
                  onClick={peopleReread.readAgain}
                >
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          ) : (
            <>
              {peopleKept.refreshError ? (
                <DataGridRefreshNotice
                  className="px-0"
                  error={{
                    title: "Members list may be out of date",
                    message:
                      "The member directory couldn’t be refreshed. Showing the last known list.",
                    onRetry: peopleReread.readAgain,
                  }}
                />
              ) : null}
              <DataGridPanel
                table={table}
                view="auto"
                label="Active memberships"
                labelledBy={headingId}
                recordCount={rows.length}
                isLoading={people.isPending}
                pagination={rows.length > 10}
                toolbar={
                  <>
                    <DataGridSearch
                      label="Search members"
                      placeholder="Search members…"
                      value={search}
                      onValueChange={(value) => {
                        setSearch(value);
                        setPagination((previous) => ({
                          ...previous,
                          pageIndex: 0,
                        }));
                      }}
                    />
                    <DataGridSortSelect
                      whenCards
                      label="Sort members"
                      sorting={sorting}
                      onSortingChange={setSorting}
                      fallback="name:asc"
                      options={{
                        "name:asc": "Name: A–Z",
                        "name:desc": "Name: Z–A",
                        "role:asc": "Role: A–Z",
                        "role:desc": "Role: Z–A",
                      }}
                    />
                  </>
                }
                renderMobileRow={({ original }) => {
                  const self = isOwnRow(original);

                  const isStaff =
                    original.role === "staff" || original.role === "admin";

                  const isAdmin =
                    Boolean(original.is_tenant_admin) ||
                    original.role === "admin";

                  const canGiveUpAdmin =
                    isStaff && isCurrentRow(original) && isAdmin;

                  const canGiveUpCare = canGiveUpMemberCare(original, self);

                  return (
                    <Item variant="outline" render={<div />}>
                      <ItemContent className="min-w-0 basis-48">
                        <ItemTitle className="max-w-full">
                          <MemberName account={original} self={self} />
                        </ItemTitle>
                        <ItemDescription className="line-clamp-none text-wrap">
                          <span className="wrap-anywhere">
                            {original.email || "No email on file"}
                          </span>
                        </ItemDescription>
                        <ItemDescription>
                          {Object.hasOwn(
                            memberHolds,
                            original.membership_id ?? "",
                          )
                            ? NOT_CONFIRMED
                            : `${staffRoleLabel(original)}${
                                isAdmin && original.staff_role
                                  ? ` · ${staffSubroleLabel(original.staff_role)}`
                                  : ""
                              }`}
                        </ItemDescription>
                      </ItemContent>
                      {canManage ? (
                        <ItemActions className="max-w-full flex-wrap">
                          {isStaff && !self ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={membersHeld}
                              onClick={() =>
                                setRoleTargetKey(memberRowKey(original))
                              }
                            >
                              Change role
                            </Button>
                          ) : null}
                          {canGiveUpAdmin ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={membersHeld}
                              onClick={() =>
                                setRoleTargetKey(memberRowKey(original))
                              }
                            >
                              Give up admin
                            </Button>
                          ) : null}
                          {canGiveUpCare ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={membersHeld}
                              onClick={() => setCareStep("give-up")}
                            >
                              Give up Member Care
                            </Button>
                          ) : null}
                          {self && !canGiveUpAdmin && !canGiveUpCare ? (
                            <OwnMembershipNotice />
                          ) : null}
                          {self ? null : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={membersHeld}
                              onClick={() =>
                                setRevokeTargetKey(memberRowKey(original))
                              }
                            >
                              Revoke
                            </Button>
                          )}
                        </ItemActions>
                      ) : null}
                    </Item>
                  );
                }}
                empty={
                  <Empty>
                    <EmptyHeader>
                      <EmptyTitle>
                        {search ? "No matching members" : "No members found"}
                      </EmptyTitle>
                      <EmptyDescription>
                        {search
                          ? "Try a different name, email or role."
                          : "Members appear here once people hold a staff or missionary membership."}
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                }
              />
            </>
          )}
        </section>

        {canManage ? <SecurityClearanceSection /> : null}

        {canManage ? (
          <MemberCareAccessSection
            accounts={peopleKept.data}
            failed={peopleKept.loadError !== null}
            held={membersHeld}
            isOwnRow={isOwnRow}
            onGive={() => setCareStep("give")}
          />
        ) : null}

        {canManage ? (
          <section
            aria-labelledby={invitationsHeadingId}
            className="flex flex-col gap-3"
          >
            <h2
              id={invitationsHeadingId}
              className={
                noPendingInvitations ? "sr-only" : "text-lg font-semibold"
              }
            >
              Pending invitations
            </h2>
            {invitationDialogOpen ? null : (
              <UnconfirmedWriteAlert
                title="Invitation not confirmed"
                write={invitationsReread.write}
                readFailed={invitationsReread.readFailed}
                readLabel={afterInvitationsWrite.readLabel}
                onReadAgain={
                  invitations.isError ? undefined : invitationsReread.readAgain
                }
              />
            )}
            {invitationsKept.refreshError && !invitationsKept.loadError ? (
              <DataGridRefreshNotice
                className="px-0"
                error={{
                  title: "Invitations may be out of date",
                  message:
                    "The invitations list couldn’t be refreshed. Showing the last known list.",
                  onRetry: invitationsReread.readAgain,
                }}
              />
            ) : null}
            {pendingInvitationsContent}
          </section>
        ) : null}

        {canManage &&
        !invitationsKept.loadError &&
        revokedInvitations.length > 0 ? (
          <section
            aria-labelledby={revokedInvitationsHeadingId}
            className="flex flex-col gap-3"
          >
            <h2
              id={revokedInvitationsHeadingId}
              className="text-lg font-semibold"
            >
              Revoked invitations
            </h2>
            <ul className="flex flex-col gap-2">
              {revokedInvitations.map((invitation) => {
                const revocationReason = invitation.revocation_reason?.trim();

                return (
                  <li key={invitation.id} className="wrap-anywhere">
                    <Item variant="outline" render={<div />}>
                      <ItemContent className="min-w-0 basis-48">
                        <ItemTitle className="max-w-full">
                          <span className="flex min-w-0 flex-wrap items-center gap-2">
                            <span>{invitation.email}</span>
                            <Badge variant="secondary">Revoked</Badge>
                          </span>
                        </ItemTitle>
                        <ItemDescription className="line-clamp-none">
                          {invitationRoleLabel(invitation)}
                          {invitation.revoked_at
                            ? ` · Revoked ${formatExpiry(invitation.revoked_at)}`
                            : null}
                        </ItemDescription>
                        {revocationReason ? (
                          <ItemDescription className="line-clamp-none">
                            {revocationReason}
                          </ItemDescription>
                        ) : null}
                      </ItemContent>
                    </Item>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {canManage ? null : (
          <Alert role="note">
            <AlertTitle>Read-only directory</AlertTitle>
            <AlertDescription>
              <p>
                Ask an organization administrator to invite members, change
                roles, or revoke access.
              </p>
            </AlertDescription>
          </Alert>
        )}
      </div>

      {canManage ? (
        <>
          <InviteMemberDialog
            open={inviteOpen}
            onOpenChange={setInviteOpen}
            onInvited={() => runDetached(refreshAll())}
            {...afterInvitationsWrite}
          />
          <ChangeRoleDialog
            target={roleTarget}
            isSelf={roleTarget ? isOwnRow(roleTarget) : false}
            onClose={() => setRoleTargetKey(null)}
            onChanged={() => runDetached(refreshAll())}
            {...afterMembersWrite}
          />
          <RevokeMembershipDialog
            target={revokeTarget}
            onClose={() => setRevokeTargetKey(null)}
            onRevoked={() => runDetached(refreshAll())}
            {...afterMembersWrite}
          />
          {careStep === null ? null : (
            <MemberCareAccessDialog
              step={careStep}
              administratorRole={administratorRole}
              onClose={() => setCareStep(null)}
              onChanged={memberCareChanged}
              {...afterMembersWrite}
              onUnknown={(error) =>
                peopleReread.afterWriteError(error, OWN_MEMBER_CARE)
              }
            />
          )}
          <RevokeInvitationDialog
            target={revokeInviteTarget}
            onClose={() => setRevokeInviteTargetId(null)}
            onRevoked={() => runDetached(refreshAll())}
            {...afterInvitationsWrite}
          />
        </>
      ) : null}
    </PageShell>
  );
}

export default function TeamsPage() {
  const mc = useMC();
  const canManage = mc.canManageMembers ?? mc.role === "admin";
  const currentMembershipId = mc.currentMembershipId ?? null;
  const currentUserId = mc.user?.id ?? null;

  return (
    <MembersDirectory
      key={JSON.stringify([currentUserId, currentMembershipId])}
      canManage={canManage}
      currentMembershipId={currentMembershipId}
      currentUserId={currentUserId}
    />
  );
}
