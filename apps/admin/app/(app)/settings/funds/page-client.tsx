"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  FUND_CODE_PATTERN,
  FUND_CODE_RULE,
  ORGANIZATION_FUND_SHORTCUT_LIMIT,
} from "@asym/database/types";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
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
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, TriangleAlert } from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";
import type { ReactNode, RefObject, SubmitEvent } from "react";
import { toast } from "sonner";

import { runDetached } from "../../_lib/route-guards";
import { ENTRIES_QUERY_KEY } from "../../accounting/accounting-api";
import { inDollars } from "../../accounting/amounts";
import { loadLoans, loanAnchor } from "../../accounting/transfers-api";

import {
  DeductibilityDefaultsSection,
  FundDeductibilityDialog,
  fundReceiveText,
} from "./fund-deductibility";
import {
  FundsRequestError,
  ORGANIZATION_FUNDS_LIST_QUERY_KEY,
  ORGANIZATION_FUNDS_QUERY_PREFIX,
  closeOrganizationFund,
  createOrganizationFund,
  errorText,
  fundLabel,
  isNoAccessError,
  loadOrganizationFunds,
  setOrganizationFundCode,
  setOrganizationFundShortcuts,
  setOrganizationFundVisibility,
  updateOrganizationFund,
} from "./funds-api";
import type {
  FundKind,
  FundRestrictionClass,
  FundVisibility,
  OrganizationFund,
} from "./funds-api";

import { RESTRICTION_CLASS_LABELS } from "@/features/mission-control/components/organization-fund-shortcuts";

const TITLE = "Funds";

const DESCRIPTION =
  "Every fund a gift can name, what donors see about your organization’s own funds, and the shortcuts staff use.";

const KIND_LABELS: Record<FundKind, string> = {
  organization: "Organization fund",
  missionary: "Missionary fund",
  project: "Project fund",
  campaign: "Campaign",
  other: "Other fund",
};

const VISIBILITY_LABELS: Record<FundVisibility, string> = {
  listed: "Listed publicly",
  direct_link_only: "Direct link only",
  hidden: "Hidden",
};

const VISIBILITY_HINTS: Record<FundVisibility, string> = {
  listed:
    "Can appear on your website’s home page. It checks only the first 12 listed funds by name and shows the ones that can take gifts now. Donors can also give with a direct link.",
  direct_link_only: "Not listed; donors can give with a direct link.",
  hidden: "Donors can’t start new gifts, even with a direct link.",
};

const VISIBILITY_ORDER: FundVisibility[] = [
  "listed",
  "direct_link_only",
  "hidden",
];

const CLASS_ORDER: FundRestrictionClass[] = [
  "unrestricted",
  "purpose_restricted",
];

const RESTRICTION_CLASS_HINTS: Record<FundRestrictionClass, string> = {
  unrestricted:
    "For general use. Financial activity locks the restriction. You can still rename the fund.",
  purpose_restricted:
    "For a specific purpose. Financial activity locks the restriction and the fund name.",
};

const REASON_TEXT = "Give a reason of at least 3 characters.";

const WEB_STUDIO_WARNING =
  "Published pages stay public, but visitors can no longer give to this fund from them. Web Studio can’t publish a page or menu that still links to a closed or hidden fund, or to that fund’s page.";

interface VisibilityUpdatePayload {
  publicVisibility: FundVisibility;
  reason?: string;
}

type Settle = () => Promise<void>;

function trimmedLength(value: string) {
  const trimmed = value.trim();
  let count = 0;

  for (let index = 0; index < trimmed.length; index += 1) {
    const codePoint = trimmed.codePointAt(index);
    count += 1;

    if (codePoint !== undefined && codePoint > 0xff_ff) {
      index += 1;
    }
  }

  return count;
}

function pinnedFunds(funds: readonly OrganizationFund[]) {
  return funds
    .filter((fund) => fund.is_active && fund.shortcut_rank !== null)
    .sort(
      (left, right) => (left.shortcut_rank ?? 0) - (right.shortcut_rank ?? 0),
    );
}

function FundsNoAccess() {
  return (
    <PageShell title={TITLE} description={DESCRIPTION} density="compact">
      <Alert role="note">
        <AlertTitle>No access to Funds</AlertTitle>
        <AlertDescription>
          <p>
            Your active assignment can&apos;t manage your organization&apos;s
            funds. Ask an administrator of this organization.
          </p>
          <div className="pt-2">
            <ButtonLink variant="outline" render={<Link href="/" />}>
              Go to home
            </ButtonLink>
          </div>
        </AlertDescription>
      </Alert>
    </PageShell>
  );
}

function ChoiceGroup<T extends string>({
  legend,
  value,
  options,
  labels,
  hints,
  onChange,
  disabled,
}: {
  legend: string;
  value: T;
  options: readonly T[];
  labels: Record<T, string>;
  hints?: Record<T, string>;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  const baseId = useId();

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{legend}</legend>
      <RadioGroup
        value={value}
        onValueChange={(next) => {
          const matched = options.find((option) => option === next);

          if (matched !== undefined) {
            onChange(matched);
          }
        }}
      >
        {options.map((option) => (
          <div key={option} className="flex items-start gap-2">
            <RadioGroupItem
              id={`${baseId}-${option}`}
              value={option}
              disabled={disabled}
              aria-describedby={hints ? `${baseId}-${option}-hint` : undefined}
            />
            <div className="flex flex-col gap-0.5">
              <Label htmlFor={`${baseId}-${option}`}>{labels[option]}</Label>
              {hints ? (
                <span
                  id={`${baseId}-${option}-hint`}
                  className="text-xs text-muted-foreground"
                >
                  {hints[option]}
                </span>
              ) : null}
            </div>
          </div>
        ))}
      </RadioGroup>
    </fieldset>
  );
}

function useSubmission(onSettled: Settle, onDone: () => void) {
  const inFlightRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const run = async (action: () => Promise<void>, success: string) => {
    if (inFlightRef.current) {
      return;
    }

    inFlightRef.current = true;
    setPending(true);
    setErrorMessage(null);
    let done = false;

    try {
      await action();
      done = true;
      toast.success(success);
    } catch (error_) {
      setErrorMessage(errorText(error_));
    } finally {
      await onSettled();
      inFlightRef.current = false;
      setPending(false);

      if (done) {
        onDone();
      }
    }
  };

  return { errorMessage, inFlightRef, pending, run };
}

const CODE_FIXED_TEXT =
  "A gift or monthly sign-up already names this fund, so its code can no longer change.";

const CODE_OPEN_TEXT =
  "A short name for staff. Donors don\u2019t see it. Don\u2019t use a worker\u2019s name. You can change it until a gift or monthly sign-up names this fund.";

function FundCodeField({
  value,
  fixed,
  invalid,
  inputRef,
  onChange,
}: {
  value: string;
  fixed: boolean;
  invalid: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onChange: (value: string) => void;
}) {
  const id = useId();

  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel htmlFor={id}>Code</FieldLabel>
      <Input
        id={id}
        ref={inputRef}
        value={value}
        readOnly={fixed}
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error ${id}-hint` : `${id}-hint`}
        onChange={(event) => onChange(event.target.value)}
      />
      {invalid ? (
        <FieldError id={`${id}-error`}>{FUND_CODE_RULE}</FieldError>
      ) : null}
      <FieldDescription id={`${id}-hint`}>
        {fixed ? CODE_FIXED_TEXT : CODE_OPEN_TEXT}
      </FieldDescription>
    </Field>
  );
}

type FundEdit = {
  name: string;
  restrictionClass: FundRestrictionClass;
  publicNote: string | null;
};

type TypedFund = {
  name?: string;
  code?: string;
  restrictionClass?: FundRestrictionClass;
  publicNote?: string;
};

async function saveFund(
  fund: OrganizationFund,
  nextCode: string,
  edit: FundEdit,
) {
  if (nextCode === fund.fund_code) {
    await updateOrganizationFund(fund.id, edit);

    return;
  }

  await setOrganizationFundCode(fund.id, nextCode);

  if (
    edit.name === fund.name &&
    edit.restrictionClass === fund.restriction_class &&
    edit.publicNote === fund.public_note
  ) {
    return;
  }

  try {
    await updateOrganizationFund(fund.id, edit);
  } catch (error) {
    throw new FundsRequestError(
      error instanceof FundsRequestError ? error.status : 500,
      `The code was saved. ${errorText(error)}`,
    );
  }
}

function FundFormDialog({
  fund,
  onClose,
  onSettled,
}: {
  fund: OrganizationFund | null;
  onClose: () => void;
  onSettled: Settle;
}) {
  const nameId = useId();
  const nameErrorId = useId();
  const noteId = useId();
  const noteHintId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState<TypedFund>({});
  const name = typed.name ?? fund?.name ?? "";

  const restrictionClass =
    typed.restrictionClass ?? fund?.restriction_class ?? "unrestricted";

  const publicNote = typed.publicNote ?? fund?.public_note ?? "";

  const code = fund?.fund_code_fixed
    ? fund.fund_code
    : (typed.code ?? fund?.fund_code ?? "");

  const type = (change: TypedFund) =>
    setTyped((current) => ({ ...current, ...change }));

  const [publicVisibility, setPublicVisibility] =
    useState<FundVisibility>("hidden");

  const [nameMissing, setNameMissing] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);
  const [codeInvalid, setCodeInvalid] = useState(false);
  const submission = useSubmission(onSettled, onClose);

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();

    if (!trimmed) {
      setNameMissing(true);
      nameRef.current?.focus();

      return;
    }

    const nextCode = code.trim();

    if (fund && !FUND_CODE_PATTERN.test(nextCode)) {
      setCodeInvalid(true);
      codeRef.current?.focus();

      return;
    }

    const note = publicNote.trim() || null;
    runDetached(
      submission.run(
        () =>
          fund
            ? saveFund(fund, nextCode, {
                name: trimmed,
                restrictionClass,
                publicNote: note,
              })
            : createOrganizationFund({
                name: trimmed,
                restrictionClass,
                publicVisibility,
                publicNote: note,
              }),
        fund ? `${trimmed} was saved.` : `${trimmed} was created.`,
      ),
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !submission.inFlightRef.current) {
          onClose();
        }
      }}
    >
      <DialogContent scrollable initialFocus={nameRef}>
        <DialogHeader>
          <DialogTitle>{fund ? `Edit ${fund.name}` : "New fund"}</DialogTitle>
          <DialogDescription>
            {fund
              ? "Change the name, code, class or public note. Gifts already given keep their fund."
              : "The fund opens for staff when you create it. It’s hidden from donors by default. Core gives it a code that you can change until its first gift."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <Field data-invalid={nameMissing || undefined}>
            <FieldLabel htmlFor={nameId}>Name</FieldLabel>
            <Input
              id={nameId}
              ref={nameRef}
              value={name}
              maxLength={160}
              autoComplete="off"
              aria-invalid={nameMissing || undefined}
              aria-describedby={nameMissing ? nameErrorId : undefined}
              onChange={(event) => {
                type({ name: event.target.value });
                setNameMissing(false);
              }}
            />
            {nameMissing ? (
              <FieldError id={nameErrorId}>Give the fund a name.</FieldError>
            ) : null}
          </Field>
          {fund ? (
            <FundCodeField
              value={code}
              fixed={fund.fund_code_fixed}
              invalid={codeInvalid}
              inputRef={codeRef}
              onChange={(next) => {
                type({ code: next });
                setCodeInvalid(false);
              }}
            />
          ) : null}
          <ChoiceGroup
            legend="Restriction"
            value={restrictionClass}
            options={CLASS_ORDER}
            labels={RESTRICTION_CLASS_LABELS}
            hints={RESTRICTION_CLASS_HINTS}
            onChange={(next) => type({ restrictionClass: next })}
          />
          {fund ? null : (
            <ChoiceGroup
              legend="Donor visibility"
              value={publicVisibility}
              options={VISIBILITY_ORDER}
              labels={VISIBILITY_LABELS}
              hints={VISIBILITY_HINTS}
              onChange={setPublicVisibility}
            />
          )}
          <Field>
            <FieldLabel htmlFor={noteId}>Public note</FieldLabel>
            <Textarea
              id={noteId}
              value={publicNote}
              maxLength={500}
              aria-describedby={noteHintId}
              onChange={(event) => type({ publicNote: event.target.value })}
            />
            <FieldDescription id={noteHintId}>
              Donors see this under the fund&apos;s name. Leave it empty for
              none.
            </FieldDescription>
          </Field>
          {submission.errorMessage === null ? null : (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{submission.errorMessage}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submission.pending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={submission.pending}>
              {fund ? "Save changes" : "Create fund"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function VisibilityDialog({
  fund,
  onClose,
  onSettled,
}: {
  fund: OrganizationFund;
  onClose: () => void;
  onSettled: Settle;
}) {
  const reasonId = useId();
  const reasonErrorId = useId();

  const [visibility, setVisibility] = useState<FundVisibility>(
    fund.public_visibility,
  );

  const [reason, setReason] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const submission = useSubmission(onSettled, onClose);

  const needsReason =
    fund.public_visibility === "listed" && visibility === "hidden";

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (needsReason && trimmedLength(reason) < 3) {
      setReasonMissing(true);

      return;
    }

    const trimmed = reason.trim();

    const visibilityPayload: VisibilityUpdatePayload = {
      publicVisibility: visibility,
    };

    if (trimmed) {
      visibilityPayload.reason = trimmed;
    }

    runDetached(
      submission.run(
        () => setOrganizationFundVisibility(fund.id, visibilityPayload),
        `${fund.name} is now ${VISIBILITY_LABELS[visibility].toLowerCase()}.`,
      ),
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !submission.inFlightRef.current) {
          onClose();
        }
      }}
    >
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>
            Change visibility of{" "}
            <span className="wrap-anywhere">{fund.name}</span>
          </DialogTitle>
          <DialogDescription>
            A hidden fund stays open for staff. You can make it visible to
            donors again.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <ChoiceGroup
            legend="Donor visibility"
            value={visibility}
            options={VISIBILITY_ORDER}
            labels={VISIBILITY_LABELS}
            hints={VISIBILITY_HINTS}
            onChange={(next) => {
              setVisibility(next);
              setReasonMissing(false);
            }}
          />
          {visibility === "hidden" && fund.public_visibility !== "hidden" ? (
            <Alert role="note">
              <AlertDescription>{WEB_STUDIO_WARNING}</AlertDescription>
            </Alert>
          ) : null}
          <Field data-invalid={reasonMissing || undefined}>
            <FieldLabel htmlFor={reasonId}>Reason</FieldLabel>
            <Textarea
              id={reasonId}
              value={reason}
              maxLength={500}
              aria-invalid={reasonMissing || undefined}
              aria-describedby={reasonMissing ? reasonErrorId : undefined}
              onChange={(event) => {
                setReason(event.target.value);
                setReasonMissing(false);
              }}
            />
            <FieldDescription>
              {needsReason
                ? "Needed to hide a listed fund. It is kept with the change."
                : "Optional. It is kept with the change."}
            </FieldDescription>
            {reasonMissing ? (
              <FieldError id={reasonErrorId}>{REASON_TEXT}</FieldError>
            ) : null}
          </Field>
          {submission.errorMessage === null ? null : (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{submission.errorMessage}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submission.pending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={submission.pending}>
              Save visibility
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function OpenLoans({ entity, fundId }: { entity: string; fundId: string }) {
  const { capabilities } = useMC();
  const canRead = capabilities.includes("accounting.view");

  const { data, isError } = useQuery({
    queryKey: [...ENTRIES_QUERY_KEY, "loans", entity],
    queryFn: ({ signal }) => loadLoans(entity, signal),
    enabled: canRead,
    retry: false,
  });

  if (!canRead || isError || !data || data.legalEntityId !== entity) {
    return null;
  }

  return data.loans
    .filter(
      (loan) =>
        loan.openCents > 0 &&
        (loan.lenderId === fundId || loan.borrowerId === fundId),
    )
    .map((loan) => (
      <li key={loan.loanId}>
        {inDollars(loan.openCents)} will still be due on the{" "}
        <Link
          className="underline underline-offset-2"
          href={`/accounting#${loanAnchor(loan.loanId)}`}
        >
          {loan.borrowerId === fundId
            ? `loan from ${loan.lender}`
            : `loan to ${loan.borrower}`}
        </Link>{" "}
        after closing.
      </li>
    ));
}

function CloseFundDialog({
  fund,
  onClose,
  onSettled,
}: {
  fund: OrganizationFund;
  onClose: () => void;
  onSettled: Settle;
}) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const reasonId = useId();
  const reasonErrorId = useId();
  const [reason, setReason] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const submission = useSubmission(onSettled, onClose);

  const handleClose = () => {
    if (trimmedLength(reason) < 3) {
      setReasonMissing(true);

      return;
    }

    runDetached(
      submission.run(
        () => closeOrganizationFund(fund.id, reason.trim()),
        `${fundLabel(fund)} is closed.`,
      ),
    );
  };

  return (
    <AlertDialog
      open
      onOpenChange={(next) => {
        if (!next && !submission.inFlightRef.current) {
          onClose();
        }
      }}
    >
      <AlertDialogContent scrollable initialFocus={titleRef}>
        <AlertDialogHeader>
          <AlertDialogTitle ref={titleRef} tabIndex={-1}>
            Close <span className="wrap-anywhere">{fundLabel(fund)}</span>?
          </AlertDialogTitle>
          <AlertDialogDescription>
            <strong>Closing can’t be undone.</strong> You can’t reopen this
            fund, and no new gift can name it.
            {fund.fund_kind === "missionary" ? null : (
              <>
                {" "}
                Its code is{" "}
                <span className="wrap-anywhere">{fund.fund_code}</span>.
              </>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground">
          <li>
            Gifts already in progress can still go through. Past gifts stay in
            Reports, and their receipts and corrections keep working.
          </li>
          {fund.fund_kind === "missionary" ? (
            <li>
              Gifts made on the page of {fund.name} name the worker and not this
              fund, so they go on.
            </li>
          ) : null}
          {fund.fund_kind === "organization" ? (
            <li>Closing removes any shortcut from Home, Reports and search.</li>
          ) : null}
          {fund.legal_entity_id ? (
            <OpenLoans fundId={fund.id} entity={fund.legal_entity_id} />
          ) : null}
          <li>
            You can’t close a fund yet while it has an active monthly gift,
            money still to collect, or monthly money that nobody has allocated
            yet.
          </li>
          <li>{WEB_STUDIO_WARNING}</li>
        </ul>
        <Field data-invalid={reasonMissing || undefined}>
          <FieldLabel htmlFor={reasonId}>Reason</FieldLabel>
          <Textarea
            id={reasonId}
            value={reason}
            maxLength={500}
            aria-invalid={reasonMissing || undefined}
            aria-describedby={reasonMissing ? reasonErrorId : undefined}
            onChange={(event) => {
              setReason(event.target.value);
              setReasonMissing(false);
            }}
          />
          {reasonMissing ? (
            <FieldError id={reasonErrorId}>{REASON_TEXT}</FieldError>
          ) : null}
        </Field>
        {submission.errorMessage === null ? null : (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{submission.errorMessage}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={submission.pending}>
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            disabled={submission.pending}
            onClick={handleClose}
          >
            Close fund
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function useShortcuts(funds: readonly OrganizationFund[], onSettled: Settle) {
  const pinnedIds = pinnedFunds(funds).map((fund) => fund.id);
  const [pending, setPending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const save = async (fundIds: string[]) => {
    setPending(true);
    setErrorMessage(null);

    try {
      await setOrganizationFundShortcuts(fundIds);
    } catch (error_) {
      setErrorMessage(errorText(error_));
    } finally {
      await onSettled();
      setPending(false);
    }
  };

  const move = (fundId: string, offset: -1 | 1) => {
    const from = pinnedIds.indexOf(fundId);
    const to = from + offset;

    if (from === -1 || to < 0 || to >= pinnedIds.length) {
      return;
    }

    const next = [...pinnedIds];
    const fromId = next[from];
    const toId = next[to];

    if (fromId === undefined || toId === undefined) {
      return;
    }

    next[from] = toId;
    next[to] = fromId;
    runDetached(save(next));
  };

  return {
    atLimit: pinnedIds.length >= ORGANIZATION_FUND_SHORTCUT_LIMIT,
    errorMessage,
    move,
    pending,
    pin: (fundId: string) => runDetached(save([...pinnedIds, fundId])),
    pinnedIds,
    unpin: (fundId: string) =>
      runDetached(save(pinnedIds.filter((id) => id !== fundId))),
  };
}

type Shortcuts = ReturnType<typeof useShortcuts>;

function ShortcutsSection({
  funds,
  shortcuts,
}: {
  funds: readonly OrganizationFund[];
  shortcuts: Shortcuts;
}) {
  const headingId = useId();
  const pinned = pinnedFunds(funds);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-base font-semibold">
          Shortcuts
        </h2>
        <p className="text-sm text-muted-foreground">
          Up to six open funds, in this order, on Home, Reports and search.
        </p>
      </div>
      {pinned.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No fund is pinned, so Home and Reports show no fund cards.
        </p>
      ) : (
        <ol aria-label="Pinned funds" className="flex flex-col gap-2">
          {pinned.map((fund, index) => (
            <li
              key={fund.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
            >
              <span className="min-w-0 text-sm font-medium break-words">
                <span className="text-muted-foreground tabular-nums">
                  {index + 1}.
                </span>{" "}
                {fund.name}
              </span>
              <span className="flex flex-wrap gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Move ${fund.name} up`}
                  disabled={shortcuts.pending || index === 0}
                  onClick={() => shortcuts.move(fund.id, -1)}
                >
                  <ArrowUp aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Move ${fund.name} down`}
                  disabled={shortcuts.pending || index === pinned.length - 1}
                  onClick={() => shortcuts.move(fund.id, 1)}
                >
                  <ArrowDown aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Unpin ${fund.name}`}
                  disabled={shortcuts.pending}
                  onClick={() => shortcuts.unpin(fund.id)}
                >
                  Unpin
                </Button>
              </span>
            </li>
          ))}
        </ol>
      )}
      {shortcuts.errorMessage === null ? null : (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{shortcuts.errorMessage}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

function fundFacts(fund: OrganizationFund) {
  const openLabel =
    fund.fund_kind === "organization" || fund.public_visibility === "hidden"
      ? VISIBILITY_LABELS[fund.public_visibility]
      : "Open";

  return [
    KIND_LABELS[fund.fund_kind],
    fund.restriction_class
      ? RESTRICTION_CLASS_LABELS[fund.restriction_class]
      : "Restriction: Not recorded",
    fund.is_active ? openLabel : "Closed",
    fund.is_active && fund.shortcut_rank !== null
      ? `Pinned ${fund.shortcut_rank}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

type FundDialog =
  | { kind: "create" }
  | {
      kind: "edit" | "visibility" | "close" | "deductibility";
      fundId: string;
    }
  | null;

function FundsSection({
  funds,
  shortcuts,
  onSettled,
}: {
  funds: readonly OrganizationFund[];
  shortcuts: Shortcuts;
  onSettled: Settle;
}) {
  const headingId = useId();
  const [dialog, setDialog] = useState<FundDialog>(null);
  const closeDialog = () => setDialog(null);

  const dialogFund =
    dialog && "fundId" in dialog
      ? funds.find((fund) => fund.id === dialog.fundId)
      : undefined;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="text-base font-semibold">
          All funds
        </h2>
        <Button type="button" onClick={() => setDialog({ kind: "create" })}>
          New fund
        </Button>
      </div>
      {shortcuts.atLimit ? (
        <p className="text-sm text-muted-foreground">
          Six funds are pinned. Unpin one to pin another.
        </p>
      ) : null}
      <ul aria-label="All funds" className="flex flex-col gap-3 wrap-anywhere">
        {funds.map((fund) => {
          const pinned = shortcuts.pinnedIds.includes(fund.id);
          const ownFund = fund.fund_kind === "organization";
          const label = fundLabel(fund);

          return (
            <Item key={fund.id} variant="outline" render={<li />}>
              <ItemContent className="min-w-0 basis-64">
                <ItemTitle className="max-w-full">{fund.name}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {fundFacts(fund)}
                </ItemDescription>
                <p className="text-sm text-muted-foreground">
                  Code: {fund.fund_code}
                  {fund.fund_code_fixed ? " (can no longer change)" : null}
                </p>
                {ownFund || fund.public_note ? (
                  <p className="text-sm break-words text-muted-foreground">
                    {fund.public_note ?? "No public note."}
                  </p>
                ) : null}
                <p className="text-sm break-words text-muted-foreground">
                  {fundReceiveText(fund)}
                </p>
              </ItemContent>
              <ItemActions className="max-w-full flex-wrap">
                {ownFund ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`Edit ${label}`}
                    onClick={() => setDialog({ kind: "edit", fundId: fund.id })}
                  >
                    Edit
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`What donors receive: ${label}`}
                  onClick={() =>
                    setDialog({ kind: "deductibility", fundId: fund.id })
                  }
                >
                  What donors receive
                </Button>
                {fund.is_active && ownFund ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Change visibility of ${fund.name}`}
                      onClick={() =>
                        setDialog({ kind: "visibility", fundId: fund.id })
                      }
                    >
                      Change visibility
                    </Button>
                    {pinned ? null : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-label={`Pin ${fund.name}`}
                        disabled={shortcuts.pending || shortcuts.atLimit}
                        onClick={() => shortcuts.pin(fund.id)}
                      >
                        Pin
                      </Button>
                    )}
                  </>
                ) : null}
                {fund.is_active ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Close ${label}`}
                    onClick={() =>
                      setDialog({ kind: "close", fundId: fund.id })
                    }
                  >
                    <TriangleAlert
                      aria-hidden="true"
                      className="text-destructive"
                    />
                    Close
                  </Button>
                ) : null}
              </ItemActions>
            </Item>
          );
        })}
      </ul>
      {dialog?.kind === "create" ? (
        <FundFormDialog
          fund={null}
          onClose={closeDialog}
          onSettled={onSettled}
        />
      ) : null}
      {dialogFund && dialog?.kind === "edit" ? (
        <FundFormDialog
          key={dialogFund.id}
          fund={dialogFund}
          onClose={closeDialog}
          onSettled={onSettled}
        />
      ) : null}
      {dialogFund && dialog?.kind === "visibility" ? (
        <VisibilityDialog
          key={dialogFund.id}
          fund={dialogFund}
          onClose={closeDialog}
          onSettled={onSettled}
        />
      ) : null}
      {dialogFund && dialog?.kind === "deductibility" ? (
        <FundDeductibilityDialog
          key={dialogFund.id}
          fund={dialogFund}
          onClose={closeDialog}
          onSettled={onSettled}
        />
      ) : null}
      {dialogFund && dialog?.kind === "close" ? (
        <CloseFundDialog
          key={dialogFund.id}
          fund={dialogFund}
          onClose={closeDialog}
          onSettled={onSettled}
        />
      ) : null}
    </section>
  );
}

function FundsLoading() {
  return (
    <div
      className="flex flex-col gap-3"
      role="status"
      aria-label="Loading funds"
    >
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-20 w-full" />
    </div>
  );
}

function FundsLoaded({
  funds,
  onSettled,
}: {
  funds: readonly OrganizationFund[];
  onSettled: Settle;
}) {
  const shortcuts = useShortcuts(funds, onSettled);

  return (
    <div className="flex flex-col gap-8">
      <ShortcutsSection funds={funds} shortcuts={shortcuts} />
      <FundsSection funds={funds} shortcuts={shortcuts} onSettled={onSettled} />
      <DeductibilityDefaultsSection onSettled={onSettled} />
    </div>
  );
}

function FundsScreen() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ORGANIZATION_FUNDS_LIST_QUERY_KEY,
    queryFn: ({ signal }) => loadOrganizationFunds(signal),
  });

  const refresh = useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: ORGANIZATION_FUNDS_QUERY_PREFIX,
      }),
    [queryClient],
  );

  if (isNoAccessError(query.error)) {
    return <FundsNoAccess />;
  }

  let body: ReactNode;

  if (query.data) {
    body = <FundsLoaded funds={query.data} onSettled={refresh} />;
  } else if (query.isError) {
    body = (
      <Alert variant="destructive" role="alert">
        <AlertTitle>Funds didn&apos;t load</AlertTitle>
        <AlertDescription>
          <p>{errorText(query.error)}</p>
          <div className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => runDetached(query.refetch())}
            >
              Try again
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    );
  } else {
    body = <FundsLoading />;
  }

  return (
    <PageShell title={TITLE} description={DESCRIPTION} density="compact">
      {body}
    </PageShell>
  );
}

export default function FundsPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("contributions.manage_settings")) {
    return <FundsNoAccess />;
  }

  return <FundsScreen />;
}
