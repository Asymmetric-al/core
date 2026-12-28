"use client";

import { custodyImageSource } from "@asym/database/media-address";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Calendar } from "@asym/ui/components/shadcn/calendar";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { FieldError } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Meter } from "@asym/ui/components/shadcn/meter";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@asym/ui/components/shadcn/popover";
import {
  LegacyRichTextEditor,
  RichTextViewer,
  isRichText,
  isPostContentEmpty,
  extractPlainText,
} from "@asym/ui/components/shadcn/rich-text-editor";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@asym/ui/components/shadcn/tabs";
import { format } from "date-fns";
import {
  CalendarDays,
  Flag,
  FlagOff,
  ListChecks,
  Lock,
  MessageSquareText,
} from "lucide-react";
import { createContext, useContext, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { ACTIVITY_TYPE_LABELS, CHECK_IN_INTERVAL_DAYS } from "./care-display";
import { LogCareContactDialog } from "./log-care-contact-dialog";
import { MoreCareActions } from "./sealed-care/more-care-actions";
import {
  SEALED_CASES_EXPLANATION,
  SealedCasesSection,
} from "./sealed-care/sealed-cases-section";
import {
  useLogCareActivity,
  useCreateCarePrivateNote,
  useCreateCareThreadPost,
  useCreateOrUpdateCareGoal,
  useSetManualAttentionFlag,
  useUpsertCareRequirement,
} from "../hooks/use-care";
import { isLoggedContact } from "../member-care.derived";

import type { ActivityLogEntry, CarePersonnel } from "../types";
import type {
  useMemberCareHistory,
  MemberCarePrivateNote,
  MemberCareGoal,
  MemberCareRequirement,
} from "@asym/database/hooks";

type ProfileHistory = ReturnType<typeof useMemberCareHistory>;

type MoreState = Pick<
  ProfileHistory["activities"],
  "hasMore" | "loading" | "loadMore" | "error"
>;

function LoadMore({ page, label }: { page?: MoreState; label: string }) {
  if (!page?.hasMore) {
    return null;
  }

  return (
    <div className="flex flex-col items-start gap-2">
      {page.error ? (
        <p role="alert" className="text-sm text-destructive">
          Couldn’t load more {label}. Try again.
        </p>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={page.loading}
        focusableWhenDisabled
        onClick={page.loadMore}
      >
        {page.loading ? "Loading…" : `Load more ${label}`}
      </Button>
    </div>
  );
}

export interface PersonnelProfileProps {
  history?: ProfileHistory;
  partialNeeds?: boolean;
  personnel: CarePersonnel;
  activities: ActivityLogEntry[];
  privateNotes: MemberCarePrivateNote[];
  goals?: MemberCareGoal[];
  requirements?: MemberCareRequirement[];
}

type HealthSignal = {
  key: keyof CarePersonnel["healthSignals"];
  label: string;
};

const HEALTH_SIGNALS: readonly HealthSignal[] = [
  { key: "emotional", label: "Emotional" },
  { key: "spiritual", label: "Spiritual" },
  { key: "physical", label: "Physical" },
  { key: "financial", label: "Financial" },
];

type RequirementInput = Parameters<
  ReturnType<typeof useUpsertCareRequirement>["mutate"]
>[0];

type GoalInput = Parameters<
  ReturnType<typeof useCreateOrUpdateCareGoal>["mutate"]
>[0];

async function runCareAction(
  action: () => Promise<void>,
  { success, failure }: { success: string; failure: string },
): Promise<boolean> {
  try {
    await action();
    toast.success(success);

    return true;
  } catch {
    toast.error(failure);

    return false;
  }
}

type ProfileEditor = React.ComponentType<
  React.ComponentProps<typeof LegacyRichTextEditor>
>;

export const CareTextDisplay = createContext(
  (props: React.ComponentProps<typeof RichTextViewer>) => (
    <RichTextViewer {...props} />
  ),
);

function CareViewer(props: React.ComponentProps<typeof RichTextViewer>) {
  return useContext(CareTextDisplay)(props);
}

export function ProfileActions({
  setManualAttention,
  log,
  personnel,
}: {
  personnel: CarePersonnel;
  setManualAttention: Pick<
    ReturnType<typeof useSetManualAttentionFlag>,
    "mutateAsync" | "isPending"
  >;
  log: React.ComponentProps<typeof LogCareContactDialog>["log"];
}) {
  const flagged = Boolean(personnel.manualAttention);

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={setManualAttention.isPending}
        onClick={() => {
          runCareAction(
            async () => {
              await setManualAttention.mutateAsync({
                personnelId: personnel.id,
                manualAttention: !flagged,
              });
            },
            {
              success: flagged
                ? "Attention flag cleared"
                : "Flagged for attention",
              failure: "The flag could not be updated. Try again.",
            },
          ).catch(globalThis.reportError);
        }}
      >
        {flagged ? <FlagOff aria-hidden="true" /> : <Flag aria-hidden="true" />}
        {flagged ? "Clear attention flag" : "Flag for attention"}
      </Button>
      <LogCareContactDialog personnel={personnel} log={log} />
    </>
  );
}

export function PersonnelProfileActions({
  personnel,
}: {
  personnel: CarePersonnel;
}) {
  const setManualAttention = useSetManualAttentionFlag();
  const log = useLogCareActivity();

  return (
    <>
      <ProfileActions
        personnel={personnel}
        setManualAttention={setManualAttention}
        log={log}
      />
      <MoreCareActions personnelId={personnel.id} />
    </>
  );
}

function ProfileCard({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 id={headingId}>{title}</h2>
          </CardTitle>
          {description ? (
            <CardDescription>{description}</CardDescription>
          ) : null}
          {action}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </section>
  );
}

type CareContentNode = {
  text?: string;
  type?: string;
  attrs?: { src?: unknown };
  content?: CareContentNode[];
};

const careContentNode: z.ZodType<CareContentNode> = z.lazy(() =>
  z.object({
    text: z.string().optional().catch(undefined),
    type: z.string().optional().catch(undefined),
    attrs: z.object({ src: z.unknown() }).optional().catch(undefined),
    content: z.array(careContentNode).optional().catch(undefined),
  }),
);

const HTML_ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
]);

function decodeHtmlEntities(value: string): string {
  return value.replaceAll(
    /&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,
    (entity, code: string) => {
      if (!code.startsWith("#")) {
        return HTML_ENTITIES.get(code.toLowerCase()) ?? entity;
      }

      const point =
        code[1]?.toLowerCase() === "x"
          ? Number.parseInt(code.slice(2), 16)
          : Number(code.slice(1));

      return point > 0 && point <= 0x10_ff_ff
        ? String.fromCodePoint(point)
        : "\uFFFD";
    },
  );
}

const HTML_IMG_SRC_PATTERN =
  /<(?:img|image)(?:[\s/]+(?:[^\s>='"/]+(?:\s*=\s*(?:(?:"[^"]*"|'[^']*')[\s/]*|[^\s>"']+[\s/]+)|[\s/]+))*)src\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

function hasCustodyImageHtml(value: string): boolean {
  if (!value || isRichText(value)) {
    return false;
  }

  for (const match of value.matchAll(HTML_IMG_SRC_PATTERN)) {
    const rawSrc = match[1] ?? match[2];

    if (rawSrc && custodyImageSource(decodeHtmlEntities(rawSrc)) !== null) {
      return true;
    }
  }

  return false;
}

function hasCustodyImageNode(node: CareContentNode): boolean {
  if (node.type === "image" && custodyImageSource(node.attrs?.src) !== null) {
    return true;
  }

  return (node.content ?? []).some(hasCustodyImageNode);
}

function hasCustodyImage(value: string): boolean {
  if (!value) {
    return false;
  }

  if (isRichText(value)) {
    try {
      return hasCustodyImageNode(careContentNode.parse(JSON.parse(value)));
    } catch {
      return false;
    }
  }

  return hasCustodyImageHtml(value);
}

function plainText(value: string) {
  if (!isRichText(value)) {
    // Legacy editor HTML coexists with literal notes, including angle brackets.
    if (
      !/<\/?(?:p|div|span|br|strong|em|b|i|u|s|a|ul|ol|li|blockquote|h[1-6]|pre|code|script|style)\b[^>]*>|<(?:img)\s+[^>]*\b(?:src|srcset)\s*=|<\/img\s*>/i.test(
        value,
      )
    ) {
      return value;
    }

    const text = extractPlainText(
      value
        .replaceAll(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
        .replaceAll(
          /<br\s*\/?\s*>|<\/(?:p|div|li|blockquote|h[1-6]|pre)\s*>/gi,
          "\n",
        ),
    );

    return decodeHtmlEntities(text).trim();
  }

  const readNode = (node: CareContentNode): string => {
    if (node.type === "text") {
      return node.text ?? "";
    }

    if (node.type === "hardBreak") {
      return "\n";
    }

    const text = (node.content ?? []).map(readNode).join("");

    return ["paragraph", "heading", "listItem"].includes(node.type ?? "")
      ? `${text}\n`
      : text;
  };

  try {
    return readNode(careContentNode.parse(JSON.parse(value))).trim();
  } catch {
    return "Content could not be displayed.";
  }
}

/** Entry dates in the viewer's locale, as elsewhere in Mission Control. */
const ENTRY_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

function useEntryDate() {
  const { formatDateTime } = useLocaleFormat();

  return (value: string) => formatDateTime(value, ENTRY_DATE_OPTIONS);
}

function ActivityTimeline({
  activities,
  emptyText,
  rich = false,
}: {
  activities: ActivityLogEntry[];
  emptyText: string;
  /** Show the full formatted entry (the care thread) instead of its text. */
  rich?: boolean;
}) {
  const entryDate = useEntryDate();

  if (activities.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyText}</p>;
  }

  return (
    <ol className="flex flex-col gap-4">
      {[...activities]
        .sort((a, b) =>
          rich
            ? Date.parse(a.date) - Date.parse(b.date)
            : Date.parse(b.date) - Date.parse(a.date),
        )
        .map((activity) => (
          <li key={activity.id} className="flex gap-3">
            <MessageSquareText
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-x-3">
                <p className="text-sm font-medium">
                  {ACTIVITY_TYPE_LABELS[activity.type]}
                </p>
                <p className="text-xs text-muted-foreground">
                  {activity.authorName} · {entryDate(activity.date)}
                </p>
              </div>
              {(rich && isRichText(activity.content)) ||
              hasCustodyImage(activity.content) ? (
                <CareViewer
                  value={activity.content}
                  size="sm"
                  imagePolicy="care"
                />
              ) : (
                <p className="whitespace-pre-line text-sm text-muted-foreground">
                  {plainText(activity.content)}
                </p>
              )}
            </div>
          </li>
        ))}
    </ol>
  );
}

function OverviewTab({
  partialNeeds,
  personnel,
  activities,
}: {
  personnel: CarePersonnel;
  partialNeeds?: boolean;
  activities: ActivityLogEntry[];
}) {
  const matchesDefault = HEALTH_SIGNALS.every(
    ({ key }) => personnel.healthSignals[key] === 50,
  );

  let description = "Wellbeing scores out\u00A0of\u00A0100.";

  if (matchesDefault) {
    description =
      "All four values match the default of 50 out of 100. This record can’t confirm an assessment.";
  } else if (
    HEALTH_SIGNALS.every(({ key }) => personnel.healthSignals[key] === null)
  ) {
    description = "No wellbeing assessment has been recorded.";
  }

  return (
    <TabsContent value="overview" className="flex flex-col gap-6">
      <div className="grid gap-6 md:grid-cols-2">
        <ProfileCard title="Health signals" description={description}>
          <ul className="flex flex-col gap-4">
            {HEALTH_SIGNALS.map(({ key, label }) => {
              const value = personnel.healthSignals[key];

              return (
                <li key={key} className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-sm">
                    <span>{label}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {value ?? "Not assessed"}
                    </span>
                  </div>
                  {/* A measurement on a 0–100 scale, not a task's progress. */}
                  {value === null || matchesDefault ? null : (
                    <Meter
                      value={value}
                      aria-label={`${label} health`}
                      getAriaValueText={() => `${value} out of 100`}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </ProfileCard>
        <ProfileCard
          title="Open care needs"
          description={
            partialNeeds
              ? "Showing recently updated items. See Care plan for all goals and schedules."
              : "What the care team is following up on."
          }
        >
          {personnel.careGaps.length === 0 && !partialNeeds ? (
            <p className="text-sm text-muted-foreground">No open care needs.</p>
          ) : null}
          {personnel.careGaps.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {personnel.careGaps.map((gap, index) => (
                <li key={index} className="flex items-start gap-2 text-sm">
                  <ListChecks
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  />
                  {gap}
                </li>
              ))}
            </ul>
          ) : null}
        </ProfileCard>
      </div>
      <ProfileCard
        title="Recent activity"
        description="The last five calls, visits and notes."
      >
        <ActivityTimeline
          activities={[...activities]
            .filter(isLoggedContact)
            .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
            .slice(0, 5)}
          emptyText="No care activity has been logged yet."
        />
      </ProfileCard>
    </TabsContent>
  );
}

function CareThreadTab({
  more,
  RichTextEditor,
  createThreadPost,
  personnel,
  activities,
}: {
  more?: MoreState;
  RichTextEditor: ProfileEditor;
  createThreadPost: Pick<
    ReturnType<typeof useCreateCareThreadPost>,
    "mutateAsync" | "isPending"
  >;
  personnel: CarePersonnel;
  activities: ActivityLogEntry[];
}) {
  const [draft, setDraft] = useState("");

  const postUpdate = async () => {
    if (createThreadPost.isPending || isPostContentEmpty(draft)) {
      return;
    }

    const posted = await runCareAction(
      async () => {
        await createThreadPost.mutateAsync({
          personnelId: personnel.id,
          content: draft,
        });
      },
      {
        success: "Update posted",
        failure: "The update could not be posted. Try again.",
      },
    );

    if (posted) {
      setDraft("");
    }
  };

  return (
    <TabsContent value="care-thread">
      <ProfileCard
        title="Care thread"
        description={`Shared updates about ${personnel.name} for the care team.`}
      >
        <div className="flex flex-col gap-6">
          <LoadMore page={more} label="thread updates" />
          <ActivityTimeline
            rich
            activities={activities.filter(
              (activity) => activity.kind === "thread",
            )}
            emptyText="No updates yet. Post the first one below."
          />
          <div className="flex flex-col gap-3 rounded-lg border p-3">
            <RichTextEditor
              aria-label="Care thread update"
              readOnly={createThreadPost.isPending}
              imagePurpose="care-thread"
              value={draft}
              onChange={setDraft}
              placeholder="Post an update to the care thread…"
            />
            <p className="text-sm text-muted-foreground">
              Shared with the care team. To record a call or visit, use Log
              contact.
            </p>
            <div className="flex justify-end">
              <Button
                size="sm"
                disabled={
                  createThreadPost.isPending || isPostContentEmpty(draft)
                }
                onClick={() => {
                  postUpdate().catch(globalThis.reportError);
                }}
              >
                {createThreadPost.isPending ? "Posting…" : "Post update"}
              </Button>
            </div>
          </div>
        </div>
      </ProfileCard>
    </TabsContent>
  );
}

const RHYTHM_ACTIVITY_LABELS = {
  "Check-in": "Check-in",
  "Video Call": "Video call",
  "In-Person Visit": "In-person visit",
  "Pastoral Note": "Pastoral note",
} as const;

type RhythmActivity = keyof typeof RHYTHM_ACTIVITY_LABELS;

export function CareRhythmForm({
  upsertRequirement,
  personnelId,
  requirements,
}: {
  upsertRequirement: Pick<
    ReturnType<typeof useUpsertCareRequirement>,
    "mutateAsync" | "isPending"
  >;
  personnelId: string;
  requirements: MemberCareRequirement[];
}) {
  const fieldId = useId();

  const initial = requirements.find(
    (requirement) => requirement.activityType === "Check-in",
  );

  const [activity, setActivity] = useState<RhythmActivity>("Check-in");

  const [days, setDays] = useState(
    String(initial?.intervalDays ?? CHECK_IN_INTERVAL_DAYS),
  );

  const [note, setNote] = useState(initial?.notes ?? "");
  const [daysChecked, setDaysChecked] = useState(false);
  const daysRef = useRef<HTMLInputElement>(null);

  const existing = requirements.find(
    (requirement) => requirement.activityType === activity,
  );

  const interval = Number(days);
  const valid = Number.isInteger(interval) && interval > 0;
  const showDaysError = daysChecked && !valid;
  const daysErrorId = `${fieldId}-days-error`;

  const scheduleLabel = existing ? "Update schedule" : "Add schedule";

  const saveSchedule = async () => {
    if (upsertRequirement.isPending) {
      return;
    }

    if (!valid) {
      setDaysChecked(true);
      daysRef.current?.focus();

      return;
    }

    const requirement: RequirementInput = {
      personnelId,
      activityType: activity,
      intervalDays: interval,
      notes: note.trim(),
    };

    if (existing) {
      requirement.id = existing.id;
    }

    await runCareAction(
      async () => {
        await upsertRequirement.mutateAsync(requirement);
      },
      {
        success: "Contact schedule saved",
        failure: "The contact schedule could not be saved. Try again.",
      },
    );
  };

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        saveSchedule().catch(globalThis.reportError);
      }}
    >
      <p className="text-sm font-medium">
        {existing ? "Update a contact schedule" : "Add a contact schedule"}
      </p>
      {existing ? (
        <p className="text-sm text-muted-foreground">
          This replaces the saved {ACTIVITY_TYPE_LABELS[activity].toLowerCase()}{" "}
          interval.
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={`${fieldId}-activity`}
            className="text-xs text-muted-foreground"
          >
            Contact
          </label>
          <Select<RhythmActivity>
            items={RHYTHM_ACTIVITY_LABELS}
            value={activity}
            onValueChange={(value) => {
              if (!value) {
                return;
              }

              setActivity(value);

              const saved = requirements.find(
                (requirement) => requirement.activityType === value,
              );

              setDays(String(saved?.intervalDays ?? CHECK_IN_INTERVAL_DAYS));
              setNote(saved?.notes ?? "");
            }}
          >
            <SelectTrigger id={`${fieldId}-activity`} aria-label="Contact">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(RHYTHM_ACTIVITY_LABELS).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={`${fieldId}-days`}
            className="text-xs text-muted-foreground"
          >
            Every (days)
          </label>
          <Input
            ref={daysRef}
            id={`${fieldId}-days`}
            type="number"
            min={1}
            inputMode="numeric"
            value={days}
            onChange={(event) => setDays(event.target.value)}
            onBlur={() => setDaysChecked(true)}
            aria-invalid={showDaysError || undefined}
            aria-describedby={showDaysError ? daysErrorId : undefined}
          />
          {showDaysError ? (
            <FieldError id={daysErrorId}>
              Enter a whole number of days, 1 or more.
            </FieldError>
          ) : null}
        </div>
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={`${fieldId}-note`}
            className="text-xs text-muted-foreground"
          >
            Note (optional)
          </label>
          <Input
            id={`${fieldId}-note`}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="For example: while on home assignment"
          />
        </div>
      </div>
      <Button
        type="submit"
        variant="outline"
        className="self-start"
        disabled={upsertRequirement.isPending}
      >
        {upsertRequirement.isPending ? "Saving…" : scheduleLabel}
      </Button>
    </form>
  );
}

function ConnectedRhythm(
  props: Omit<React.ComponentProps<typeof CareRhythmForm>, "upsertRequirement">,
) {
  const upsertRequirement = useUpsertCareRequirement();

  return <CareRhythmForm {...props} upsertRequirement={upsertRequirement} />;
}

function goalStatusLabel(status: MemberCareGoal["status"]): string {
  if (status === "completed") {
    return "Completed";
  }

  return status === "active" ? "Active" : "Pending";
}

function CarePlanTab({
  history,
  Rhythm,
  upsertCareGoal,
  personnel,
  goals,
  requirements,
}: {
  history?: ProfileHistory;
  Rhythm: typeof ConnectedRhythm;
  upsertCareGoal: Pick<
    ReturnType<typeof useCreateOrUpdateCareGoal>,
    "mutateAsync" | "isPending"
  >;
  personnel: CarePersonnel;
  goals: MemberCareGoal[];
  requirements: MemberCareRequirement[];
}) {
  const goalFieldId = useId();
  const [goal, setGoal] = useState("");
  const [targetDate, setTargetDate] = useState<Date>();
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const { formatDate } = useLocaleFormat();

  const addGoal = async () => {
    if (!goal.trim() || upsertCareGoal.isPending) {
      return;
    }

    const newGoal: GoalInput = {
      personnelId: personnel.id,
      title: goal.trim(),
      status: "active",
    };

    if (targetDate) {
      newGoal.targetDate = format(targetDate, "yyyy-MM-dd");
    }

    const saved = await runCareAction(
      async () => {
        await upsertCareGoal.mutateAsync(newGoal);
      },
      {
        success: "Care goal added",
        failure: "The goal could not be saved. Try again.",
      },
    );

    if (saved) {
      setGoal("");
      setTargetDate(undefined);
    }
  };

  return (
    <TabsContent value="care-plan">
      <ProfileCard
        title="Care plan"
        description="Goals and contact schedules the care team is working on."
      >
        <div className="flex flex-col gap-6">
          {goals.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No care goals yet. Add a goal when the team agrees on a next step.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {[...goals]
                .sort(
                  (first, second) =>
                    Number(first.status === "completed") -
                    Number(second.status === "completed"),
                )
                .map((savedGoal, index) => (
                  <li
                    key={savedGoal.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm"
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <span
                        id={`${goalFieldId}-title-${index}`}
                        className="font-medium"
                      >
                        {savedGoal.title}
                      </span>
                      <span className="text-muted-foreground">
                        {goalStatusLabel(savedGoal.status)}
                        {savedGoal.targetDate
                          ? ` · Target ${formatDate(savedGoal.targetDate)}`
                          : ""}
                      </span>
                    </div>
                    <Button
                      id={`${goalFieldId}-action-${index}`}
                      size="sm"
                      variant="outline"
                      aria-labelledby={`${goalFieldId}-action-${index} ${goalFieldId}-title-${index}`}
                      disabled={upsertCareGoal.isPending}
                      focusableWhenDisabled
                      onClick={() => {
                        runCareAction(
                          async () => {
                            await upsertCareGoal.mutateAsync({
                              personnelId: personnel.id,
                              id: savedGoal.id,
                              title: savedGoal.title,
                              status:
                                savedGoal.status === "completed"
                                  ? "active"
                                  : "completed",
                              targetDate: savedGoal.targetDate,
                            });
                          },
                          {
                            success:
                              savedGoal.status === "completed"
                                ? "Goal reopened"
                                : "Goal completed",
                            failure:
                              "The goal could not be updated. Try again.",
                          },
                        ).catch(globalThis.reportError);
                      }}
                    >
                      {savedGoal.status === "completed"
                        ? "Reopen"
                        : "Mark done"}
                    </Button>
                  </li>
                ))}
            </ul>
          )}
          <LoadMore page={history?.goals} label="goals" />
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              addGoal().catch(globalThis.reportError);
            }}
          >
            <div className="flex flex-col gap-1.5">
              <label htmlFor={goalFieldId} className="text-sm font-medium">
                Add a goal
              </label>
              <Input
                id={goalFieldId}
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
                placeholder="For example: monthly video call through March"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${goalFieldId}-target`} className="text-sm">
                Target date (optional)
              </label>
              <Popover open={datePickerOpen} onOpenChange={setDatePickerOpen}>
                <PopoverTrigger
                  id={`${goalFieldId}-target`}
                  render={
                    <Button type="button" variant="outline">
                      <CalendarDays aria-hidden="true" />
                      {targetDate ? formatDate(targetDate) : "Select date"}
                    </Button>
                  }
                />
                <PopoverContent align="start" className="w-auto">
                  <PopoverTitle className="sr-only">Target date</PopoverTitle>
                  <Calendar
                    mode="single"
                    selected={targetDate}
                    defaultMonth={targetDate}
                    onSelect={(date) => {
                      setTargetDate(date);
                      setDatePickerOpen(false);
                    }}
                    autoFocus
                  />
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setTargetDate(undefined);
                        setDatePickerOpen(false);
                      }}
                    >
                      Clear date
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            </div>
            <Button
              type="submit"
              variant="outline"
              className="self-start"
              disabled={upsertCareGoal.isPending || !goal.trim()}
            >
              {upsertCareGoal.isPending ? "Saving…" : "Add goal"}
            </Button>
          </form>
          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-medium">Contact schedules</h3>
            {requirements.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No saved contact schedules. Follow-up is due after more than{" "}
                {CHECK_IN_INTERVAL_DAYS} days without contact, or when no
                contact is recorded.
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {requirements.map((requirement) => (
                  <li key={requirement.id} className="text-sm">
                    {ACTIVITY_TYPE_LABELS[requirement.activityType]} · Every{" "}
                    {requirement.intervalDays} days
                    {requirement.notes ? ` · ${requirement.notes}` : ""}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {history?.requirements.hasMore ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-muted-foreground">
                Load all schedules to add or update one.
              </p>
              <LoadMore page={history.requirements} label="schedules" />
            </div>
          ) : (
            <Rhythm
              key={requirements
                .map(
                  (requirement) =>
                    `${requirement.id}:${requirement.intervalDays}:${requirement.notes}`,
                )
                .join("|")}
              personnelId={personnel.id}
              requirements={requirements}
            />
          )}
        </div>
      </ProfileCard>
    </TabsContent>
  );
}

function ActivityTab({
  activities,
  more,
}: {
  activities: ActivityLogEntry[];
  more?: MoreState;
}) {
  return (
    <TabsContent value="activity">
      <ProfileCard
        title="Activity"
        description="Calls, visits and notes, newest first."
      >
        <ActivityTimeline
          activities={activities.filter(isLoggedContact)}
          emptyText="No care activity has been logged yet."
        />
        <LoadMore page={more} label="activity" />
      </ProfileCard>
    </TabsContent>
  );
}

function PrivateNotesTab({
  more,
  RichTextEditor,
  createPrivateNote,
  personnelId,
  privateNotes,
}: {
  more?: MoreState;
  RichTextEditor: ProfileEditor;
  createPrivateNote: Pick<
    ReturnType<typeof useCreateCarePrivateNote>,
    "mutateAsync" | "isPending"
  >;
  personnelId: string;
  privateNotes: MemberCarePrivateNote[];
}) {
  const [draft, setDraft] = useState("");
  const entryDate = useEntryDate();

  const saveNote = async () => {
    if (createPrivateNote.isPending || isPostContentEmpty(draft)) {
      return;
    }

    const saved = await runCareAction(
      async () => {
        await createPrivateNote.mutateAsync({
          personnelId,
          content: draft,
        });
      },
      {
        success: "Private note saved",
        failure: "The note could not be saved. Try again.",
      },
    );

    if (saved) {
      setDraft("");
    }
  };

  return (
    <TabsContent value="secure-notes">
      <ProfileCard
        title="Private notes"
        description="Visible only to you and platform super admins."
      >
        <div className="flex flex-col gap-6">
          <Alert>
            <Lock aria-hidden="true" />
            <AlertTitle>For internal ministry use</AlertTitle>
            <AlertDescription>
              Do not store regulated or legally protected information unless
              your organization has approved it.
            </AlertDescription>
          </Alert>
          {privateNotes.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No private notes yet.
            </p>
          ) : (
            <ol className="flex flex-col gap-4">
              {privateNotes.map((note) => (
                <li key={note.id} className="flex flex-col gap-1">
                  <p className="text-xs text-muted-foreground">
                    {note.authorName} · {entryDate(note.date)}
                  </p>
                  <div className="text-sm">
                    {isRichText(note.content) ||
                    hasCustodyImageHtml(note.content) ? (
                      <CareViewer
                        value={note.content}
                        size="sm"
                        imagePolicy="care"
                      />
                    ) : (
                      <p className="whitespace-pre-line">
                        {plainText(note.content)}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
          <LoadMore page={more} label="private notes" />
          <div className="flex flex-col gap-3 rounded-lg border p-3">
            <RichTextEditor
              aria-label="Private care note"
              readOnly={createPrivateNote.isPending}
              imagePurpose="care-note"
              value={draft}
              onChange={setDraft}
              placeholder="Write a private note…"
            />
            <div className="flex justify-end">
              <Button
                size="sm"
                disabled={
                  createPrivateNote.isPending || isPostContentEmpty(draft)
                }
                onClick={() => {
                  saveNote().catch(globalThis.reportError);
                }}
              >
                {createPrivateNote.isPending ? "Saving…" : "Save note"}
              </Button>
            </div>
          </div>
        </div>
      </ProfileCard>
    </TabsContent>
  );
}

const PROFILE_TABS = [
  { value: "overview", label: "Overview" },
  { value: "care-thread", label: "Care thread" },
  { value: "care-plan", label: "Care plan" },
  { value: "activity", label: "Activity" },
  { value: "secure-notes", label: "Private notes" },
  { value: "sealed-cases", label: "Sealed cases" },
] as const;

type ProfileTab = (typeof PROFILE_TABS)[number]["value"];

function isProfileTab(value: unknown): value is ProfileTab {
  return PROFILE_TABS.some((tab) => tab.value === value);
}

const NO_GOALS: MemberCareGoal[] = [];

const NO_REQUIREMENTS: MemberCareRequirement[] = [];

export function ProfileWorkspace({
  history,
  partialNeeds,
  RichTextEditor = LegacyRichTextEditor,
  createThreadPost,
  createPrivateNote,
  upsertCareGoal,
  Rhythm,
  SealedCases,
  personnel,
  activities,
  privateNotes,
  goals = NO_GOALS,
  requirements = NO_REQUIREMENTS,
}: PersonnelProfileProps & {
  RichTextEditor?: ProfileEditor;
  createThreadPost: React.ComponentProps<
    typeof CareThreadTab
  >["createThreadPost"];
  createPrivateNote: React.ComponentProps<
    typeof PrivateNotesTab
  >["createPrivateNote"];
  upsertCareGoal: React.ComponentProps<typeof CarePlanTab>["upsertCareGoal"];
  Rhythm: typeof ConnectedRhythm;
  SealedCases: typeof SealedCasesSection;
}) {
  const [tab, setTab] = useState<ProfileTab>("overview");

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        if (isProfileTab(next)) {
          setTab(next);
        }
      }}
      className="flex flex-col gap-6"
    >
      <div className="sm:hidden">
        <Select<ProfileTab>
          items={PROFILE_TABS}
          value={tab}
          onValueChange={(next) => {
            if (next) {
              setTab(next);
            }
          }}
        >
          <SelectTrigger aria-label="Profile section">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PROFILE_TABS.map((entry) => (
              <SelectItem key={entry.value} value={entry.value}>
                {entry.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="hidden overflow-x-auto sm:block">
        <TabsList aria-label="Care profile" variant="line">
          {PROFILE_TABS.map((entry) => (
            <TabsTrigger key={entry.value} value={entry.value}>
              {entry.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <OverviewTab
        personnel={personnel}
        activities={activities}
        partialNeeds={partialNeeds}
      />
      <CareThreadTab
        more={history?.thread}
        RichTextEditor={RichTextEditor}
        createThreadPost={createThreadPost}
        personnel={personnel}
        activities={activities}
      />
      <CarePlanTab
        history={history}
        Rhythm={Rhythm}
        upsertCareGoal={upsertCareGoal}
        personnel={personnel}
        goals={goals}
        requirements={requirements}
      />
      <ActivityTab activities={activities} more={history?.activities} />
      <PrivateNotesTab
        more={history?.privateNotes}
        RichTextEditor={RichTextEditor}
        createPrivateNote={createPrivateNote}
        personnelId={personnel.id}
        privateNotes={privateNotes}
      />
      <TabsContent value="sealed-cases">
        <ProfileCard
          title="Sealed cases"
          description={SEALED_CASES_EXPLANATION}
        >
          <SealedCases personnelId={personnel.id} />
        </ProfileCard>
      </TabsContent>
    </Tabs>
  );
}

export function PersonnelProfile(props: PersonnelProfileProps) {
  const createThreadPost = useCreateCareThreadPost();
  const upsertCareGoal = useCreateOrUpdateCareGoal();
  const createPrivateNote = useCreateCarePrivateNote();

  return (
    <ProfileWorkspace
      {...props}
      createThreadPost={createThreadPost}
      createPrivateNote={createPrivateNote}
      upsertCareGoal={upsertCareGoal}
      Rhythm={ConnectedRhythm}
      SealedCases={SealedCasesSection}
    />
  );
}
