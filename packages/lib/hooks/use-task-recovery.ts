"use client";

import { isFinalAnswer } from "@asym/database/command-keys";
import { useMissionaryTaskCache } from "@asym/database/hooks";
import {
  forgetTaskCommand,
  pendingTaskCommands,
  taskCommandUnread,
} from "@asym/database/pending-task-commands";
import type { PendingTaskCommand } from "@asym/database/pending-task-commands";
import { answeredCode } from "@asym/database/worker-record-state";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { fetchJsonResult } from "../http/fetch-result";

const receiptAnswer = z.object({ task: z.looseObject({}).nullable() });

type Told = "saved" | "deleted_since" | "no_record" | "unknown";

type Learned = Told | "ask_later" | "hidden";

const ASK_LATER: ReadonlySet<number> = new Set([401, 429]);

const STILL_RUNNING_MS = 4000;

const CHECK_FIRST = "Check your tasks before you";

const SAID: Record<PendingTaskCommand["command"], Record<Told, string>> = {
  create: {
    saved: "The task you added was saved.",
    deleted_since: "The task you added was saved, and has been deleted since.",
    no_record: `We found no record of the task you added. ${CHECK_FIRST} add it again.`,
    unknown: `We couldn’t check whether the task you added was saved. ${CHECK_FIRST} add it again.`,
  },
  update: {
    saved: "Your last change to a task was saved.",
    deleted_since:
      "Your last change to a task was saved, and the task has been deleted since.",
    no_record: `We found no record of your last change to a task. ${CHECK_FIRST} change it again.`,
    unknown: `We couldn’t check whether your last change to a task was saved. ${CHECK_FIRST} change it again.`,
  },
  delete: {
    saved: "The task you deleted is gone.",
    deleted_since: "The task you deleted is gone.",
    no_record: `We found no record that your task was deleted. ${CHECK_FIRST} delete it again.`,
    unknown: `We couldn’t check whether your task was deleted. ${CHECK_FIRST} delete it again.`,
  },
};

async function askReceipt(key: string): Promise<Learned> {
  const result = await fetchJsonResult(
    `/api/missionary/tasks/receipts/${encodeURIComponent(key)}`,
    { credentials: "same-origin", headers: { Accept: "application/json" } },
  );

  if (result.ok) {
    const receipt = receiptAnswer.safeParse(result.data);

    if (!receipt.success) {
      return "unknown";
    }

    return receipt.data.task === null ? "deleted_since" : "saved";
  }

  const { error } = result;

  if (error.kind !== "http" || !isFinalAnswer(error.status)) {
    return "unknown";
  }

  if (ASK_LATER.has(error.status)) {
    return "ask_later";
  }

  return answeredCode(error.payload) === "receipt_not_found"
    ? "no_record"
    : "hidden";
}

function counted(count: number, one: string, several: string): string[] {
  if (count === 0) {
    return [];
  }

  return [count === 1 ? `1 ${one}` : `${count} ${several}`];
}

function summaryOf(learned: readonly Told[]): string {
  const count = (...kinds: Told[]) =>
    learned.filter((kind) => kinds.includes(kind)).length;

  const parts = [
    ...counted(
      count("saved", "deleted_since"),
      "of your last task changes was saved.",
      "of your last task changes were saved.",
    ),
    ...counted(count("no_record"), "has no record.", "have no record."),
    ...counted(
      count("unknown"),
      "couldn’t be checked.",
      "couldn’t be checked.",
    ),
  ];

  return count("no_record", "unknown") > 0
    ? `${parts.join(" ")} ${CHECK_FIRST} repeat a change.`
    : parts.join(" ");
}

type Answer = { command: PendingTaskCommand; learned: Learned };

async function askReceipts(
  commands: readonly PendingTaskCommand[],
): Promise<Answer[]> {
  const answers: Answer[] = [];

  for (const command of commands) {
    answers.push({ command, learned: await askReceipt(command.key) });
  }

  if (!answers.some(({ learned }) => learned === "no_record")) {
    return answers;
  }

  await new Promise((resolve) => {
    setTimeout(resolve, STILL_RUNNING_MS);
  });

  for (const answer of answers) {
    if (answer.learned === "no_record") {
      const { key } = answer.command;

      const isPending = pendingTaskCommands().some(
        (command) => command.key === key,
      );

      answer.learned = isPending ? await askReceipt(key) : "hidden";
    }
  }

  return answers;
}

export async function recoverTaskCommands(
  commands: readonly PendingTaskCommand[],
): Promise<void> {
  const received = await askReceipts(commands);
  const pending = new Set(pendingTaskCommands().map(({ key }) => key));
  const answers = received.filter(({ command }) => pending.has(command.key));

  for (const { command, learned } of answers) {
    if (learned === "unknown") {
      taskCommandUnread(command.key);
    } else if (learned !== "ask_later") {
      forgetTaskCommand(command.key);
    }
  }

  const told = answers.flatMap(({ command: { command }, learned }) =>
    learned === "hidden"
      ? []
      : [{ command, learned: learned === "ask_later" ? "unknown" : learned }],
  );

  const [first] = told;

  if (!first) {
    return;
  }

  const message =
    told.length === 1
      ? SAID[first.command][first.learned]
      : summaryOf(told.map(({ learned }) => learned));

  if (
    told.some(({ learned }) => learned === "no_record" || learned === "unknown")
  ) {
    toast.warning(message, { duration: 15_000 });
  } else {
    toast.success(message);
  }
}

export async function recoverTaskCommand(key: string): Promise<void> {
  await recoverTaskCommands(
    pendingTaskCommands().filter((command) => command.key === key),
  );
}

export function useTaskRecovery(): void {
  const cache = useMissionaryTaskCache();
  const asked = useRef(false);

  useEffect(() => {
    if (asked.current) {
      return;
    }

    asked.current = true;
    const commands = pendingTaskCommands();

    if (commands.length === 0) {
      return;
    }

    recoverTaskCommands(commands)
      .then(() => cache.readAgain())
      .catch(() => undefined);
  }, [cache]);
}
