"use client";

import { UNKNOWN_ANSWER_MESSAGE } from "@asym/database/command-keys";
import type { CommandAttempt } from "@asym/database/command-keys";
import { isWorkerRecordNotSetUpError } from "@asym/database/worker-record-state";
import { useAuth } from "@asym/lib/hooks";
import { recoverTaskCommand } from "@asym/lib/hooks/use-task-recovery";
import { useAsymForm } from "@asym/ui/components/primitives/tanstack-form";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Calendar } from "@asym/ui/components/shadcn/calendar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@asym/ui/components/shadcn/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectControlLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { cn } from "@asym/ui/lib/utils";
import { format } from "date-fns";
import {
  CalendarIcon,
  CheckSquare,
  Flag,
  Heart,
  Loader2,
  Mail,
  Phone,
  TriangleAlert,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import {
  listMissionaryTaskPartners,
  readSavedTask,
  saveMissionaryTask,
  TaskRouteRefusedError,
} from "./task-api";
import {
  createInitialTaskFormValues,
  taskSchema,
  toMissionaryTaskPayload,
} from "./task-form-model";
import { TaskPartnerSelect } from "./task-partner-select";
import { useParkedSubmit } from "../hooks/use-parked-submit";

import type { TaskPartner } from "./task-partner-select";
import type { Task, TaskPriority, TaskStatus, TaskType } from "../types";

const TASK_TYPES: {
  color: string;
  icon: React.ElementType;
  label: string;
  value: TaskType;
}[] = [
  {
    value: "call",
    label: "Call",
    icon: Phone,
    color: "text-info bg-info/10",
  },
  {
    value: "email",
    label: "Email",
    icon: Mail,
    color: "text-info bg-info/10",
  },
  {
    value: "to_do",
    label: "To-do",
    icon: CheckSquare,
    color: "text-muted-foreground bg-muted",
  },
  {
    value: "follow_up",
    label: "Follow Up",
    icon: UserPlus,
    color: "text-warning bg-warning/10",
  },
  {
    value: "thank_you",
    label: "Thank You",
    icon: Heart,
    color: "text-success bg-success/10",
  },
  {
    value: "meeting",
    label: "Meeting",
    icon: Users,
    color: "text-info bg-info/10",
  },
];

const TASK_STATUSES: { label: string; value: TaskStatus }[] = [
  { value: "not_started", label: "Not started" },
  { value: "in_progress", label: "In progress" },
  { value: "waiting", label: "Waiting" },
  { value: "completed", label: "Completed" },
  { value: "deferred", label: "Deferred" },
];

const TASK_PRIORITIES: {
  color: string;
  label: string;
  value: TaskPriority;
}[] = [
  { value: "none", label: "None", color: "text-muted-foreground" },
  { value: "low", label: "Low", color: "text-info" },
  { value: "medium", label: "Medium", color: "text-warning" },
  { value: "high", label: "High", color: "text-destructive" },
];

const EARLIER_SAVED_MESSAGE =
  "Your first version of this task was saved. Save again to change it to what you typed.";

const EARLIER_SAVED_UNREAD_MESSAGE =
  "Your first version of this task was saved, but not what you changed after it. Open the task from the list to change it.";

const DELETED_SINCE_MESSAGE =
  "This task was saved, and has been deleted since.";

const PAGE_OUT_OF_DATE: ReadonlySet<string> = new Set([
  "idempotency_key_required",
  "expected_version_required",
]);

export interface TaskDialogProps {
  task?: Task | null;
  defaultDonorId?: string | null;
  initialStatus?: TaskStatus;
  onSuccess?: (task: Task) => void;
  onClose?: () => void;
  onNotSetUp?: () => void;
  onOutOfDate?: () => void;
  trigger?: React.ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  finalFocus?: React.ComponentProps<typeof DialogContent>["finalFocus"];
}

function useMissionaryTaskForm(options: {
  defaultDonorId?: string | null;
  initialStatus?: TaskStatus;
  onClose?: () => void;
  onSuccess?: (task: Task) => void;
  onNotSetUp?: () => void;
  onOutOfDate?: () => void;
  onChangedMeanwhile: (newest: Task | null) => void;
  onFoundSaved: (stored: Task) => void;
  onSaved: () => void;
  attemptRef: React.RefObject<CommandAttempt | null>;
  profileId?: string;
  setOpen?: (open: boolean) => void;
  task?: Task | null;
}) {
  const {
    defaultDonorId,
    initialStatus,
    onClose,
    onSuccess,
    onNotSetUp,
    onOutOfDate,
    onChangedMeanwhile,
    onFoundSaved,
    onSaved,
    attemptRef,
    profileId,
    setOpen,
    task,
  } = options;

  const close = () => {
    onSaved();
    setOpen?.(false);
  };

  const takeUpSaved = async (key: string, resetForm: () => void) => {
    const saved = await readSavedTask(key);

    if (attemptRef.current?.key !== key) {
      toast.warning(EARLIER_SAVED_UNREAD_MESSAGE, { duration: 15_000 });
      onOutOfDate?.();

      return;
    }

    attemptRef.current = null;

    if (saved?.task) {
      onFoundSaved(saved.task);
      toast.warning(EARLIER_SAVED_MESSAGE);
      onOutOfDate?.();

      return;
    }

    if (saved) {
      toast.error(DELETED_SINCE_MESSAGE);
    } else {
      toast.warning(EARLIER_SAVED_UNREAD_MESSAGE, { duration: 15_000 });
    }

    resetForm();
    close();
    onOutOfDate?.();
    onClose?.();
  };

  return useAsymForm({
    defaultValues: createInitialTaskFormValues({
      task,
      defaultDonorId,
      initialStatus,
    }),
    validators: {
      onChange: taskSchema,
    },
    onSubmit: async ({ value, formApi }) => {
      if (!profileId) {
        toast.error("Not authenticated");

        return;
      }

      const attempt = attemptRef.current ?? {
        key: crypto.randomUUID(),
        unsure: false,
      };

      attemptRef.current = attempt;
      const isClosed = () => attemptRef.current?.key !== attempt.key;

      try {
        const opened = task ? createInitialTaskFormValues({ task }) : null;

        // The task routes take the missionary and the tenant from the
        // request's resolved assignment, never from the body (WP2b,
        // AL-2675). They store these fields; `missionary_tasks` has no
        // notes, reminder or auto-generation column.
        const result = await saveMissionaryTask(
          task ?? null,
          toMissionaryTaskPayload({ values: value, opened }),
          attempt,
        );

        if (result) {
          toast.success(
            task ? "Task updated successfully" : "Task created successfully",
          );
        } else {
          toast.error(DELETED_SINCE_MESSAGE);
        }

        if (isClosed()) {
          if (result) {
            onSuccess?.(result);
          } else {
            onOutOfDate?.();
          }

          return;
        }

        attemptRef.current = null;
        formApi.reset(
          task
            ? value
            : createInitialTaskFormValues({
                task,
                defaultDonorId,
                initialStatus,
              }),
        );
        close();

        if (result) {
          onSuccess?.(result);
        } else {
          onOutOfDate?.();
        }

        onClose?.();
      } catch (error: unknown) {
        const isRefusal = error instanceof TaskRouteRefusedError;
        console.error(
          "Error saving task:",
          isRefusal
            ? { status: error.status, code: error.code }
            : { name: error instanceof Error ? error.name : "unknown" },
        );

        const newest =
          isRefusal && error.code === "task_changed" ? error.newest : null;

        const isUnanswered = !isRefusal || !error.settled;
        const closed = isClosed();

        const meetsSaved =
          !task && isRefusal && error.code === "idempotency_conflict";

        if (!closed) {
          attemptRef.current =
            isUnanswered || meetsSaved
              ? { key: attempt.key, unsure: true }
              : null;
          onChangedMeanwhile(newest);
        }

        if (onNotSetUp && isWorkerRecordNotSetUpError(error)) {
          onNotSetUp();

          return;
        }

        if (closed && isUnanswered) {
          await recoverTaskCommand(attempt.key);
          onOutOfDate?.();

          return;
        }

        if (!closed && meetsSaved) {
          await takeUpSaved(attempt.key, () => formApi.reset());

          return;
        }

        if (!isRefusal) {
          toast.error(UNKNOWN_ANSWER_MESSAGE);
          onOutOfDate?.();

          return;
        }

        if (closed || !newest) {
          toast.error(error.message);
        }

        if (
          error.status === 404 ||
          error.status >= 409 ||
          (error.code !== undefined && PAGE_OUT_OF_DATE.has(error.code))
        ) {
          onOutOfDate?.();
        }
      }
    },
  });
}

type MissionaryTaskFormApi = ReturnType<typeof useMissionaryTaskForm>;

function TaskTitleField({ form }: { form: MissionaryTaskFormApi }) {
  return (
    <form.AppField name="title">
      {(field) => (
        <field.TextField label="Title *" placeholder="e.g., Send a thank-you" />
      )}
    </form.AppField>
  );
}

function TaskTypeSelectField({ form }: { form: MissionaryTaskFormApi }) {
  return (
    <form.Field name="task_type">
      {(field) => {
        const selectedTaskType = TASK_TYPES.find(
          (taskType) => taskType.value === field.state.value,
        );

        return (
          <div className="grid gap-2">
            <Select
              items={TASK_TYPES}
              onOpenChange={(open) => {
                if (!open) {
                  field.handleBlur();
                }
              }}
              onValueChange={(value) => {
                if (value !== null) {
                  field.handleChange(value);
                }
              }}
              value={field.state.value}
            >
              <SelectControlLabel>Task type</SelectControlLabel>
              <SelectTrigger>
                <SelectValue placeholder="Select type">
                  {selectedTaskType ? (
                    <div className="flex items-center gap-2">
                      <div
                        className={cn(
                          "flex size-6 items-center justify-center rounded-lg",
                          selectedTaskType.color,
                        )}
                      >
                        <selectedTaskType.icon className="size-3.5" />
                      </div>
                      <span>{selectedTaskType.label}</span>
                    </div>
                  ) : null}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {TASK_TYPES.map((taskType) => (
                    <SelectItem key={taskType.value} value={taskType.value}>
                      <div className="flex items-center gap-2">
                        <div
                          className={cn(
                            "flex size-6 items-center justify-center rounded-lg",
                            taskType.color,
                          )}
                        >
                          <taskType.icon className="size-3.5" />
                        </div>
                        <span className="font-medium">{taskType.label}</span>
                      </div>
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        );
      }}
    </form.Field>
  );
}

function PrioritySelectField({ form }: { form: MissionaryTaskFormApi }) {
  return (
    <form.Field name="priority">
      {(field) => (
        <div className="grid gap-2">
          <Select
            items={TASK_PRIORITIES}
            onOpenChange={(open) => {
              if (!open) {
                field.handleBlur();
              }
            }}
            onValueChange={(value) => {
              if (value !== null) {
                field.handleChange(value);
              }
            }}
            value={field.state.value}
          >
            <SelectControlLabel>Priority</SelectControlLabel>
            <SelectTrigger>
              <SelectValue placeholder="Select priority" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {TASK_PRIORITIES.map((priority) => (
                  <SelectItem key={priority.value} value={priority.value}>
                    <div className="flex items-center gap-2">
                      <Flag className={cn("size-4", priority.color)} />
                      <span className="font-medium">{priority.label}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      )}
    </form.Field>
  );
}

function DatePickerField({
  form,
  icon: Icon,
  label,
  name,
  placeholder,
}: {
  form: MissionaryTaskFormApi;
  icon: React.ElementType;
  label: string;
  name: "due_date";
  placeholder: string;
}) {
  const fieldId = React.useId();
  const triggerRef = React.useRef<HTMLButtonElement>(null);

  return (
    <form.Field name={name}>
      {(field) => (
        <Field>
          <FieldLabel id={`${fieldId}-label`} htmlFor={fieldId}>
            {label}
          </FieldLabel>
          <div className="flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1">
              <Popover>
                <PopoverTrigger
                  render={
                    <Button
                      ref={triggerRef}
                      id={fieldId}
                      aria-labelledby={`${fieldId}-label ${fieldId}-value`}
                      type="button"
                      variant="outline"
                      className="w-full"
                    >
                      <Icon aria-hidden data-icon="inline-start" />
                      <span id={`${fieldId}-value`} className="truncate">
                        {field.state.value
                          ? format(field.state.value, "PPP")
                          : placeholder}
                      </span>
                    </Button>
                  }
                />
                <PopoverContent align="start" className="w-auto">
                  <Calendar
                    mode="single"
                    onSelect={(date) => field.handleChange(date ?? null)}
                    selected={field.state.value ?? undefined}
                  />
                </PopoverContent>
              </Popover>
            </div>
            {field.state.value ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Clear ${label.toLowerCase()}`}
                onClick={() => {
                  field.handleChange(null);
                  triggerRef.current?.focus();
                }}
              >
                <X aria-hidden />
              </Button>
            ) : null}
          </div>
        </Field>
      )}
    </form.Field>
  );
}

function StatusSelectField({ form }: { form: MissionaryTaskFormApi }) {
  return (
    <form.Field name="status">
      {(field) => (
        <div className="grid gap-2">
          <Select
            items={TASK_STATUSES}
            onOpenChange={(open) => {
              if (!open) {
                field.handleBlur();
              }
            }}
            onValueChange={(value) => {
              if (value !== null) {
                field.handleChange(value);
              }
            }}
            value={field.state.value}
          >
            <SelectControlLabel>Status</SelectControlLabel>
            <SelectTrigger>
              <SelectValue placeholder="Select status" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {TASK_STATUSES.map((status) => (
                  <SelectItem key={status.value} value={status.value}>
                    {status.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      )}
    </form.Field>
  );
}

function DonorSelectorField({
  donorSearchOpen,
  donors,
  selectedPartner,
  form,
  loadingDonors,
  onDonorSearchOpenChange,
}: {
  donorSearchOpen: boolean;
  donors: TaskPartner[];
  selectedPartner?: TaskPartner | null;
  form: MissionaryTaskFormApi;
  loadingDonors: boolean;
  onDonorSearchOpenChange: (open: boolean) => void;
}) {
  return (
    <form.Field name="donor_id">
      {(field) => (
        <TaskPartnerSelect
          donors={donors}
          selectedPartner={selectedPartner}
          value={field.state.value}
          loading={loadingDonors}
          onChange={field.handleChange}
          onBlur={field.handleBlur}
          open={donorSearchOpen}
          onOpenChange={onDonorSearchOpenChange}
        />
      )}
    </form.Field>
  );
}

function TaskDescriptionField({
  form,
  cut,
}: {
  form: MissionaryTaskFormApi;
  cut: boolean;
}) {
  return (
    <form.AppField name="description">
      {(field) => (
        <field.TextareaField
          label="Description"
          placeholder="Add details about this task..."
          description={
            cut
              ? "Only the first 2,000 characters are shown. If you change them, they replace the whole description."
              : undefined
          }
        />
      )}
    </form.AppField>
  );
}

function taskSaveLabel(isSubmitting: boolean, isEditing: boolean) {
  if (isSubmitting) {
    return isEditing ? "Updating task…" : "Creating task…";
  }

  return isEditing ? "Update Task" : "Create Task";
}

function TaskSaveButton({
  canSubmit,
  isSubmitting,
  isEditing,
  formRef,
}: {
  canSubmit: boolean;
  isSubmitting: boolean;
  isEditing: boolean;
  formRef: React.RefObject<HTMLFormElement | null>;
}) {
  const disabled = !canSubmit || isSubmitting;

  const saveRef = useParkedSubmit({
    formRef,
    disabled,
    pending: isSubmitting,
  });

  return (
    <Button
      ref={saveRef}
      disabled={disabled}
      type="submit"
      aria-busy={isSubmitting || undefined}
    >
      {isSubmitting ? (
        <Loader2 aria-hidden className="size-4 animate-spin" />
      ) : null}
      {taskSaveLabel(isSubmitting, isEditing)}
    </Button>
  );
}

function ChangedMeanwhile({ onShowNewest }: { onShowNewest: () => void }) {
  return (
    <Alert variant="warning">
      <TriangleAlert aria-hidden />
      <AlertDescription>
        <p>
          This task was changed in the meantime. Nothing of yours was saved.
          What you typed is still here; showing the newest version replaces it.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onShowNewest}
        >
          Show the newest version
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function logPartnersFetchError(cause: unknown) {
  console.error("Error fetching partners:", cause);
}

function logTaskSubmitError(cause: unknown) {
  console.error("Error submitting task form:", cause);
}

export function TaskDialog({
  task: openedTask,
  defaultDonorId,
  initialStatus,
  onSuccess,
  onClose,
  onNotSetUp,
  onOutOfDate,
  trigger,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  finalFocus,
}: TaskDialogProps) {
  const { profile } = useAuth();

  const [internalOpen, setInternalOpen] = React.useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = isControlled ? controlledOnOpenChange : setInternalOpen;

  const [donors, setDonors] = React.useState<TaskPartner[]>([]);

  const [partnersRead, setPartnersRead] = React.useState<
    "pending" | "loaded" | "failed"
  >("pending");

  const [shownNewest, setShownNewest] = React.useState<Task | null>(null);
  const [changedTo, setChangedTo] = React.useState<Task | null>(null);
  const [foundSaved, setFoundSaved] = React.useState<Task | null>(null);

  const forgetNewest = () => {
    setShownNewest(null);
    setChangedTo(null);
    setFoundSaved(null);
  };

  const [readForOpen, setReadForOpen] = React.useState(open);

  if (readForOpen !== open) {
    setReadForOpen(open);
    forgetNewest();

    if (open) {
      setPartnersRead("pending");
    }
  }

  const [donorSearchOpen, setDonorSearchOpen] = React.useState(false);
  const formRef = React.useRef<HTMLFormElement>(null);
  const notSetUpRef = React.useRef(onNotSetUp);
  React.useEffect(() => {
    notSetUpRef.current = onNotSetUp;
  }, [onNotSetUp]);

  const attemptRef = React.useRef<CommandAttempt | null>(null);

  React.useEffect(
    () => () => {
      attemptRef.current = null;
    },
    [],
  );

  const baseTask = openedTask ?? foundSaved;

  const task =
    shownNewest && shownNewest.id === baseTask?.id ? shownNewest : baseTask;

  const isEditing = !!task;

  const initialFormValues = React.useMemo(
    () =>
      createInitialTaskFormValues({
        task,
        defaultDonorId,
        initialStatus,
      }),
    [task, defaultDonorId, initialStatus],
  );

  const form = useMissionaryTaskForm({
    task,
    defaultDonorId,
    initialStatus,
    onClose,
    onSuccess,
    onNotSetUp,
    onOutOfDate,
    onChangedMeanwhile: setChangedTo,
    onFoundSaved: setFoundSaved,
    onSaved: forgetNewest,
    attemptRef,
    profileId: profile?.id,
    setOpen,
  });

  const wantsPartners =
    open && Boolean(profile?.id) && partnersRead === "pending";

  React.useEffect(() => {
    const controller = new AbortController();

    if (wantsPartners) {
      const loadPartners = async () => {
        try {
          const partners = await listMissionaryTaskPartners(controller.signal);

          if (controller.signal.aborted) {
            return;
          }

          setDonors(partners);
          setPartnersRead("loaded");
        } catch (error: unknown) {
          if (controller.signal.aborted) {
            return;
          }

          if (isWorkerRecordNotSetUpError(error) && notSetUpRef.current) {
            notSetUpRef.current();

            return;
          }

          console.error("Error fetching partners:", error);
          setPartnersRead("failed");
        }
      };

      loadPartners().catch(logPartnersFetchError);
    }

    return () => controller.abort();
  }, [wantsPartners]);

  const identity = `${openedTask?.id ?? ""}|${defaultDonorId ?? ""}|${initialStatus ?? ""}`;
  const shownIdentity = React.useRef(identity);
  React.useEffect(() => {
    if (shownIdentity.current === identity) {
      return;
    }

    shownIdentity.current = identity;
    attemptRef.current = null;
    form.reset(initialFormValues);
  }, [form, identity, initialFormValues]);

  const showNewest = () => {
    if (!changedTo) {
      return;
    }

    setShownNewest(changedTo);
    setChangedTo(null);
    form.reset(
      createInitialTaskFormValues({ task: changedTo, defaultDonorId }),
    );
    formRef.current?.focus();
  };

  const handleClose = React.useCallback(() => {
    const unanswered = form.state.isSubmitting ? null : attemptRef.current;
    attemptRef.current = null;

    if (unanswered) {
      recoverTaskCommand(unanswered.key)
        .then(onOutOfDate)
        .catch(() => undefined);
    }

    form.reset(initialFormValues);
    setDonorSearchOpen(false);
    setOpen?.(false);
    onClose?.();
  }, [form, initialFormValues, onClose, onOutOfDate, setOpen]);

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleClose();

          return;
        }

        setOpen?.(nextOpen);
      }}
      open={open}
    >
      {trigger ? <DialogTrigger render={trigger} /> : null}
      <DialogContent
        className="sm:max-w-150"
        scrollable
        finalFocus={finalFocus}
      >
        <DialogHeader>
          <DialogTitle>{isEditing ? "Edit Task" : "Create Task"}</DialogTitle>
          <DialogDescription>
            {isEditing ? "Update task details" : "Add a new follow-up task"}
          </DialogDescription>
        </DialogHeader>
        <form
          ref={formRef}
          tabIndex={-1}
          className="outline-none"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            form.handleSubmit().catch(logTaskSubmitError);
          }}
        >
          <FieldGroup>
            <TaskTitleField form={form} />

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <TaskTypeSelectField form={form} />
              <PrioritySelectField form={form} />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <DatePickerField
                form={form}
                icon={CalendarIcon}
                label="Due date"
                name="due_date"
                placeholder="Select date"
              />
              <StatusSelectField form={form} />
            </div>

            <DonorSelectorField
              donorSearchOpen={donorSearchOpen}
              donors={donors}
              selectedPartner={task?.donor}
              form={form}
              loadingDonors={partnersRead === "pending"}
              onDonorSearchOpenChange={setDonorSearchOpen}
            />
            {partnersRead === "failed" ? (
              <div className="flex flex-wrap items-center gap-2">
                <p role="alert" className="text-sm text-destructive">
                  Couldn’t load your partners.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPartnersRead("pending")}
                >
                  Try again
                </Button>
              </div>
            ) : null}

            <TaskDescriptionField
              form={form}
              cut={task?.description_cut === true}
            />

            {changedTo ? <ChangedMeanwhile onShowNewest={showNewest} /> : null}

            <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
              <Button onClick={handleClose} type="button" variant="outline">
                Cancel
              </Button>

              <form.Subscribe
                selector={(state) => ({
                  canSubmit: state.canSubmit,
                  isSubmitting: state.isSubmitting,
                })}
              >
                {({ canSubmit, isSubmitting }) => (
                  <TaskSaveButton
                    canSubmit={canSubmit}
                    isSubmitting={isSubmitting}
                    isEditing={isEditing}
                    formRef={formRef}
                  />
                )}
              </form.Subscribe>
            </div>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
