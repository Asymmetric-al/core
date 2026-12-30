"use client";

import { formatGiftDay } from "@asym/lib/hooks/use-locale-format";
import { motion, AnimatePresence } from "@asym/lib/motion";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
} from "@asym/ui/components/shadcn/empty";
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@asym/ui/components/shadcn/toggle-group";
import { cn } from "@asym/ui/lib/utils";
import { format } from "date-fns";
import { Phone, MessageSquare, Send, Calendar, Briefcase } from "lucide-react";
import * as React from "react";

import {
  formatCurrency,
  getActivityBg,
  getActivityIcon,
  getGiftTypeIcon,
} from "./donors-model";
import { parseDisplayDate } from "./donors-page-dates";
import { getActivityUnavailableReason } from "./donors-page-model";
import { fadeInUp, smoothTransition } from "./donors-page-motion";
import { useDonorsPageViewFields } from "./use-donors-page-view";

import type { Activity, Donor } from "./donor-types";

function activityDay({ type, date }: Activity) {
  const day =
    type === "gift"
      ? formatGiftDay(date)
      : date && format(parseDisplayDate(date), "MMM d, yyyy");

  return day || "Date unavailable";
}

export function DonorsPageDetailOverview({ donor }: { donor?: Donor }) {
  const view = useDonorsPageViewFields();
  const selectedDonor = donor ?? view.donors.selected;
  const { noteComposer } = view;
  const noteRef = React.useRef<HTMLTextAreaElement>(null);
  const postRef = React.useRef<HTMLButtonElement>(null);
  const composerReasonId = React.useId();
  const postDisabled = !noteComposer.noteInput.trim() || noteComposer.isSaving;
  // Post stays focusable while saving; a saved note empties the box and
  // disables Post, so focus goes back to the note field.
  React.useLayoutEffect(() => {
    const saved = postDisabled && !noteComposer.isSaving;

    if (saved && document.activeElement === postRef.current) {
      noteRef.current?.focus();
    }
  }, [postDisabled, noteComposer.isSaving]);

  if (!selectedDonor) {
    return null;
  }

  const handleNoteComposerSave = noteComposer.save;
  const blockedReason = getActivityUnavailableReason(selectedDonor);
  const blocked = blockedReason !== null;
  const composerReason = blocked ? composerReasonId : undefined;

  return (
    <div className="flex flex-col gap-6">
      <motion.div
        initial={fadeInUp.initial}
        animate={fadeInUp.animate}
        exit={fadeInUp.exit}
        transition={smoothTransition}
        className="bg-muted p-4 rounded-2xl border border-border"
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="overview-activity-note" className="sr-only">
              Activity note
            </FieldLabel>
            <Textarea
              ref={noteRef}
              id="overview-activity-note"
              placeholder="Log a call, meeting notes, or observation..."
              className="min-h-[80px] border-none bg-card focus:ring-0 resize-none text-sm p-3 rounded-xl shadow-sm"
              value={noteComposer.noteInput}
              onChange={(e) => noteComposer.setNoteInput(e.target.value)}
              disabled={blocked}
              aria-describedby={composerReason}
            />
          </Field>
        </FieldGroup>
        <div className="flex flex-wrap justify-between items-center gap-3 mt-3 pt-3 border-t border-border">
          <ToggleGroup
            aria-label="Activity type"
            disabled={blocked}
            aria-describedby={composerReason}
            className="flex-wrap @max-sm/partner:[&_svg]:hidden"
            value={[noteComposer.activityType]}
            onValueChange={(value) => {
              const next = value[0];

              if (next === "call" || next === "meeting" || next === "note") {
                noteComposer.setActivityType(next);
              }
            }}
            size="sm"
            variant="outline"
          >
            <ToggleGroupItem value="call">
              <Phone data-icon="inline-start" />
              Call
            </ToggleGroupItem>
            <ToggleGroupItem value="meeting">
              <Briefcase data-icon="inline-start" />
              Meeting
            </ToggleGroupItem>
            <ToggleGroupItem value="note">
              <MessageSquare data-icon="inline-start" />
              Note
            </ToggleGroupItem>
          </ToggleGroup>
          <motion.div whileHover={{ scale: 1.02 }}>
            <Button
              ref={postRef}
              size="sm"
              className="h-8 rounded-xl px-4 font-semibold uppercase tracking-widest"
              onClick={() => {
                handleNoteComposerSave().catch(() => undefined);
              }}
              disabled={postDisabled || blocked}
              focusableWhenDisabled={noteComposer.isSaving || blocked}
              aria-describedby={composerReason}
            >
              {noteComposer.isSaving ? (
                <Spinner data-icon="inline-start" aria-label="Posting" />
              ) : (
                <>
                  Post <Send data-icon="inline-end" />
                </>
              )}
            </Button>
            {blocked ? (
              <span id={composerReasonId} className="sr-only">
                {blockedReason}
              </span>
            ) : null}
          </motion.div>
        </div>
      </motion.div>

      <div className="flex flex-col gap-4 relative">
        <div className="absolute left-4 top-0 bottom-0 w-0.5 bg-muted" />

        {selectedDonor.activities.length === 0 ? (
          <Empty className="ml-8 py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Calendar />
              </EmptyMedia>
              <EmptyTitle>No activity recorded yet</EmptyTitle>
              <EmptyDescription>
                {selectedDonor.is_anonymous
                  ? "Activity isn’t shown or logged for anonymous partners"
                  : (blockedReason ??
                    "Start by logging your first interaction")}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <AnimatePresence>
            {selectedDonor.activities.map((activity, i) => (
              <motion.div
                key={activity.id}
                initial={{ opacity: 0, x: -20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{
                  ...smoothTransition,
                  delay: i * 0.05,
                }}
                className="relative pl-10 group"
              >
                <motion.div
                  whileHover={{ scale: 1.15 }}
                  className={cn(
                    "absolute left-0 top-1 size-8 rounded-xl flex items-center justify-center shadow-sm z-10",
                    getActivityBg(activity.type),
                  )}
                >
                  {getActivityIcon(activity.type)}
                </motion.div>

                <motion.div className="hover-lift bg-card p-4 rounded-2xl border border-border hover:border-border transition-[color,background-color,border-color,box-shadow,transform,opacity]">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 mb-1">
                    <div className="flex flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-foreground">
                          {activity.title}
                        </span>
                        {activity.amount === undefined ? null : (
                          <Badge
                            className={cn(
                              "font-semibold px-2 h-5 rounded-lg uppercase tracking-widest border-0",
                              activity.status === "Failed"
                                ? "bg-destructive/10 text-destructive"
                                : "bg-primary/10 text-primary",
                            )}
                          >
                            {formatCurrency(activity.amount, activity.currency)}
                          </Badge>
                        )}
                        {activity.gift_type ? (
                          <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
                            {getGiftTypeIcon(activity.gift_type)}
                            {activity.gift_type}
                          </span>
                        ) : null}
                        {activity.status === "Failed" ? (
                          <Badge className="bg-destructive/10 text-destructive border-0 font-semibold uppercase tracking-widest">
                            Failed
                          </Badge>
                        ) : null}
                      </div>
                      {activity.description ? (
                        <p className="text-sm text-muted-foreground leading-relaxed">
                          {activity.description}
                        </p>
                      ) : null}
                      {activity.note ? (
                        <p className="text-xs text-muted-foreground italic">
                          {activity.note}
                        </p>
                      ) : null}
                    </div>
                    <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground whitespace-nowrap">
                      {activityDay(activity)}
                    </span>
                  </div>
                </motion.div>
              </motion.div>
            ))}
          </AnimatePresence>
        )}
      </div>
    </div>
  );
}
