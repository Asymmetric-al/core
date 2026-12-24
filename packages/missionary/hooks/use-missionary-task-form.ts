"use client";

import { UNKNOWN_ANSWER_MESSAGE } from "@asym/database/command-keys";
import type { CommandAttempt } from "@asym/database/command-keys";
import { isWorkerRecordNotSetUpError } from "@asym/database/worker-record-state";
import { recoverTaskCommand } from "@asym/lib/hooks/use-task-recovery";
import { useAsymForm } from "@asym/ui/components/primitives/tanstack-form";
import { toast } from "sonner";

import {
  readSavedTask,
  saveMissionaryTask,
  TaskRouteRefusedError,
} from "../components/task-api";
import {
  createInitialTaskFormValues,
  taskSchema,
  toMissionaryTaskPayload,
} from "../components/task-form-model";

import type { Task, TaskStatus } from "../types";
import type { RefObject } from "react";

const EARLIER_SAVED_MESSAGE =
  "Your first version of this task was saved. Save again to change it to what you typed.";

const EARLIER_SAVED_UNREAD_MESSAGE =
  "Your first version of this task was saved, but not what you changed after it. Open the task from the list to change it.";

const EARLIER_SAVED_UNLOADED_MESSAGE =
  "Your first version of this task was saved, but it can’t be loaded right now. What you typed is still here. Save again to try once more.";

const DELETED_SINCE_MESSAGE =
  "This task was saved, and has been deleted since.";

const PAGE_OUT_OF_DATE: ReadonlySet<string> = new Set([
  "idempotency_key_required",
  "expected_version_required",
]);

export function useMissionaryTaskForm(options: {
  defaultDonorId?: string | null;
  initialStatus?: TaskStatus;
  onClose?: () => void;
  onSuccess?: (task: Task) => void;
  onNotSetUp?: () => void;
  onOutOfDate?: () => void;
  onChangedMeanwhile: (newest: Task | null) => void;
  onFoundSaved: (stored: Task) => void;
  onSaved: () => void;
  attemptRef: RefObject<CommandAttempt | null>;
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

    if (!saved) {
      toast.warning(EARLIER_SAVED_UNLOADED_MESSAGE, { duration: 15_000 });
      onOutOfDate?.();

      return;
    }

    attemptRef.current = null;

    if (saved.task) {
      onFoundSaved(saved.task);
      toast.warning(EARLIER_SAVED_MESSAGE);
      onOutOfDate?.();

      return;
    }

    toast.error(DELETED_SINCE_MESSAGE);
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

export type MissionaryTaskFormApi = ReturnType<typeof useMissionaryTaskForm>;
