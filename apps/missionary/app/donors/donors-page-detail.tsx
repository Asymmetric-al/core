"use client";

import { useMediaQuery } from "@asym/lib/hooks";
import { formatGiftDay } from "@asym/lib/hooks/use-locale-format";
import { motion, AnimatePresence } from "@asym/lib/motion";
import { AddPartnerDialog } from "@asym/missionary/components/add-partner-dialog";
import { expectedGivingLabel } from "@asym/missionary/components/add-partner-form-model";
import { PausableDropdownMenu } from "@asym/missionary/components/paused-overlays";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import {
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { ScrollArea } from "@asym/ui/components/shadcn/scroll-area";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@asym/ui/components/shadcn/tabs";
import { cn } from "@asym/ui/lib/utils";
import { format } from "date-fns";
import {
  ListTodo,
  Mail,
  Phone,
  Plus,
  Pencil,
  User,
  Users,
  ArrowLeft,
  Briefcase,
  ChevronLeft,
  ChevronRight,
  MoreHorizontal,
  MapPin,
  Church,
  Building2,
  Eye,
  EyeOff,
} from "lucide-react";
import * as React from "react";

import { DonorTasks } from "./donor-tasks";
import { getTagLabel, getTagVariant } from "./donors-model";
import { giftDayDistance, parseDisplayDate } from "./donors-page-dates";
import { DonorsPageDetailContact } from "./donors-page-detail-contact";
import { DonorsPageDetailGiving } from "./donors-page-detail-giving";
import { DonorsPageDetailOverview } from "./donors-page-detail-overview";
import { DonorsPageDetailRecurring } from "./donors-page-detail-recurring";
import {
  getActivityUnavailableReason,
  getContactWishLabel,
  getDonorCallHref,
  getDonorCallUnavailableReason,
  getDonorEmailHref,
  getDonorEmailUnavailableReason,
  getEditUnavailableReason,
  noGiftDateLabel,
} from "./donors-page-model";
import {
  fadeInUp,
  scaleIn,
  slideInRight,
  staggerContainer,
  smoothTransition,
  springTransition,
} from "./donors-page-motion";
import { RemoveFromUpdatesDialog } from "./remove-from-updates-dialog";
import { useDonorsPageViewFields } from "./use-donors-page-view";

import type { Donor } from "./donor-types";

/** Matches the shared `scroll-fade-x` fade width (calc(var(--spacing) * 6)). */
const TAB_REVEAL_INSET = 24;

const DETAIL_TABS = [
  { value: "overview", label: "Overview" },
  { value: "tasks", label: "Tasks" },
  { value: "contact", label: "Contact" },
  { value: "recurring", label: "Recurring" },
  { value: "giving", label: "Giving" },
] as const;

/**
 * Scroll the horizontal tab rail (only) so `tab` sits clear of the edge fade.
 * Page and vertical scroll stay where they are.
 */
function revealTabInRail(rail: HTMLElement, tab: HTMLElement) {
  const railBounds = rail.getBoundingClientRect();
  const tabBounds = tab.getBoundingClientRect();

  if (tabBounds.right > railBounds.right - TAB_REVEAL_INSET) {
    rail.scrollLeft += tabBounds.right - railBounds.right + TAB_REVEAL_INSET;
  } else if (tabBounds.left < railBounds.left + TAB_REVEAL_INSET) {
    rail.scrollLeft = Math.max(
      0,
      rail.scrollLeft - (railBounds.left - tabBounds.left) - TAB_REVEAL_INSET,
    );
  }
}

/**
 * The five tabs fit on wider screens. On a phone they run past the card, so
 * the rail scrolls sideways: the edge fade plus a chevron mark each side that
 * still has tabs, the chosen tab is scrolled into view when a partner opens,
 * and a keyboard-focused tab is revealed as Base UI moves focus.
 */
function DonorDetailTabRail({
  activeTab,
  label,
}: {
  activeTab: string;
  label: string;
}) {
  const frameRef = React.useRef<HTMLDivElement | null>(null);
  React.useLayoutEffect(() => {
    if (!activeTab) {
      return;
    }

    const frame = frameRef.current;

    const rail = frame?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    );

    const tab = frame?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    );

    if (rail && tab) {
      revealTabInRail(rail, tab);
    }
  }, [activeTab]);

  return (
    <div
      ref={frameRef}
      className="group/tab-rail relative shrink-0 border-b border-border px-4 py-3 sm:px-6 sm:py-4"
    >
      <ScrollArea
        edgeFade="x"
        onFocusCapture={(event) => {
          const tab = event.target;

          const rail = event.currentTarget.querySelector<HTMLElement>(
            '[data-slot="scroll-area-viewport"]',
          );

          // Base UI preserves page scroll during keyboard focus; reveal the
          // focused tab within this horizontal rail only.
          if (
            rail &&
            tab instanceof HTMLElement &&
            tab.getAttribute("role") === "tab"
          ) {
            revealTabInRail(rail, tab);
          }
        }}
      >
        {/* Clip the triggers' hidden line-variant indicator (::after, below
            the list) so the rail has no 1px vertical overflow and no
            vertical scrollbar. */}
        <div className="min-w-full w-max overflow-y-clip">
          <TabsList
            aria-label={label}
            className="w-full"
            touchSize="comfortable"
          >
            {DETAIL_TABS.map((tab) => (
              <TabsTrigger key={tab.value} value={tab.value}>
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
      </ScrollArea>
      {/* Base UI marks the rail while tabs sit past an edge. The chevrons
          sit over the faded edge on a disc in the card colour (the fade is a
          transparency mask, so bare chevrons would land on half-faded tab
          text); taps pass through to the tab beneath. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-4 hidden w-6 items-center justify-start text-muted-foreground group-has-data-[overflow-x-start]/tab-rail:flex sm:left-6"
      >
        <span className="flex size-6 items-center justify-center rounded-full bg-card">
          <ChevronLeft className="size-4" />
        </span>
      </span>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-4 hidden w-6 items-center justify-end text-muted-foreground group-has-data-[overflow-x-end]/tab-rail:flex sm:right-6"
      >
        <span className="flex size-6 items-center justify-center rounded-full bg-card">
          <ChevronRight className="size-4" />
        </span>
      </span>
    </div>
  );
}

function DonorTypeIcon({ type }: { type: string }) {
  if (type === "Church") {
    return <Church className="size-3" />;
  }

  if (type === "Organization") {
    return <Building2 className="size-3" />;
  }

  if (type === "Household") {
    return <Users className="size-3" />;
  }

  return <User className="size-3" />;
}

const organizationLabels = new Map([
  ["school", "School"],
  ["foundation", "Foundation"],
  ["business", "Business"],
  ["daf_sponsor", "DAF sponsor"],
  ["partner", "Partner"],
  ["agency", "Agency"],
]);

function DonorDetailIdentity({
  backButtonRef,
  clearSelection,
  selectedDonor,
}: {
  backButtonRef: React.Ref<HTMLButtonElement>;
  clearSelection: ReturnType<
    typeof useDonorsPageViewFields
  >["donors"]["clearSelection"];
  selectedDonor: NonNullable<
    ReturnType<typeof useDonorsPageViewFields>["donors"]["selected"]
  >;
}) {
  const contactWish = getContactWishLabel(selectedDonor);

  return (
    <div className="flex w-full min-w-0 items-start gap-3 @sm/partner:gap-4 @2xl/partner:flex-1">
      <Button
        ref={backButtonRef}
        variant="ghost"
        size="icon"
        className="lg:hidden -ml-2 mt-1"
        onClick={clearSelection}
        aria-label="Back to partner list"
      >
        <ArrowLeft data-icon="inline-start" />
      </Button>
      <Avatar className="size-12 @sm/partner:size-16">
        <AvatarImage src={selectedDonor.avatar_url} />
        <AvatarFallback>{selectedDonor.initials}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex flex-col gap-1">
        <h2 className="text-xl tracking-tight wrap-anywhere text-foreground">
          {selectedDonor.name}
        </h2>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm wrap-anywhere text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1">
            <MapPin className="size-3 shrink-0" />
            {selectedDonor.location || "Unknown"}
          </span>
          {selectedDonor.is_anonymous ? null : (
            <span className="flex items-center gap-1">
              {selectedDonor.type ? (
                <DonorTypeIcon type={selectedDonor.type} />
              ) : null}
              {selectedDonor.type ?? "Kind not known"}
              {selectedDonor.type === "Organization" &&
              selectedDonor.org_type &&
              organizationLabels.has(selectedDonor.org_type)
                ? ` (${organizationLabels.get(selectedDonor.org_type)})`
                : null}
            </span>
          )}
        </div>
        {contactWish ? <Badge variant="outline">{contactWish}</Badge> : null}
        {selectedDonor.updates_removed ? (
          <p className="flex items-center gap-1 text-sm text-muted-foreground">
            <EyeOff className="size-3 shrink-0" aria-hidden="true" />
            Removed from partners-only updates
          </p>
        ) : null}
        {selectedDonor.updates_removed === null &&
        !selectedDonor.is_anonymous ? (
          <p className="text-sm text-muted-foreground">
            We couldn’t check whether this partner was removed from your
            partners-only updates. Reload the page to try again.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function DonorDetailActions({
  callHref,
  emailHref,
  noteComposer,
  editDialog,
  updateAccess,
  selectedDonor,
}: {
  callHref: string | null;
  emailHref: string | null;
  noteComposer: ReturnType<typeof useDonorsPageViewFields>["noteComposer"];
  editDialog: ReturnType<typeof useDonorsPageViewFields>["editDialog"];
  updateAccess: ReturnType<typeof useDonorsPageViewFields>["updateAccess"];
  selectedDonor: NonNullable<
    ReturnType<typeof useDonorsPageViewFields>["donors"]["selected"]
  >;
}) {
  const handleEditDialogOpen = editDialog.open;
  const menuTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const noteReasonId = React.useId();
  const callReasonId = React.useId();
  const emailReasonId = React.useId();
  const editReasonId = React.useId();
  const activityReason = getActivityUnavailableReason(selectedDonor);
  const editReason = getEditUnavailableReason(selectedDonor);
  const noteReason = activityReason ? noteReasonId : undefined;

  return (
    <motion.div
      variants={staggerContainer}
      initial="initial"
      animate="animate"
      className="flex w-full shrink-0 flex-wrap items-center gap-2 @max-sm/partner:[&_svg[data-icon]]:hidden @2xl/partner:w-auto"
    >
      <motion.div
        whileHover={{ scale: 1.02 }}
        className="min-w-0 flex-1 @2xl/partner:flex-none"
      >
        <Button
          variant="outline"
          size="sm"
          className="w-full"
          onClick={() => noteComposer.open("note")}
          disabled={activityReason !== null}
          focusableWhenDisabled
          aria-describedby={noteReason}
        >
          <Pencil data-icon="inline-start" /> Note
        </Button>
        {activityReason ? (
          <span id={noteReasonId} className="sr-only">
            {activityReason}
          </span>
        ) : null}
        {editReason ? (
          <span id={editReasonId} className="sr-only">
            {editReason}
          </span>
        ) : null}
      </motion.div>
      <motion.div
        whileHover={{ scale: 1.02 }}
        className="min-w-0 flex-1 @2xl/partner:flex-none"
      >
        {callHref ? (
          <a
            href={callHref}
            className={cn(
              buttonVariants({ variant: "outline", size: "sm" }),
              "w-full",
            )}
          >
            <Phone data-icon="inline-start" /> Call
          </a>
        ) : (
          <>
            <Button
              variant="outline"
              size="sm"
              disabled
              focusableWhenDisabled
              aria-describedby={callReasonId}
              className="w-full"
            >
              <Phone data-icon="inline-start" /> Call
            </Button>
            <span id={callReasonId} className="sr-only">
              {getDonorCallUnavailableReason(selectedDonor)}
            </span>
          </>
        )}
      </motion.div>
      <motion.div
        whileHover={{ scale: 1.02 }}
        className="min-w-0 flex-1 @2xl/partner:flex-none"
      >
        {emailHref ? (
          <a
            href={emailHref}
            className={cn(buttonVariants({ size: "sm" }), "w-full")}
          >
            <Mail data-icon="inline-start" /> Email
          </a>
        ) : (
          <>
            <Button
              size="sm"
              disabled
              focusableWhenDisabled
              aria-describedby={emailReasonId}
              className="w-full"
            >
              <Mail data-icon="inline-start" /> Email
            </Button>
            <span id={emailReasonId} className="sr-only">
              {getDonorEmailUnavailableReason(selectedDonor)}
            </span>
          </>
        )}
      </motion.div>
      <PausableDropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              ref={menuTriggerRef}
              variant="ghost"
              size="icon"
              aria-label="Partner actions"
            >
              <MoreHorizontal className="size-5" />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Actions</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={handleEditDialogOpen}
              disabled={editReason !== null}
              aria-describedby={editReason ? editReasonId : undefined}
            >
              <Pencil data-icon="inline-start" /> Edit partner
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              onClick={() => noteComposer.open("call")}
              disabled={activityReason !== null}
              aria-describedby={noteReason}
            >
              <Phone data-icon="inline-start" /> Log a call
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => noteComposer.open("meeting")}
              disabled={activityReason !== null}
              aria-describedby={noteReason}
            >
              <Briefcase data-icon="inline-start" /> Log a meeting
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => noteComposer.open("email")}
              disabled={activityReason !== null}
              aria-describedby={noteReason}
            >
              <Mail data-icon="inline-start" /> Log an email
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            {selectedDonor.updates_removed ? (
              <DropdownMenuItem
                disabled={updateAccess.isSaving}
                onClick={() => {
                  updateAccess.letBackIn().catch(() => undefined);
                }}
              >
                <Eye data-icon="inline-start" /> Let back into partners-only
                updates
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                disabled={selectedDonor.is_anonymous || updateAccess.isSaving}
                onClick={updateAccess.ask}
              >
                <EyeOff data-icon="inline-start" /> Remove from partners-only
                updates
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </PausableDropdownMenu>
      <RemoveFromUpdatesDialog
        partnerName={selectedDonor.name}
        access={updateAccess}
        returnFocusTo={menuTriggerRef}
      />
    </motion.div>
  );
}

function DonorDetailStats({
  selectedDonor,
}: {
  selectedDonor: NonNullable<
    ReturnType<typeof useDonorsPageViewFields>["donors"]["selected"]
  >;
}) {
  return (
    <motion.div
      variants={staggerContainer}
      initial="initial"
      animate="animate"
      className="grid grid-cols-2 gap-3 mt-4 *:last:@max-2xl/partner:col-span-2 @2xl/partner:grid-cols-3 @sm/partner:mt-6"
    >
      {[
        {
          label: "Last gift",
          value:
            formatGiftDay(selectedDonor.last_gift_date) ??
            noGiftDateLabel(selectedDonor),
          extra: selectedDonor.last_gift_date
            ? giftDayDistance(selectedDonor.last_gift_date)
            : null,
        },
        {
          label: "Expected giving",
          value: expectedGivingLabel(selectedDonor.frequency),
        },
        {
          label: "Partner since",
          value: selectedDonor.joined_date
            ? format(parseDisplayDate(selectedDonor.joined_date), "MMM yyyy")
            : "—",
        },
      ].map((stat, i) => (
        <motion.div
          key={stat.label}
          variants={fadeInUp}
          transition={{
            ...smoothTransition,
            delay: 0.2 + i * 0.05,
          }}
          className="@container/stat flex flex-col gap-1 rounded-2xl border border-border bg-muted p-3 @sm/partner:p-4"
        >
          <p className="text-sm text-muted-foreground">{stat.label}</p>
          <p className="text-lg font-semibold tabular-nums wrap-anywhere text-foreground @max-[7rem]/stat:text-base">
            {stat.value}
          </p>
          {stat.extra ? (
            <p className="text-xs text-muted-foreground">{stat.extra}</p>
          ) : null}
        </motion.div>
      ))}
    </motion.div>
  );
}

function DonorDetailTags({
  selectedDonor,
}: {
  selectedDonor: NonNullable<
    ReturnType<typeof useDonorsPageViewFields>["donors"]["selected"]
  >;
}) {
  if (!selectedDonor.tags?.length) {
    return null;
  }

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ delay: 0.4 }}
      className="flex flex-wrap items-center gap-1.5 mt-4"
    >
      <AnimatePresence mode="popLayout">
        {selectedDonor.tags.map((tag, i) => (
          <motion.div
            key={tag}
            layout
            initial={{ opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.8 }}
            transition={{
              ...springTransition,
              delay: i * 0.03,
            }}
          >
            <Badge variant={getTagVariant(tag)}>{getTagLabel(tag)}</Badge>
          </motion.div>
        ))}
      </AnimatePresence>
    </motion.div>
  );
}

function DonorDetailEmpty({
  profile,
  refreshDonors,
  onNotSetUp,
}: {
  profile: ReturnType<typeof useDonorsPageViewFields>["profile"];
  refreshDonors: ReturnType<
    typeof useDonorsPageViewFields
  >["actions"]["refreshDonors"];
  onNotSetUp: () => void;
}) {
  const [addOpen, setAddOpen] = React.useState(false);
  const paused = useDonorsPageViewFields().status.notSetUp;

  const addPartnerTrigger = (
    <Button disabled={!profile?.id}>
      <Plus data-icon="inline-start" /> Add partner
    </Button>
  );

  return (
    <motion.div
      key="empty"
      initial={scaleIn.initial}
      animate={scaleIn.animate}
      exit={scaleIn.exit}
      transition={smoothTransition}
    >
      <Card className="h-full min-h-150 flex items-center justify-center">
        <CardContent className="w-full">
          <Empty className="min-h-0">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <User />
              </EmptyMedia>
              <EmptyTitle>Choose a partner</EmptyTitle>
              <EmptyDescription>
                Pick someone from the list to see their contact details,
                recurring gifts and giving history.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              {profile?.id ? (
                <AddPartnerDialog
                  onSuccess={() => {
                    refreshDonors().catch(() => undefined);
                  }}
                  onNotSetUp={onNotSetUp}
                  open={addOpen && !paused}
                  onOpenChange={setAddOpen}
                  trigger={addPartnerTrigger}
                />
              ) : (
                <span className="invisible inline-flex">
                  {addPartnerTrigger}
                </span>
              )}
            </EmptyContent>
          </Empty>
        </CardContent>
      </Card>
    </motion.div>
  );
}

function TasksUnavailable() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ListTodo />
        </EmptyMedia>
        <EmptyTitle>No tasks here</EmptyTitle>
        <EmptyDescription>
          Tasks are only for partners on your own list
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function DonorDetailCard({
  donor,
  children,
}: {
  donor: Donor;
  children: React.ReactNode;
}) {
  const { donors } = useDonorsPageViewFields();
  const leaving = (donors.selected ?? donors.held) !== donor;

  if (leaving && !donors.all.includes(donor)) {
    return null;
  }

  return (
    <Card inert={leaving} className="overflow-hidden h-full flex flex-col">
      {children}
    </Card>
  );
}

export function DonorsPageDetail() {
  const view = useDonorsPageViewFields();
  const { profile } = view;
  const { selected: selectedDonor, held, clearSelection } = view.donors;
  const openPartner = selectedDonor ?? held;
  const { activeTab, setActiveTab } = view.tabs;
  const { noteComposer, editDialog } = view;
  const { refreshDonors } = view.actions;

  const callHref = selectedDonor ? getDonorCallHref(selectedDonor) : null;
  const isStacked = useMediaQuery("(max-width: 1023px)");
  const detailRef = React.useRef<HTMLDivElement | null>(null);
  const selectedDonorId = selectedDonor?.id ?? null;
  // Below lg the roster steps aside for the open partner, hiding the row that
  // had focus. Bring the detail's top into view and move focus to its "Back to
  // partner list" control so keyboard and screen-reader users follow along.
  // AnimatePresence (mode="wait") can mount the partner after this effect, so
  // focus is applied by whichever comes last: the effect or the button's ref.
  const backButtonNodeRef = React.useRef<HTMLButtonElement | null>(null);
  const pendingBackFocusRef = React.useRef(false);

  const backButtonRef = React.useCallback((node: HTMLButtonElement | null) => {
    backButtonNodeRef.current = node;

    if (node && pendingBackFocusRef.current) {
      pendingBackFocusRef.current = false;
      node.focus({ preventScroll: true });
    }
  }, []);

  React.useEffect(() => {
    if (!isStacked || !selectedDonorId) {
      return;
    }

    detailRef.current?.scrollIntoView({ block: "start" });
    const backButton = backButtonNodeRef.current;

    if (backButton && !backButton.closest("[inert]")) {
      backButton.focus({ preventScroll: true });
    } else {
      pendingBackFocusRef.current = true;
    }
  }, [isStacked, selectedDonorId]);

  const emailHref = selectedDonor ? getDonorEmailHref(selectedDonor) : null;

  return (
    <div
      ref={detailRef}
      // On phones the "select a partner" placeholder would trail the whole
      // list, so it only shows beside the roster.
      className={cn(
        "lg:col-span-7 xl:col-span-8 min-w-0 min-h-0 scroll-mt-16",
        !selectedDonor && "max-lg:hidden",
      )}
    >
      {held ? (
        <DonorDetailEmpty
          profile={profile}
          refreshDonors={refreshDonors}
          onNotSetUp={view.status.refusedNotSetUp}
        />
      ) : null}
      <AnimatePresence mode="wait" initial={false}>
        {openPartner ? (
          <motion.div
            key={openPartner.id}
            hidden={!selectedDonor}
            initial={slideInRight.initial}
            animate={slideInRight.animate}
            exit={slideInRight.exit}
            transition={smoothTransition}
            className="@container/partner h-full"
          >
            <DonorDetailCard donor={openPartner}>
              {selectedDonor ? (
                <div className="p-4 @sm/partner:p-6 border-b border-border bg-card shrink-0">
                  <div className="flex flex-col @2xl/partner:flex-row items-start justify-between gap-4">
                    <DonorDetailIdentity
                      backButtonRef={backButtonRef}
                      clearSelection={clearSelection}
                      selectedDonor={selectedDonor}
                    />
                    <DonorDetailActions
                      callHref={callHref}
                      emailHref={emailHref}
                      noteComposer={noteComposer}
                      editDialog={editDialog}
                      updateAccess={view.updateAccess}
                      selectedDonor={selectedDonor}
                    />
                  </div>

                  <DonorDetailStats selectedDonor={selectedDonor} />

                  <DonorDetailTags selectedDonor={selectedDonor} />
                </div>
              ) : null}

              <Tabs
                value={activeTab}
                onValueChange={setActiveTab}
                className="flex-1 flex flex-col min-h-0"
              >
                <DonorDetailTabRail
                  activeTab={activeTab}
                  label={`${selectedDonor?.name ?? "Partner"} details`}
                />

                <ScrollArea className="flex-1 min-h-0">
                  <div className="p-4 @sm/partner:p-6">
                    <TabsContent
                      value="overview"
                      className="mt-0 flex flex-col gap-6"
                    >
                      {selectedDonor ? (
                        <DonorsPageDetailOverview donor={selectedDonor} />
                      ) : null}
                    </TabsContent>

                    <TabsContent
                      value="tasks"
                      className="mt-0 flex flex-col gap-6"
                    >
                      {openPartner.own_partner === false ? (
                        <TasksUnavailable />
                      ) : (
                        <DonorTasks
                          donorId={openPartner.id}
                          donorName={selectedDonor?.name ?? "this partner"}
                          onNotSetUp={view.status.refusedNotSetUp}
                          paused={view.status.notSetUp || !selectedDonor}
                        />
                      )}
                    </TabsContent>

                    <TabsContent
                      value="contact"
                      className="mt-0 flex flex-col gap-6"
                    >
                      {selectedDonor ? (
                        <DonorsPageDetailContact donor={selectedDonor} />
                      ) : null}
                    </TabsContent>

                    <TabsContent
                      value="recurring"
                      className="mt-0 flex flex-col gap-6"
                    >
                      {selectedDonor ? (
                        <DonorsPageDetailRecurring donor={selectedDonor} />
                      ) : null}
                    </TabsContent>

                    <TabsContent value="giving" className="mt-0">
                      {selectedDonor ? (
                        <DonorsPageDetailGiving donor={selectedDonor} />
                      ) : null}
                    </TabsContent>
                  </div>
                </ScrollArea>
              </Tabs>
            </DonorDetailCard>
          </motion.div>
        ) : (
          <DonorDetailEmpty
            profile={profile}
            refreshDonors={refreshDonors}
            onNotSetUp={view.status.refusedNotSetUp}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
