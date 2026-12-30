"use client";

import {
  formatSharedContributionAmount,
  SHARED_NO_GIFT_DATE_LABEL,
} from "@asym/api/admin/contribution-shared";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  useAdminCrmRecordDetail,
  useCreateLinkedCrmNote,
} from "@asym/database/hooks";
import { formatGiftDay } from "@asym/lib/hooks/use-locale-format";
import {
  crmRecordAvatarTransitionName,
  crmRecordTitleTransitionName,
} from "@asym/lib/view-transitions";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { ScrollArea } from "@asym/ui/components/shadcn/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@asym/ui/components/shadcn/sheet";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@asym/ui/components/shadcn/tabs";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@asym/ui/components/shadcn/toggle-group";
import { SharedNamedViewTransition } from "@asym/ui/components/view-transitions";
import {
  AlertCircle,
  FileText,
  Link2,
  RotateCw,
  TriangleAlert,
  X,
} from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";

import {
  CRM_LOAD_ERROR_NEXT_STEP,
  CRM_OWNER_NOT_SHOWN,
  CrmEmptyValue,
  CrmStatusBadge,
  crmDateOrder,
  crmInitials,
  crmLoadErrorMessage,
  crmRecordOwner,
  formatCrmDate,
  formatCrmMoneyCents,
} from "./crm-display";
import { GiftHistorySection } from "./gift-history-section";
import { GivingByYearChart } from "./giving-by-year-chart";
import { CrmNoteRestrictedBadge } from "./notes/columns";
import { isFiniteNumber, runDetached } from "../_lib/route-guards";
import { RecurringCommitmentsPanel } from "../contributions/recurring-commitments-panel";

import type { CrmRecordOwner } from "./crm-display";
import { partyKind, organizationType } from "./columns";
import type { CrmRecord } from "./types";
import type { CrmDonorDetailResponse } from "@asym/database/types";
import type { ReactNode, RefObject, SubmitEvent } from "react";

/** Where the record's detail read stands; the grid row covers the header. */
type DetailState = "loading" | "error" | "ready";

type TimelineFilter = "all" | "communication";

type DrawerTimelineEntry = {
  kind: string;
  /** Only a settled gift ("completed") is money received and gets a plus. */
  paymentStatus: CrmDonorDetailResponse["timeline"][number]["paymentStatus"];
  amountCents: number | null;
  currencyCode: string | null;
  description: string | null;
  id: string;
  occurredAt: string;
  dateKind?: CrmDonorDetailResponse["timeline"][number]["dateKind"];
  title: string;
  authorName?: CrmDonorDetailResponse["timeline"][number]["authorName"];
  visibility: CrmDonorDetailResponse["timeline"][number]["visibility"];
};

function DetailDrawerTitleLine({ contact }: { contact: CrmRecord }) {
  if (contact.detailsWithheld) {
    return null;
  }

  if (contact.recordType === "org") {
    return contact.primaryOrganization ? (
      <p className="text-sm text-muted-foreground">
        <span>Legal name</span>{" "}
        <span className="text-foreground">{contact.primaryOrganization}</span>
      </p>
    ) : null;
  }

  return (
    <p className="text-sm text-muted-foreground">
      {contact.title || "No title set"}
    </p>
  );
}

function DetailDrawerHeader({
  closeButtonRef,
  display,
  onClose,
  recordId,
}: {
  closeButtonRef: RefObject<HTMLButtonElement | null>;
  display: string;
  onClose: () => void;
  recordId: string;
}) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3 wrap-anywhere sm:px-6">
      <ScrollArea
        className="min-w-0"
        contentClassName="pr-3"
        viewportProps={{ className: "max-h-28" }}
      >
        <SharedNamedViewTransition
          name={crmRecordTitleTransitionName(recordId)}
        >
          {/* The record name is the sheet's accessible title. */}
          <SheetTitle className="text-xl tracking-tight">{display}</SheetTitle>
        </SharedNamedViewTransition>
      </ScrollArea>
      <Button
        ref={closeButtonRef}
        variant="ghost"
        size="icon-sm"
        onClick={onClose}
        aria-label="Close CRM record details"
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}

function DetailDrawerStat({
  label,
  children,
  note,
  className,
}: {
  label: string;
  children: ReactNode;
  /** A short line under the value, e.g. what the figure includes. */
  note?: ReactNode;
  className?: string;
}) {
  return (
    <div className={className ?? "flex min-w-0 flex-col gap-1"}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate text-sm font-medium text-foreground tabular-nums">
        {children}
      </dd>
      {note !== undefined &&
      note !== null &&
      note !== false &&
      note !== "" &&
      note !== 0 ? (
        <dd className="text-xs text-muted-foreground tabular-nums">{note}</dd>
      ) : null}
    </div>
  );
}

const UNKNOWN_CURRENCY_CODE = "XXX";

type GivingByCurrency = NonNullable<
  CrmDonorDetailResponse["support"]["givingByCurrency"]
>;

function givingFigures(
  giving: GivingByCurrency,
  field: "lifetimeCents" | "unlistedCents",
): string[] {
  return giving
    .filter((row) => row[field] > 0)
    .map((row) =>
      formatCrmMoneyCents(
        row[field],
        row.currencyCode ?? UNKNOWN_CURRENCY_CODE,
      ),
    );
}

function DetailDrawerLifetimeGiving({
  contact,
  support,
}: {
  contact: CrmRecord;
  support: CrmDonorDetailResponse["support"] | undefined;
}) {
  const giving = support?.givingByCurrency ?? [
    {
      currencyCode: "USD",
      lifetimeCents: support?.lifetimeGivingCents ?? contact.lifetimeGiving,
      unlistedCents: support?.unlistedGivingCents ?? 0,
    },
  ];

  const lifetime = givingFigures(giving, "lifetimeCents");
  const unlisted = givingFigures(giving, "unlistedCents");

  return (
    <DetailDrawerStat
      label="Lifetime giving"
      note={
        unlisted.length > 0
          ? `Includes ${unlisted.join(" and ")} not in the gift list`
          : null
      }
    >
      {lifetime.length > 0
        ? lifetime.map((figure) => (
            <span key={figure} className="block truncate">
              {figure}
            </span>
          ))
        : formatCrmMoneyCents(0)}
    </DetailDrawerStat>
  );
}

function DetailDrawerOwner({ owner }: { owner: CrmRecordOwner }) {
  switch (owner.status) {
    case "named": {
      return (
        <span className="block whitespace-normal wrap-anywhere">
          {owner.label}
        </span>
      );
    }

    case "none":
    case "unavailable": {
      return (
        <span
          className="block font-normal whitespace-normal text-muted-foreground"
          title={owner.label ?? undefined}
        >
          {owner.label ?? CRM_OWNER_NOT_SHOWN}
        </span>
      );
    }

    default: {
      return <CrmEmptyValue />;
    }
  }
}

function DetailDrawerIdentity({
  contact,
  detail,
  display,
}: {
  contact: CrmRecord;
  detail: CrmDonorDetailResponse | undefined;
  display: string;
}) {
  const lastGift = formatGiftDay(
    detail ? detail.support.lastGiftAt : contact.lastGiftAt,
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start gap-4">
        <SharedNamedViewTransition
          name={crmRecordAvatarTransitionName(contact.id)}
        >
          <Avatar className="size-14" aria-hidden="true">
            <AvatarImage src={contact.avatarUrl ?? undefined} alt="" />
            <AvatarFallback>{crmInitials(display)}</AvatarFallback>
          </Avatar>
        </SharedNamedViewTransition>
        {/* wrap-break-word: long names wrap in the title (it inherits). */}
        <div className="flex min-w-0 flex-col gap-1.5 wrap-break-word">
          <DetailDrawerTitleLine contact={contact} />
          <div className="flex flex-wrap items-center gap-1.5">
            <CrmStatusBadge status={contact.lifecycleStatus} />
            <Badge variant="outline">{partyKind(contact.recordType)}</Badge>
            {contact.recordType === "org" ? (
              <Badge variant="outline">
                {organizationType(contact.orgType)}
              </Badge>
            ) : null}
            <Badge variant="outline">
              {contact.portalAccessLabel === "linked" ? (
                <>
                  <Link2 aria-hidden="true" />
                  Portal linked
                </>
              ) : (
                "No portal"
              )}
            </Badge>
          </div>
        </div>
      </div>
      {contact.detailsWithheld ? (
        <p className="text-sm text-muted-foreground">
          Contact details, title, photo, tags, notes, other activity and
          duplicate warnings are withheld for this record.
        </p>
      ) : null}
      {/* Two columns on phones, so the owner gets its own full-width line. */}
      <dl className="grid grid-cols-2 gap-4 rounded-lg border px-4 py-3 sm:grid-cols-3">
        <DetailDrawerLifetimeGiving
          contact={contact}
          support={detail?.support}
        />
        <DetailDrawerStat label="Last gift">
          {lastGift ?? <CrmEmptyValue />}
        </DetailDrawerStat>
        <DetailDrawerStat
          label="Owner (assigned missionary)"
          className="col-span-2 flex min-w-0 flex-col gap-1 sm:col-span-1"
        >
          <DetailDrawerOwner owner={crmRecordOwner(contact)} />
        </DetailDrawerStat>
      </dl>
    </div>
  );
}

function topRecipientName(
  detail: CrmDonorDetailResponse | undefined,
): string | null {
  if (!detail) {
    return null;
  }

  const namedMissionaries = detail.support.byMissionary
    .filter((row) => row.missionaryId !== null && row.amountCents > 0)
    .map((row) => ({
      name: row.missionaryName,
      amountCents: row.amountCents,
    }));

  const namedFunds = detail.support.byFund
    .filter((row) => row.fundId !== null && row.amountCents > 0)
    .map((row) => ({
      name: row.fundName,
      amountCents: row.amountCents,
    }));

  const nullFundCents = detail.support.byFund
    .filter((row) => row.fundId === null && row.amountCents > 0)
    .reduce((total, row) => total + row.amountCents, 0);

  const namedMissionaryTotal = namedMissionaries.reduce(
    (total, row) => total + row.amountCents,
    0,
  );

  const unassignedBound = Math.max(
    0,
    Math.min(
      nullFundCents,
      detail.support.lifetimeGivingCents - namedMissionaryTotal,
    ),
  );

  const recipients: { name: string | null; amountCents: number }[] = [
    ...namedMissionaries,
    ...namedFunds,
    ...(unassignedBound > 0
      ? [{ name: null, amountCents: unassignedBound }]
      : []),
  ];

  const currencies = detail.support.givingByCurrency?.length ?? 0;

  if (currencies > 1 && recipients.length > 1) {
    return null;
  }

  let top: { name: string | null; amountCents: number } | null = null;

  for (const recipient of recipients) {
    if (
      recipient.amountCents > (top?.amountCents ?? 0) ||
      (recipient.amountCents === top?.amountCents && recipient.name === null)
    ) {
      top = recipient;
    }
  }

  return top?.name ?? null;
}

function DetailDrawerHighlights({
  notes,
  topRecipient,
}: {
  notes: string | null;
  topRecipient: string | null;
}) {
  if (!notes && !topRecipient) {
    return null;
  }

  return (
    <section
      aria-label="Highlights"
      className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-4"
    >
      <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <FileText aria-hidden="true" className="size-4 text-muted-foreground" />
        Highlights
      </h3>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {notes ? (
          <div className="flex flex-col gap-1">
            <dt className="text-xs text-muted-foreground">Notes</dt>
            <dd className="text-sm">{notes}</dd>
          </div>
        ) : null}
        {topRecipient ? (
          <div className="flex flex-col gap-1">
            <dt className="text-xs text-muted-foreground">Gives most to</dt>
            <dd className="text-sm font-medium">{topRecipient}</dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

function DetailDrawerNoteComposer({
  isSaving,
  noteBody,
  noteFieldId,
  onNoteBodyChange,
  onSave,
}: {
  isSaving: boolean;
  noteBody: string;
  noteFieldId: string;
  onNoteBodyChange: (value: string) => void;
  onSave: () => void;
}) {
  const hintId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const parkedRef = useRef(false);
  const saveDisabled = isSaving || !noteBody.trim();

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSave();
  };

  // A disabled submit button drops focus to the page, so focus waits on the
  // busy form, then goes to Save, or to the note box a saved note emptied.
  // Only parked focus moves on: Safari focuses the form on a button click.
  useLayoutEffect(() => {
    const save = saveRef.current;

    if (saveDisabled && document.activeElement === save) {
      if (isSaving) {
        formRef.current?.focus({ preventScroll: true });
        parkedRef.current = true;
      } else {
        fieldRef.current?.focus();
      }

      return;
    }

    if (isSaving || !parkedRef.current) {
      return;
    }

    parkedRef.current = false;

    if (document.activeElement !== formRef.current) {
      return;
    }

    (saveDisabled ? fieldRef.current : save)?.focus();
  }, [isSaving, saveDisabled]);

  return (
    <form
      ref={formRef}
      tabIndex={-1}
      aria-busy={isSaving}
      onSubmit={handleSubmit}
      className="flex flex-col gap-2 rounded-lg border p-3 outline-none"
    >
      <Field>
        <FieldLabel htmlFor={noteFieldId}>Add a note</FieldLabel>
        <Textarea
          ref={fieldRef}
          id={noteFieldId}
          placeholder="Log a note, call, or meeting…"
          value={noteBody}
          aria-describedby={hintId}
          onChange={(event) => onNoteBodyChange(event.target.value)}
        />
        {/* Standard notes; restricted notes keep their own access rules. */}
        <FieldDescription id={hintId}>
          Staff with CRM access in your organization can read it. It&apos;s also
          listed in <Link href="/crm/notes">CRM notes</Link>.
        </FieldDescription>
      </Field>
      <div className="flex items-center justify-end gap-3">
        <Button
          ref={saveRef}
          type="submit"
          size="sm"
          disabled={saveDisabled}
          focusableWhenDisabled={isSaving}
        >
          {isSaving ? <Spinner /> : null}
          {isSaving ? "Saving..." : "Save note"}
        </Button>
      </div>
    </form>
  );
}

function DetailDrawerTimeline({
  detail,
  state,
  timeline,
}: {
  detail: CrmDonorDetailResponse | undefined;
  state: Exclude<DetailState, "error">;
  timeline: DrawerTimelineEntry[];
}) {
  const headingId = useId();
  const [filter, setFilter] = useState<TimelineFilter>("all");
  const messagesOnly = detail !== undefined && filter === "communication";

  const entries = messagesOnly
    ? timeline.filter((entry) => entry.kind === "communication")
    : timeline;

  let content: ReactNode;

  if (state === "loading") {
    content = (
      // The grid row has no activity; wait for the detail read instead of
      // claiming the timeline is empty.
      <div role="status" className="flex flex-col gap-3">
        <span className="sr-only">Loading timeline…</span>
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-3/4" />
      </div>
    );
  } else if (entries.length === 0) {
    content = (
      <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
        {messagesOnly
          ? "No messages to show. This list has receipts, corrections and some account email sent since Core began recording them."
          : "No activity recorded yet."}
      </p>
    );
  } else {
    content = (
      <ol className="flex flex-col">
        {entries.map((entry) => (
          <li key={entry.id} className="group flex gap-3">
            <div aria-hidden="true" className="flex flex-col items-center">
              <span className="mt-1.5 size-2 shrink-0 rounded-full bg-muted-foreground/60" />
              <span className="mt-1 w-px grow bg-border group-last:hidden" />
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-1 pb-5 group-last:pb-0">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <p className="text-sm font-medium text-foreground">
                  {entry.title}
                </p>
                <CrmNoteRestrictedBadge note={entry} />
                <span className="text-xs text-muted-foreground tabular-nums">
                  {entry.authorName ? `${entry.authorName} · ` : null}
                  {entry.dateKind === "started" && entry.occurredAt
                    ? "Started "
                    : null}
                  {entry.occurredAt ? (
                    <time dateTime={entry.occurredAt}>
                      {formatCrmDate(entry.occurredAt) ?? entry.occurredAt}
                    </time>
                  ) : (
                    SHARED_NO_GIFT_DATE_LABEL
                  )}
                </span>
              </div>
              {entry.description ? (
                <p className="text-sm text-muted-foreground">
                  {entry.description}
                </p>
              ) : null}
              {isFiniteNumber(entry.amountCents) ? (
                // Pledges, other activity and unsettled gifts carry amounts
                // that were not received, so only settled gifts read "+$".
                <p className="text-sm font-medium text-foreground tabular-nums">
                  {entry.kind === "gift" && entry.paymentStatus === "completed"
                    ? "+"
                    : null}
                  {formatSharedContributionAmount(
                    entry.amountCents,
                    entry.currencyCode ?? "USD",
                  )}
                </p>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    );
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="text-sm font-semibold text-foreground">
          Timeline
        </h3>
        {detail ? (
          <ToggleGroup
            aria-label="Filter timeline"
            variant="outline"
            size="sm"
            value={[filter]}
            onValueChange={([next]) => {
              if (next === "all" || next === "communication") {
                setFilter(next);
              }
            }}
          >
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="communication">
              Communication
            </ToggleGroupItem>
          </ToggleGroup>
        ) : null}
      </div>
      {detail?.timelineActivityTruncated && !messagesOnly ? (
        <p className="text-xs text-muted-foreground">
          Shows the 50 most recent activities; older ones aren&apos;t listed.
        </p>
      ) : null}
      {detail?.timelineCommunicationTruncated ? (
        <p className="text-xs text-muted-foreground">
          Shows the 50 most recent messages; older ones aren&apos;t listed.
        </p>
      ) : null}
      {content}
    </section>
  );
}

function DetailDrawerDetailError({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Couldn&apos;t load gift history and timeline</AlertTitle>
      <AlertDescription>
        <p>
          {error instanceof Error
            ? crmLoadErrorMessage(error)
            : CRM_LOAD_ERROR_NEXT_STEP}
        </p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RotateCw aria-hidden="true" />
          Retry
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function DetailDrawerProperty({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className ?? "flex min-w-0 flex-col gap-1"}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm text-foreground">{children}</dd>
    </div>
  );
}

function DetailDrawerSupportStatus({
  detail,
  detailState,
}: {
  detail: CrmDonorDetailResponse | undefined;
  detailState: DetailState;
}) {
  if (!detail) {
    return (
      <span className="text-muted-foreground">
        {detailState === "error"
          ? "Support details unavailable"
          : "Loading support details…"}
      </span>
    );
  }

  // Lifetime giving already leads the summary above the tabs; this field
  // describes ongoing support.
  const {
    activeRecurringCommitments: active,
    atRiskCommitments: atRisk,
    lapsedCommitments: lapsed,
  } = detail.support;

  return (
    <span className="flex flex-col gap-0.5">
      <span className="font-medium tabular-nums">
        {active === 0 ? "None active" : `${active} active`}
        {atRisk > 0 ? `, including ${atRisk} at risk` : null}
      </span>
      {lapsed > 0 ? (
        <span className="text-xs text-muted-foreground tabular-nums">
          {lapsed} lapsed or cancelled
        </span>
      ) : null}
    </span>
  );
}

/**
 * Missionaries the donor's settled gifts went to, most support first. Not the
 * record's assigned missionary (who owns the record), and not the
 * "Unassigned missionary" bucket for gifts with no missionary.
 */
function DetailDrawerSupportedMissionaries({
  detail,
  detailState,
}: {
  detail: CrmDonorDetailResponse | undefined;
  detailState: DetailState;
}) {
  if (!detail) {
    return (
      <span className="text-muted-foreground">
        {detailState === "error"
          ? "Giving details unavailable"
          : "Loading giving details…"}
      </span>
    );
  }

  const supported = detail.support.byMissionary
    .filter((row) => row.missionaryId !== null)
    .sort((left, right) => right.amountCents - left.amountCents);

  if (supported.length === 0) {
    return (
      <span className="text-muted-foreground">
        No gifts to a missionary yet
      </span>
    );
  }

  return (
    <span className="flex flex-col gap-0.5">
      <ul className="flex flex-col gap-0.5 font-medium wrap-anywhere">
        {supported.map((row) => (
          <li key={row.missionaryId}>{row.missionaryName}</li>
        ))}
      </ul>
    </span>
  );
}

function DetailDrawerProperties({
  contact,
  detail,
  detailState,
}: {
  contact: CrmRecord;
  detail: CrmDonorDetailResponse | undefined;
  detailState: DetailState;
}) {
  const tags = contact.tags ?? [];

  return (
    <TabsContent value="properties" className="pt-4">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
        {contact.detailsWithheld ? null : (
          <>
            <DetailDrawerProperty label="Email">
              {contact.email ? (
                <a
                  href={`mailto:${contact.email}`}
                  className="break-all font-medium underline-offset-4 hover:underline"
                >
                  {contact.email}
                </a>
              ) : (
                <CrmEmptyValue />
              )}
            </DetailDrawerProperty>
            <DetailDrawerProperty label="Phone">
              {contact.phone ? (
                <a
                  href={`tel:${contact.phone}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {contact.phone}
                </a>
              ) : (
                <CrmEmptyValue />
              )}
            </DetailDrawerProperty>
            <DetailDrawerProperty label="Location">
              {contact.location ?? <CrmEmptyValue />}
            </DetailDrawerProperty>
          </>
        )}
        <DetailDrawerProperty label="Privacy">
          <span className="text-muted-foreground">
            Missionary users do not receive restricted donor contact data.
          </span>
        </DetailDrawerProperty>
        <DetailDrawerProperty label="Missionaries supported by gifts">
          <DetailDrawerSupportedMissionaries
            detail={detail}
            detailState={detailState}
          />
        </DetailDrawerProperty>
        <DetailDrawerProperty label="Commitments visible to you">
          <DetailDrawerSupportStatus
            detail={detail}
            detailState={detailState}
          />
        </DetailDrawerProperty>
        {contact.detailsWithheld ? null : (
          <DetailDrawerProperty
            label="Tags"
            className="flex min-w-0 flex-col gap-1 sm:col-span-2"
          >
            {tags.length === 0 ? (
              <CrmEmptyValue />
            ) : (
              <span className="flex flex-wrap gap-1">
                {tags.map((tag) => (
                  <Badge key={tag} variant="outline">
                    {tag}
                  </Badge>
                ))}
              </span>
            )}
          </DetailDrawerProperty>
        )}
      </dl>
    </TabsContent>
  );
}

function DetailDrawerActivityTab({
  detail,
  donorId,
  detailError,
  detailState,
  isSavingNote,
  noteBody,
  noteFieldId,
  onNoteBodyChange,
  onOpenGift,
  onRefreshGifts,
  onRetryDetail,
  onSaveNote,
  timeline,
}: {
  detail: CrmDonorDetailResponse | undefined;
  donorId: string;
  detailError: unknown;
  detailState: DetailState;
  isSavingNote: boolean;
  noteBody: string;
  noteFieldId: string;
  onNoteBodyChange: (value: string) => void;
  onOpenGift: (donationId: string) => void;
  onRefreshGifts: () => Promise<void>;
  onRetryDetail: () => void;
  onSaveNote: () => void;
  timeline: DrawerTimelineEntry[];
}) {
  const duplicateWarnings = detail?.duplicateWarnings ?? [];
  let timelineSection: ReactNode = null;

  if (timeline.length > 0) {
    timelineSection = (
      <DetailDrawerTimeline detail={detail} state="ready" timeline={timeline} />
    );
  } else if (detailState !== "error") {
    timelineSection = (
      <DetailDrawerTimeline
        detail={detail}
        state={detailState}
        timeline={timeline}
      />
    );
  }

  return (
    <TabsContent value="activity" className="flex flex-col gap-6 pt-4">
      {duplicateWarnings.length > 0 ? (
        <Alert variant="warning">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>Possible duplicate record</AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-1">
              {duplicateWarnings.map((warning, index) => (
                <li key={warning.id}>
                  <Link
                    href={`/crm/duplicates/${warning.id}`}
                    className="inline-block min-h-6 underline underline-offset-4"
                  >
                    {warning.reason}
                    {warning.score === null || warning.score === undefined
                      ? ""
                      : ` (${warning.score})`}
                    {duplicateWarnings.length > 1
                      ? ` (comparison ${index + 1} of ${duplicateWarnings.length})`
                      : ""}
                  </Link>
                </li>
              ))}
            </ul>
            {detail?.duplicateWarningsTruncated === true ? (
              <p>More possible duplicates exist than are listed here.</p>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* One failure message covers both detail-backed sections. */}
      {detailState === "error" ? (
        <DetailDrawerDetailError error={detailError} onRetry={onRetryDetail} />
      ) : null}

      {/* The gift list and its receipt and correction actions come first:
          they are the daily work. The chart summarises the same gifts under
          it, and the note box sits over the timeline its notes join. */}
      <GiftHistorySection
        detail={detail}
        isLoading={detailState === "loading"}
        onOpenGift={onOpenGift}
        onRefresh={onRefreshGifts}
      />

      <RecurringCommitmentsPanel donorId={donorId} />

      <GivingByYearChart
        detail={detail}
        isLoading={detailState === "loading"}
      />

      <DetailDrawerNoteComposer
        isSaving={isSavingNote}
        noteBody={noteBody}
        noteFieldId={noteFieldId}
        onNoteBodyChange={onNoteBodyChange}
        onSave={onSaveNote}
      />

      {/* Activity already on the record shows while detail loads or fails. */}
      {timelineSection}
    </TabsContent>
  );
}

export function RecordDrawer({
  detailQuery,
  createNoteMutation,
  contact,
  open = true,
  onClose,
  onClosed,
  onOpenGift,
  onRowRefresh,
  initialNote = "",
  onNoteChange,
}: {
  detailQuery: Pick<
    ReturnType<typeof useAdminCrmRecordDetail>,
    "data" | "isError" | "error"
  > & { refetch: () => Promise<{ isError: boolean; error?: Error | null }> };
  createNoteMutation: Pick<
    ReturnType<typeof useCreateLinkedCrmNote>,
    "isPending" | "mutateAsync"
  >;
  contact: CrmRecord;
  /** False while the sheet animates out; the host keeps it mounted. */
  open?: boolean;
  onClose: () => void;
  /** The close animation has finished: the host can unmount the drawer. */
  onClosed?: () => void;
  onOpenGift: (donationId: string) => void;
  /** Notifies the host after an inline operation refreshes shared row data. */
  onRowRefresh?: () => void;
  initialNote?: string;
  onNoteChange?: (body: string) => void;
}) {
  const [noteBody, setNoteBody] = useState(initialNote);

  const changeNote = (body: string) => {
    setNoteBody(body);
    onNoteChange?.(body);
  };

  const noteFieldId = useId();

  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  const display = contact.displayName || "Unnamed record";
  const detail = detailQuery.data;

  // Cached detail stays on screen through a failed background refresh.
  let detailState: DetailState = "loading";

  if (detail) {
    detailState = "ready";
  } else if (detailQuery.isError) {
    detailState = "error";
  }

  // The timeline is the record's full chronology, gifts included (each
  // with its exact amount); Gift history above is the list staff act on.
  const entries: DrawerTimelineEntry[] =
    detail?.timeline ??
    contact.activities.map((activity) => ({
      kind: activity.type,
      paymentStatus: null,
      amountCents: activity.amount ?? null,
      currencyCode: null,
      description: activity.description ?? null,
      id: activity.id,
      occurredAt: activity.date,
      title: activity.title,
      visibility: "standard",
    }));

  const timeline = [...entries].sort(
    (left, right) =>
      crmDateOrder(right.occurredAt) - crmDateOrder(left.occurredAt),
  );

  const saveNote = async () => {
    const trimmed = noteBody.trim();

    if (!trimmed) {
      return;
    }

    try {
      await createNoteMutation.mutateAsync({
        body: trimmed,
        linkedRecordId: contact.id,
        linkedRecordType: "donor_profile",
        title: `Donor care note: ${display}`,
        visibility: "standard",
      });
      changeNote("");
      // Same wording as the CRM notes page.
      toast.success("CRM note saved", {
        description: "Everyone with CRM access can read it now.",
      });
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to save note.",
      );
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      onOpenChangeComplete={(next) => {
        if (!next) {
          onClosed?.();
        }
      }}
    >
      <SheetContent
        className="w-full sm:max-w-2xl"
        showCloseButton={false}
        // Resend receipt and the other gift confirmations open over the
        // drawer; dim it so they read as separate from the record.
        nestedDialogScrim
        // Land on the close control rather than the first action, so opening
        // a record never looks like an action is selected.
        initialFocus={closeButtonRef}
      >
        <SheetDescription className="sr-only">
          CRM record details: giving, activity, and properties.
        </SheetDescription>
        <div className="flex min-h-0 flex-1 flex-col">
          <DetailDrawerHeader
            closeButtonRef={closeButtonRef}
            display={display}
            onClose={onClose}
            recordId={contact.id}
          />

          <ScrollArea className="min-h-0 flex-1">
            <div className="flex flex-col gap-6 p-4 sm:p-6">
              <DetailDrawerIdentity
                contact={contact}
                detail={detail}
                display={display}
              />
              <DetailDrawerHighlights
                notes={detail?.donor.notesPreview ?? contact.notesPreview}
                topRecipient={topRecipientName(detail)}
              />

              <Tabs defaultValue="activity">
                <TabsList variant="line" aria-label="CRM record sections">
                  <TabsTrigger value="activity">Activity</TabsTrigger>
                  <TabsTrigger value="properties">Properties</TabsTrigger>
                </TabsList>

                <DetailDrawerActivityTab
                  detail={detail}
                  donorId={contact.id}
                  detailError={detailQuery.error}
                  detailState={detailState}
                  isSavingNote={createNoteMutation.isPending}
                  noteBody={noteBody}
                  noteFieldId={noteFieldId}
                  onNoteBodyChange={changeNote}
                  onOpenGift={onOpenGift}
                  onRefreshGifts={async () => {
                    const refreshed = await detailQuery.refetch();

                    if (refreshed.isError) {
                      throw refreshed.error instanceof Error
                        ? refreshed.error
                        : new Error("Could not refresh the CRM gift history.");
                    }

                    onRowRefresh?.();
                  }}
                  onRetryDetail={() => {
                    runDetached(detailQuery.refetch());
                  }}
                  onSaveNote={() => {
                    runDetached(saveNote());
                  }}
                  timeline={timeline}
                />

                <DetailDrawerProperties
                  contact={contact}
                  detail={detail}
                  detailState={detailState}
                />
              </Tabs>
            </div>
          </ScrollArea>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function DetailDrawer(
  props: Omit<
    React.ComponentProps<typeof RecordDrawer>,
    "detailQuery" | "createNoteMutation"
  >,
) {
  const { contact } = props;
  const detailQuery = useAdminCrmRecordDetail(contact.id);
  const createNoteMutation = useCreateLinkedCrmNote(contact.id);

  return (
    <RecordDrawer
      {...props}
      detailQuery={detailQuery}
      createNoteMutation={createNoteMutation}
    />
  );
}
